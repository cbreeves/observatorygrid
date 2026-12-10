import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import { config } from './config.ts';

export type Result = APIGatewayProxyStructuredResultV2;

export class HttpError extends Error {
  // Explicit fields, not parameter properties: node's type stripping (used by the tests) rejects those.
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const noStore = { 'cache-control': 'no-store', 'content-type': 'application/json' };

export function json(status: number, body: unknown, cookies?: string[]): Result {
  return { statusCode: status, headers: noStore, body: JSON.stringify(body), cookies };
}

export function redirect(location: string, cookies?: string[]): Result {
  return { statusCode: 302, headers: { location, 'cache-control': 'no-store' }, cookies };
}

export function errorResult(err: unknown): Result {
  if (err instanceof HttpError) return json(err.status, { error: err.code, message: err.message });
  console.error('Unhandled error', err);
  return json(500, { error: 'internal', message: 'Something went wrong. Please try again.' });
}

/** The largest body a route accepts unless it sets its own limit (middleware's `maxBodyBytes`). */
export const DEFAULT_MAX_BODY = 8192;

export function readJson(event: APIGatewayProxyEventV2, maxBytes: number = DEFAULT_MAX_BODY): Record<string, unknown> {
  if (!event.body) return {};
  const raw = event.isBase64Encoded ? Buffer.from(event.body, 'base64').toString('utf8') : event.body;
  if (raw.length > maxBytes) throw new HttpError(413, 'too_large', 'Request body is too large.');
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
  } catch {
    // fall through
  }
  throw new HttpError(400, 'bad_json', 'Request body must be a JSON object.');
}

export function str(body: Record<string, unknown>, key: string, max = 256): string {
  const value = body[key];
  if (typeof value !== 'string' || !value.trim() || value.length > max) {
    throw new HttpError(400, 'invalid_' + key, `A valid ${key} is required.`);
  }
  return value.trim();
}

/**
 * State-changing cookie-authenticated requests must come from our own pages:
 * a custom header forces a CORS preflight for cross-site callers, and Origin,
 * when the browser sends it, must be ours. SameSite=Lax cookies add a third layer.
 */
export function assertSameSite(event: APIGatewayProxyEventV2): void {
  const headers = event.headers ?? {};
  if (headers['x-og-request'] !== '1') throw new HttpError(403, 'csrf', 'Missing request header.');
  const origin = headers.origin;
  if (origin && origin !== config.siteOrigin) throw new HttpError(403, 'csrf', 'Cross-site request refused.');
}

export function getCookie(event: APIGatewayProxyEventV2, name: string): string | undefined {
  for (const cookie of event.cookies ?? []) {
    const i = cookie.indexOf('=');
    if (i > 0 && cookie.slice(0, i).trim() === name) return cookie.slice(i + 1).trim();
  }
  return undefined;
}

/** __Host- cookies must be Secure, Path=/, and carry no Domain: bound to this exact host. */
export function setCookie(name: string, value: string, maxAgeSeconds: number): string {
  return `${name}=${value}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}`;
}

export function clearCookie(name: string): string {
  return `${name}=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0`;
}
