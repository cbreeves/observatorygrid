// Route table wrapper shared by every API handler (docs/design/authorization.md §8):
// routing, principal, feature flags (docs/design/feature-flags.md §4), permission checks,
// CSRF, body parsing, errors and a request log line. Before any of it, the request must carry
// CloudFront's origin header (lib/origin.ts, docs/design/authorization.md §13).
import type { APIGatewayProxyEventV2 } from 'aws-lambda';
import { publicFlagStates } from './flag-states.ts';
import { type FlagName, type FlagStates, isEnabled } from './flags.ts';
import { count, flush, statusClass } from './usage.ts';
import { assertSameSite, errorResult, json, readJson, type Result } from './http.ts';
import { checkOrigin, originSecrets } from './origin.ts';

export interface Principal {
  sub: string;
  username: string;
  permissions: Set<string>;
  /** Flags enabled for the caller, as the authorizer computed them. */
  features: Set<string>;
  /** The caller's Cognito groups. */
  groups: string[];
  has(permission: string): boolean;
}

interface Context {
  event: APIGatewayProxyEventV2;
  /** Parsed JSON body; `{}` when there is none or the route sets `body: false`. */
  body: Record<string, unknown>;
}

interface RouteBase {
  /** State-changing browser/cookie route: requires the same-site headers (assertSameSite). */
  csrf?: boolean;
  /** Extra permission required, on top of `auth`. */
  require?: string;
  /** Set false for routes that never read a body, so a malformed one is not rejected. */
  body?: boolean;
  /** Largest body accepted, in characters (default DEFAULT_MAX_BODY, 8192); larger is 413 too_large. */
  maxBodyBytes?: number;
  /**
   * The feature flag the route belongs to. While it is off for the caller the
   * route answers 404 not_found, as if it did not exist, before any permission check.
   */
  flag?: FlagName;
}

export interface AuthedRoute extends RouteBase {
  /** `'authenticated'` or a permission the caller must hold. Routes behind the JWE authorizer must set it. */
  auth: string;
  handle: (ctx: Context & { principal: Principal }) => Promise<Result> | Result;
}

export interface PublicRoute extends RouteBase {
  auth?: undefined;
  handle: (ctx: Context & { principal: Principal | undefined }) => Promise<Result> | Result;
}

export type Route = AuthedRoute | PublicRoute;
export type Routes = Record<string, Route>;

export interface ApiOptions {
  /** Permission required on every route, on top of each route's own. */
  require?: string;
  /** Rewrites an error before it is turned into a response (e.g. Cognito exceptions). */
  mapError?: (err: unknown) => unknown;
  /** Flag states for public routes (anonymous caller). Defaults to the cached AuthzTable reader. */
  flags?: () => Promise<FlagStates | undefined>;
}

const BODY_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

function principalOf(event: APIGatewayProxyEventV2): Principal | undefined {
  const ctx = (event.requestContext as { authorizer?: { lambda?: Record<string, unknown> } } | undefined)?.authorizer?.lambda;
  if (!ctx || typeof ctx.sub !== 'string' || !ctx.sub) return undefined;
  const raw = typeof ctx.permissions === 'string' ? ctx.permissions : '';
  const permissions = new Set(raw.split(/\s+/).filter(Boolean));
  const words = (v: unknown) => (typeof v === 'string' ? v.split(/\s+/).filter(Boolean) : []);
  return {
    sub: ctx.sub,
    username: typeof ctx.username === 'string' ? ctx.username : '',
    permissions,
    features: new Set(words(ctx.features)),
    groups: words(ctx.groups),
    has: (p) => permissions.has(p),
  };
}

export function api(routes: Routes, options: ApiOptions = {}): (event: APIGatewayProxyEventV2) => Promise<Result> {
  const table = new Map(Object.entries(routes));
  const flagStates = options.flags ?? publicFlagStates;
  // Behind the authorizer: what it computed. Public routes: an anonymous caller, so only `everyone` counts.
  const flagEnabled = async (flag: FlagName, principal: Principal | undefined) =>
    principal ? principal.features.has(flag) : isEnabled(flag, undefined, await flagStates());
  return async (event) => {
    const started = Date.now();
    const route = event.routeKey;
    let principal: Principal | undefined;
    let result: Result;
    try {
      result = await dispatch(event);
    } catch (err) {
      result = errorResult(options.mapError ? options.mapError(err) : err);
    }
    count('api', route, statusClass(result.statusCode ?? 500));
    await flush();
    console.log(JSON.stringify({ route, status: result.statusCode, durationMs: Date.now() - started, sub: principal?.sub }));
    return result;

    async function dispatch(ev: APIGatewayProxyEventV2): Promise<Result> {
      // Requests that did not come through CloudFront (the default execute-api endpoint) are
      // refused before routing, so they learn nothing about the routes. The header is never logged.
      const origin = checkOrigin(ev.headers, originSecrets());
      if (origin !== 'ok' && origin !== 'off') {
        console.warn(JSON.stringify({ message: 'Request refused: origin not verified', route, reason: origin }));
        return json(403, { error: 'forbidden', message: 'You do not have permission to do that.' });
      }
      const def = table.get(route);
      if (!def) return json(404, { error: 'not_found' });

      principal = principalOf(ev);
      const needsPrincipal = def.auth !== undefined || def.require !== undefined || options.require !== undefined;
      if (needsPrincipal && !principal) {
        console.error('Route requires authorization but the request has no authorizer context', route);
        return json(500, { error: 'internal', message: 'Something went wrong. Please try again.' });
      }
      // A disabled feature looks like an unknown route, so it does not reveal that it exists.
      if (def.flag !== undefined && !(await flagEnabled(def.flag, principal))) return json(404, { error: 'not_found' });
      if (principal) {
        const needed = [def.auth !== undefined && def.auth !== 'authenticated' ? def.auth : undefined, def.require, options.require];
        if (needed.some((p) => p !== undefined && !principal!.has(p))) {
          return json(403, { error: 'forbidden', message: 'You do not have permission to do that.' });
        }
      }

      if (def.csrf) assertSameSite(ev);
      const method = route.split(' ')[0];
      const body = def.body !== false && BODY_METHODS.has(method) ? readJson(ev, def.maxBodyBytes) : {};
      return def.handle({ event: ev, body, principal: principal as Principal });
    }
  };
}

