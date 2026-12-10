import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { flagForPath, RETRY_DELAYS_MS } from '../features/propagation';
import { ApiError, NoAccessError, apiFetch, type LoginResponse, type Me, type Profile, type TokenResponse } from './api';

/** Returned by signIn when the account has MFA on: pass `challenge` to completeMfa with the user's code. */
export interface MfaRequired {
  challenge: string;
}

type Status = 'loading' | 'signedOut' | 'signedIn';

interface AuthValue {
  status: Status;
  profile: Profile | null;
  /** Set when signed in but the profile could not be loaded. */
  profileError: string | null;
  /** The caller's effective permissions, from GET /api/me (empty until loaded). */
  permissions: string[];
  /** The caller's own user id (Cognito sub), from GET /api/me; null until loaded. */
  sub: string | null;
  /** Flags enabled for this visitor: from GET /api/me when signed in, GET /api/features when signed out. */
  features: string[];
  /** True once permissions and features are known for the current status (nothing should be judged before). */
  ready: boolean;
  has(permission: string): boolean;
  /**
   * Calls an authenticated API route with the current JWE. If the authorizer rejects the token
   * (a 401/403 with no `error` field), gets a new one and repeats the call once; a second rejection
   * throws NoAccessError. Errors from handlers are thrown as they are, never repeated.
   */
  call<T>(path: string, init?: { method?: string; body?: unknown }): Promise<T>;
  signIn(email: string, password: string): Promise<MfaRequired | null>;
  completeMfa(challenge: string, code: string): Promise<void>;
  signOut(): Promise<void>;
  /** Reloads the caller's own permissions and features (GET /api/me), e.g. after an admin changes a flag. */
  refreshAccount(): Promise<void>;
  setProfile(profile: Profile): void;
}

const AuthContext = createContext<AuthValue | null>(null);

// Refresh this long before the JWE's inner access token expires.
const REFRESH_MARGIN_MS = 60_000;

export function AuthProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<Status>('loading');
  const [profile, setProfile] = useState<Profile | null>(null);
  const [profileError, setProfileError] = useState<string | null>(null);
  const [permissions, setPermissions] = useState<string[]>([]);
  const [sub, setSub] = useState<string | null>(null);
  const [meFeatures, setMeFeatures] = useState<string[]>([]);
  // Signed-out visitors: fetched once per page load (undefined until it has settled).
  const [publicFeatures, setPublicFeatures] = useState<string[] | undefined>(undefined);
  const publicRequested = useRef(false);
  // The JWE is kept in memory only: never in storage, never in a readable cookie.
  const token = useRef<TokenResponse | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const inflight = useRef<Promise<string | null> | null>(null);
  const refreshRef = useRef<() => Promise<string | null>>(() => Promise.resolve(null));

  const signedOut = useCallback(() => {
    window.clearTimeout(timer.current);
    token.current = null;
    setProfile(null);
    setProfileError(null);
    setPermissions([]);
    setSub(null);
    setMeFeatures([]);
    setStatus('signedOut');
  }, []);

  /** Loads the profile and permissions with a given token. Never awaited by refresh(): it is not in anyone's waiting path. */
  const loadAccount = useCallback(async (jwe: string) => {
    const [profileResult, meResult] = await Promise.allSettled([
      apiFetch<Profile>('/profile', { token: jwe }),
      apiFetch<Me>('/me', { token: jwe }),
    ]);
    if (token.current?.token !== jwe) return; // Superseded by a newer token or a sign-out.
    if (profileResult.status === 'fulfilled') {
      setProfile(profileResult.value);
      setProfileError(null);
    } else {
      const err = profileResult.reason;
      setProfileError(err instanceof ApiError ? err.message : 'Could not load your profile.');
    }
    if (meResult.status === 'fulfilled') {
      setPermissions(meResult.value.permissions);
      setSub(meResult.value.sub);
      setMeFeatures(meResult.value.features ?? []);
    }
  }, []);

  useEffect(() => {
    if (status !== 'signedOut' || publicRequested.current) return;
    publicRequested.current = true;
    apiFetch<{ features: string[] }>('/features').then(
      (r) => setPublicFeatures(r.features),
      () => setPublicFeatures([]), // Unknown means off: nothing gated appears.
    );
  }, [status]);

  const accept = useCallback((next: TokenResponse) => {
    token.current = next;
    window.clearTimeout(timer.current);
    const delay = Math.max(next.expiresAt * 1000 - Date.now() - REFRESH_MARGIN_MS, 5_000);
    timer.current = window.setTimeout(() => void refreshRef.current(), delay);
    setStatus('signedIn');
    void loadAccount(next.token);
  }, [loadAccount]);

  /** Exchanges the HttpOnly session cookie for a fresh JWE. One request at a time. */
  const refresh = useCallback((): Promise<string | null> => {
    inflight.current ??= apiFetch<TokenResponse>('/auth/refresh', { method: 'POST' })
      .then((next) => {
        accept(next);
        return next.token;
      })
      .catch((err) => {
        if (err instanceof ApiError && (err.status === 401 || err.status === 404)) signedOut();
        else if (!token.current) setStatus('signedOut');
        return null;
      })
      .finally(() => {
        inflight.current = null;
      });
    return inflight.current;
  }, [accept, signedOut]);

  refreshRef.current = refresh;

  useEffect(() => {
    void refresh();
    return () => window.clearTimeout(timer.current);
  }, [refresh]);

  const featuresRef = useRef<string[]>([]);

  const callOnce = useCallback(
    async <T,>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> => {
      const current = token.current?.token ?? (await refresh());
      if (!current) throw new ApiError(401, 'signed_out', 'Your session has ended. Sign in again.');
      try {
        return await apiFetch<T>(path, { ...init, token: current });
      } catch (err) {
        // Only the authorizer's own rejection is safe to repeat: no handler ran. A handler's 401/403 carries `error`.
        if (!(err instanceof ApiError && err.authorizerRejection)) throw err;
        const renewed = await refresh();
        if (!renewed) throw err;
        try {
          return await apiFetch<T>(path, { ...init, token: renewed });
        } catch (again) {
          if (again instanceof ApiError && again.authorizerRejection) throw new NoAccessError();
          throw again;
        }
      }
    },
    [refresh],
  );

  /**
   * callOnce, plus: a 404 `not_found` from a route behind a flag that /api/me reported as on is most likely
   * an API instance that has not seen a flag change yet. Wait and retry (about 15 s in all) before giving up;
   * then re-read /api/me so a flag that really is off disappears from the site. Other errors are untouched.
   */
  const call = useCallback(
    async <T,>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> => {
      const flag = flagForPath(path);
      for (let attempt = 0; ; attempt++) {
        try {
          return await callOnce<T>(path, init);
        } catch (err) {
          const flagged404 = err instanceof ApiError && err.status === 404 && err.code === 'not_found' && flag && featuresRef.current.includes(flag);
          if (!flagged404) throw err;
          if (attempt >= RETRY_DELAYS_MS.length) {
            if (token.current) await loadAccount(token.current.token).catch(() => undefined);
            throw err;
          }
          await new Promise((resolve) => window.setTimeout(resolve, RETRY_DELAYS_MS[attempt]));
        }
      }
    },
    [callOnce, loadAccount],
  );

  const signIn = useCallback(
    async (email: string, password: string): Promise<MfaRequired | null> => {
      const result = await apiFetch<LoginResponse>('/auth/login', { body: { email, password } });
      if ('challenge' in result) return { challenge: result.challenge };
      accept(result);
      return null;
    },
    [accept],
  );

  const completeMfa = useCallback(
    async (challenge: string, code: string) => {
      accept(await apiFetch<TokenResponse>('/auth/mfa/challenge', { body: { challenge, code } }));
    },
    [accept],
  );

  const signOut = useCallback(async () => {
    try {
      await apiFetch('/auth/logout', { method: 'POST' });
    } finally {
      signedOut();
    }
  }, [signedOut]);

  const refreshAccount = useCallback(async () => {
    if (token.current) await loadAccount(token.current.token);
  }, [loadAccount]);

  const features = status === 'signedIn' ? meFeatures : (publicFeatures ?? []);
  featuresRef.current = features;
  const ready = status === 'signedIn' ? permissions.length > 0 : status === 'signedOut' && publicFeatures !== undefined;
  const value = useMemo(
    () => ({
      status, profile, profileError, permissions, sub, features, ready, has: (p: string) => permissions.includes(p),
      call, signIn, completeMfa, signOut, refreshAccount, setProfile,
    }),
    [status, profile, profileError, permissions, sub, features, ready, call, signIn, completeMfa, signOut, refreshAccount],
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthValue {
  const value = useContext(AuthContext);
  if (!value) throw new Error('useAuth must be used inside AuthProvider');
  return value;
}
