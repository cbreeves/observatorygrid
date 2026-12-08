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

export interface Profile {
  email: string;
  emailVerified: boolean;
  givenName: string;
  familyName: string;
  initials: string;
  provider: string;
  commsOptIn: boolean;
  commsUpdatedAt: string | null;
  createdAt: string;
}
