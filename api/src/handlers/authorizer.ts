// HTTP API Lambda authorizer (payload 2.0, simple responses). Decrypts the
// bearer JWE with the KMS-held RSA key, then fully validates the nested
// Cognito access token. API Gateway's native JWT authorizer cannot do either.
// Then it authorizes the route (docs/design/authorization.md §4): rejects
// tokens issued before the user's tokensValidAfter, computes the effective
// permissions, enforces the route's requirements (fail closed, admin floor),
// and requires MFA for admin. Denials never reach a handler. It also evaluates
// every declared feature flag for the caller (docs/design/feature-flags.md §4),
// so handlers read `features` and `groups` from the context with no table access.
import type { APIGatewayRequestAuthorizerEventV2 } from 'aws-lambda';
import { GetCommand } from '@aws-sdk/lib-dynamodb';
import { verifyAccessToken } from '../lib/cognito.ts';
import { config } from '../lib/config.ts';
import { decryptJwe } from '../lib/jwe.ts';
import { kidFor, kmsUnwrap } from '../lib/kms.ts';
import { ADMIN, AuthzStore, type DocClient, effectivePermissions, isAdminRoute, isAllowed } from '../lib/authz.ts';
import { FLAG_NAMES, enabledFlags } from '../lib/flags.ts';
import { ddb } from '../lib/sessions.ts';

interface SimpleResponse {
  isAuthorized: boolean;
  context?: Record<string, string>;
}

/** The claims of a verified access token that the authorizer uses. */
export interface AccessClaims {
  sub: string;
  username: string;
  /** Issued-at, epoch seconds. */
  iat: number;
  'cognito:groups'?: string[];
}

export type DenyReason =
  | 'invalid_token'
  | 'stale_token'
  | 'no_requirement'
  | 'missing_permission'
  | 'admin_needs_mfa'
  // Authorization data could not be read (DynamoDB error): fail closed.
  | 'authz_unavailable';

export interface AuthorizerDeps {
  /** Decrypts the JWE and verifies the inner access token; throws if either fails. */
  verify: (jwe: string) => Promise<AccessClaims>;
  store: Pick<AuthzStore, 'snapshot' | 'loadUser'>;
  /** Whether the user has MFA enabled, from their profile. */
  mfaEnabled: (sub: string) => Promise<boolean>;
  /** One line per denial. Must never receive the token. */
  logDenial: (entry: { reason: DenyReason; routeKey: string; sub?: string; detail?: string }) => void;
}

/** Reads only `sub` and `mfaEnabled` (the authorizer's IAM policy allows nothing more). */
export async function readMfaEnabled(db: DocClient, table: string, sub: string): Promise<boolean> {
  const { Item } = await db.send(
    new GetCommand({
      TableName: table,
      Key: { sub },
      ProjectionExpression: '#sub, #mfa',
      ExpressionAttributeNames: { '#sub': 'sub', '#mfa': 'mfaEnabled' },
    }),
  );
  return Item?.mfaEnabled === true;
}

export function createHandler(deps: AuthorizerDeps) {
  return async function authorize(event: APIGatewayRequestAuthorizerEventV2): Promise<SimpleResponse> {
    const routeKey = event.routeKey ?? '';
    const deny = (reason: DenyReason, sub?: string, detail?: string): SimpleResponse => {
      deps.logDenial({ reason, routeKey, ...(sub ? { sub } : {}), ...(detail ? { detail } : {}) });
      return { isAuthorized: false };
    };

    const header = event.headers?.authorization ?? '';
    const match = /^Bearer ([A-Za-z0-9_\-.]+)$/.exec(header);
    if (!match) return deny('invalid_token', undefined, header ? 'malformed header' : 'no bearer token');

    let claims: AccessClaims;
    try {
      claims = await deps.verify(match[1]);
    } catch (err) {
      // The error's name only: never the token, nor messages that might quote it.
      return deny('invalid_token', undefined, err instanceof Error ? err.name : 'unknown');
    }
    const { sub } = claims;

    try {
      const [user, snap] = await Promise.all([deps.store.loadUser(sub), deps.store.snapshot()]);
      if (user.tokensValidAfter !== undefined && !(claims.iat >= user.tokensValidAfter)) {
        return deny('stale_token', sub);
      }

      const required = snap?.routes.get(routeKey);
      if (!snap || !required || required.length === 0) return deny('no_requirement', sub);

      const groups = claims['cognito:groups'] ?? [];
      const effective = effectivePermissions(user.permissions, groups, snap.roleGrants, snap);
      if (!isAllowed(routeKey, required, effective)) return deny('missing_permission', sub);

      if ((isAdminRoute(routeKey) || required.includes(ADMIN)) && !(await deps.mfaEnabled(sub))) {
        return deny('admin_needs_mfa', sub);
      }

      return {
        isAuthorized: true,
        context: {
          sub,
          username: claims.username,
          permissions: [...effective].sort().join(' '),
          // Enabled flags only. Cognito group names contain no whitespace.
          features: enabledFlags({ groups }, snap.flags).join(' '),
          groups: [...groups].sort().join(' '),
        },
      };
    } catch (err) {
      return deny('authz_unavailable', sub, err instanceof Error ? err.name : 'unknown');
    }
  };
}

// ------------------------------------------------------------ wiring

const expectedKid = () => kidFor(config.jweKeyId);

let store: AuthzStore | undefined;

export const handler = createHandler({
  async verify(jwe) {
    const inner = await decryptJwe(jwe, (ek) => kmsUnwrap(ek), expectedKid());
    const payload = await verifyAccessToken(inner);
    return {
      sub: payload.sub,
      username: payload.username,
      iat: payload.iat,
      'cognito:groups': payload['cognito:groups'],
    };
  },
  get store() {
    store ??= new AuthzStore({ db: ddb, table: config.authzTable, flagNames: FLAG_NAMES });
    return store;
  },
  mfaEnabled: (sub) => readMfaEnabled(ddb, config.profileTable, sub),
  logDenial: (entry) => console.warn(JSON.stringify({ message: 'Authorization denied', ...entry })),
});
