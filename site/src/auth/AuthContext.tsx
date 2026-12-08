import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ApiError, apiFetch, type LoginResponse, type Profile, type TokenResponse } from './api';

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
  /** Calls an authenticated API route with the current JWE, refreshing once on 401. */
  call<T>(path: string, init?: { method?: string; body?: unknown }): Promise<T>;
  signIn(email: string, password: string): Promise<MfaRequired | null>;
  completeMfa(challenge: string, code: string): Promise<void>;
  signOut(): Promise<void>;
  setProfile(profile: Profile): void;
}

const AuthContext = createContext<AuthValue | null>(null);

// Refresh this long before the JWE's inner access token expires.
const REFRESH_MARGIN_MS = 60_000;

export function AuthProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<Status>('loading');
  const [profile, setProfile] = useState<Profile | null>(null);
  const [profileError, setProfileError] = useState<string | null>(null);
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
    setStatus('signedOut');
  }, []);

  const accept = useCallback(async (next: TokenResponse) => {
    token.current = next;
    window.clearTimeout(timer.current);
    const delay = Math.max(next.expiresAt * 1000 - Date.now() - REFRESH_MARGIN_MS, 5_000);
    timer.current = window.setTimeout(() => void refreshRef.current(), delay);
    setStatus('signedIn');
    try {
      setProfile(await apiFetch<Profile>('/profile', { token: next.token }));
      setProfileError(null);
    } catch (err) {
      setProfileError(err instanceof ApiError ? err.message : 'Could not load your profile.');
    }
  }, []);

  /** Exchanges the HttpOnly session cookie for a fresh JWE. One request at a time. */
  const refresh = useCallback((): Promise<string | null> => {
    inflight.current ??= apiFetch<TokenResponse>('/auth/refresh', { method: 'POST' })
      .then(async (next) => {
        await accept(next);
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

  const call = useCallback(
    async <T,>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> => {
      const current = token.current?.token ?? (await refresh());
      if (!current) throw new ApiError(401, 'signed_out', 'Your session has ended. Sign in again.');
      try {
        return await apiFetch<T>(path, { ...init, token: current });
      } catch (err) {
        // HTTP API answers 401 for a missing token and 403 when the authorizer rejects one (e.g. expired).
        if (!(err instanceof ApiError && (err.status === 401 || err.status === 403))) throw err;
        const renewed = await refresh();
        if (!renewed) throw err;
        return apiFetch<T>(path, { ...init, token: renewed });
      }
    },
    [refresh],
  );

  const signIn = useCallback(
    async (email: string, password: string): Promise<MfaRequired | null> => {
      const result = await apiFetch<LoginResponse>('/auth/login', { body: { email, password } });
      if ('challenge' in result) return { challenge: result.challenge };
      await accept(result);
      return null;
    },
    [accept],
  );

  const completeMfa = useCallback(
    async (challenge: string, code: string) => {
      await accept(await apiFetch<TokenResponse>('/auth/mfa/challenge', { body: { challenge, code } }));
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

  const value = useMemo(
    () => ({ status, profile, profileError, call, signIn, completeMfa, signOut, setProfile }),
    [status, profile, profileError, call, signIn, completeMfa, signOut],
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthValue {
  const value = useContext(AuthContext);
  if (!value) throw new Error('useAuth must be used inside AuthProvider');
  return value;
}
