// Public page-view collector (docs/design/usage-counting.md §4). Counts totals only:
// it never logs or stores the IP address, User-Agent, cookies or the request body.
import type { APIGatewayProxyEventV2 } from 'aws-lambda';
import { HttpError, type Result } from '../lib/http.ts';
import { api, type ApiOptions, type Routes } from '../lib/middleware.ts';
import { count } from '../lib/usage.ts';
import { pageParts } from '../lib/usage-pages.ts';

const MAX_BODY_BYTES = 512;
const BOTS = /bot|crawl|spider|slurp|headless|lighthouse|preview|facebookexternalhit|curl\/|wget|python-requests|httpclient|monitor|uptime|pingdom|scrapy/i;
const HOST = /^(?=.{1,100}$)[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;

function readBody(event: APIGatewayProxyEventV2): Record<string, unknown> {
  if (!event.body) throw new HttpError(400, 'bad_json', 'Request body must be a JSON object.');
  const raw = event.isBase64Encoded ? Buffer.from(event.body, 'base64').toString('utf8') : event.body;
  if (Buffer.byteLength(raw, 'utf8') > MAX_BODY_BYTES) throw new HttpError(413, 'too_large', 'Request body is too large.');
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
  } catch {
    // fall through
  }
  throw new HttpError(400, 'bad_json', 'Request body must be a JSON object.');
}

function collect(event: APIGatewayProxyEventV2): Result {
  // The User-Agent is used only to drop known bots, then forgotten.
  if (BOTS.test(event.headers?.['user-agent'] ?? '')) return { statusCode: 204 };

  const body = readBody(event);
  const page = pageParts(body.page, body.slug);
  count('view', ...page);
  if (body.entry === true) {
    count('visit', ...page);
    const host = typeof body.referrerHost === 'string' ? body.referrerHost.toLowerCase() : '';
    if (HOST.test(host)) count('ref', host);
  }
  if (body.signedIn === true) count('view-signed-in', ...page);
  return { statusCode: 204 };
}

export const routes: Routes = {
  'POST /api/usage/view': { csrf: true, body: false, flag: 'usage-counting', handle: ({ event }) => collect(event) },
};

/** The handler; `flags` replaces the AuthzTable reader for the `usage-counting` check (tests). */
export function createHandler(flags?: ApiOptions['flags']) {
  return api(routes, { flags });
}

export const handler = createHandler();
