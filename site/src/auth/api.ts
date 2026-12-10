// Same-origin calls to /api. The custom header is required by the API's CSRF
// check and makes any cross-site caller trigger a CORS preflight that fails.

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    /** A 401/403 without our `error` field: API Gateway's own answer, i.e. the authorizer rejected the token and no handler ran. */
    readonly authorizerRejection = false,
    /** The parsed JSON error body, for callers that need more than the message (e.g. the `uses` of a refused retire). */
    readonly body: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

/** The caller lacks the permission: the authorizer rejected a freshly issued token too. Not a sign-out. */
export class NoAccessError extends ApiError {
  constructor() {
    super(403, 'no_access', "You don't have access to this", true);
  }
}

export async function apiFetch<T>(path: string, init: { method?: string; body?: unknown; token?: string } = {}): Promise<T> {
  const headers: Record<string, string> = { 'x-og-request': '1' };
  if (init.body !== undefined) headers['content-type'] = 'application/json';
  if (init.token) headers.authorization = `Bearer ${init.token}`;

  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      method: init.method ?? (init.body === undefined ? 'GET' : 'POST'),
      headers,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      credentials: 'same-origin',
      cache: 'no-store',
    });
  } catch {
    throw new ApiError(0, 'network', 'Could not reach ObservatoryGrid. Check your connection and try again.');
  }

  // Anything other than JSON (for example index.html served by a CDN fallback
  // when the API is not deployed) is an error, never a successful result.
  if (!(response.headers.get('content-type') ?? '').includes('application/json')) {
    throw new ApiError(response.status || 502, 'unavailable', 'ObservatoryGrid accounts are not available right now. Please try again later.');
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const rejected = (response.status === 401 || response.status === 403) && !data.error;
    throw new ApiError(response.status, data.error ?? 'error', data.message ?? 'Something went wrong. Please try again.', rejected, data);
  }
  return data as T;
}

export interface TokenResponse {
  /** Compact JWE wrapping the Cognito access token. Held in memory only. */
  token: string;
  /** Unix seconds. */
  expiresAt: number;
}

/** /auth/login answers with tokens, or with a handle for the MFA code step. */
export type LoginResponse = TokenResponse | { next: 'mfa'; challenge: string };

export interface Profile {
  email: string;
  emailVerified: boolean;
  givenName: string;
  familyName: string;
  initials: string;
  provider: string;
  mfaEnabled: boolean;
  commsOptIn: boolean;
  commsUpdatedAt: string | null;
  createdAt: string;
}

/** What `GET /api/me` answers. */
export interface Me {
  sub: string;
  permissions: string[];
  /** Flags enabled for the caller. */
  features?: string[];
}
