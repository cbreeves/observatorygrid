// Same-origin calls to /api. The custom header is required by the API's CSRF
// check and makes any cross-site caller trigger a CORS preflight that fails.

export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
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
    throw new ApiError(response.status, data.error ?? 'error', data.message ?? 'Something went wrong. Please try again.');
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
