// SPDX-License-Identifier: Apache-2.0
// Origin verification (docs/design/authorization.md §13): CloudFront adds a secret header to every
// request it sends to the API, and the API refuses requests without it. A client calling the default
// execute-api endpoint directly cannot produce the header, so it cannot forge the X-Forwarded-For
// entries the per-IP limits read (lib/inbox.ts clientIp).
//
// The accepted values come from the environment: ORIGIN_VERIFY (the current secret) and
// ORIGIN_VERIFY_PREVIOUS (the one CloudFront may still send during a rotation; empty otherwise).
// The values are never logged.
import { createHash, timingSafeEqual } from 'node:crypto';

/** The header CloudFront adds (hosting.yaml, OriginCustomHeaders). Lower case, as API Gateway passes headers. */
export const ORIGIN_HEADER = 'x-og-origin-verify';

/** Shortest secret accepted; deploy.py's origin-secret step writes 64 characters. */
export const MIN_SECRET_LENGTH = 32;

export type OriginVerdict =
  /** The header matches the current or previous secret. */
  | 'ok'
  /** Not running in Lambda and ORIGIN_VERIFY is absent (unit tests): no check. */
  | 'off'
  | 'missing'
  | 'mismatch'
  /** Running in Lambda without a usable secret: refuse everything (fail closed). */
  | 'unconfigured';

/**
 * The accepted secrets, `undefined` when checking is off, or `null` when it is misconfigured.
 * Off only outside Lambda (no AWS_LAMBDA_FUNCTION_NAME) with ORIGIN_VERIFY absent, so a deployed
 * function never skips the check.
 */
export function originSecrets(env: NodeJS.ProcessEnv = process.env): string[] | undefined | null {
  const current = env.ORIGIN_VERIFY;
  if (current === undefined && !env.AWS_LAMBDA_FUNCTION_NAME) return undefined;
  if (!current || current.length < MIN_SECRET_LENGTH) return null;
  const previous = env.ORIGIN_VERIFY_PREVIOUS ?? '';
  if (previous && previous.length < MIN_SECRET_LENGTH) return null;
  return previous && previous !== current ? [current, previous] : [current];
}

// Hashing both sides gives equal-length inputs, so timingSafeEqual neither throws nor leaks length.
const digest = (s: string) => createHash('sha256').update(s, 'utf8').digest();

export function checkOrigin(headers: Record<string, string | undefined> | undefined, secrets: string[] | undefined | null): OriginVerdict {
  if (secrets === undefined) return 'off';
  if (secrets === null || secrets.length === 0) return 'unconfigured';
  const value = headers?.[ORIGIN_HEADER];
  if (!value) return 'missing';
  const got = digest(value);
  // Compare against every secret (no early exit), so timing does not tell which one matched.
  let ok = false;
  for (const secret of secrets) ok = timingSafeEqual(got, digest(secret)) || ok;
  return ok ? 'ok' : 'mismatch';
}
