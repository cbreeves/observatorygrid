// SPDX-License-Identifier: Apache-2.0
// Shared helpers for the T-031 emulator spike scripts.
//
// - Loads the AWS SDK from api/node_modules, so the spike exercises the same
//   client versions the API ships with.
// - Refuses to send any request that is not addressed to localhost: if an
//   AWS_ENDPOINT_URL_<SERVICE> variable were ignored, the request would
//   otherwise go to AWS (CLAUDE.md rule 2).
// - Records one result per check and prints them as JSON lines on stdout
//   (other output goes to stderr), for run.sh / matrix.mjs.
import { createRequire } from 'node:module';
import { createHmac, randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';

const apiRequire = createRequire(new URL('../../api/package.json', import.meta.url));
export const sdk = (name) => apiRequire(name);

export const CANDIDATE = process.env.SPIKE_CANDIDATE ?? 'unknown';
export const SERVICE = process.env.SPIKE_SERVICE ?? 'unknown';
export const RUN_ID = randomBytes(3).toString('hex');

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

for (const key of Object.keys(process.env)) {
  if (key.startsWith('AWS_ENDPOINT_URL')) {
    const host = new URL(process.env[key]).hostname;
    if (!LOCAL_HOSTS.has(host)) throw new Error(`${key} does not point at localhost; refusing to run`);
  }
}
if (process.env.AWS_PROFILE || process.env.AWS_SESSION_TOKEN) {
  throw new Error('AWS_PROFILE or AWS_SESSION_TOKEN is set; run the spike through run.sh');
}

/** Creates an SDK client the way the API does (`new XClient({})`) and adds the localhost guard. */
export function client(Ctor) {
  const c = new Ctor({});
  c.middlewareStack.add(
    (next) => async (args) => {
      const host = args.request?.hostname;
      if (!LOCAL_HOSTS.has(host)) {
        throw new Error(`refused: request addressed to ${host}, not localhost (AWS_ENDPOINT_URL_* not honoured)`);
      }
      return next(args);
    },
    { step: 'finalizeRequest', name: 'spikeLocalhostGuard', priority: 'high' },
  );
  return c;
}

/** Guarded fetch for non-SDK HTTP (JWKS, emulator inspection endpoints). */
export async function localFetch(url, init) {
  const host = new URL(url).hostname;
  if (!LOCAL_HOSTS.has(host)) throw new Error(`refused: ${url} is not on localhost`);
  return fetch(url, init);
}

/** Thrown by a check to report "partly": the call answers, with a limitation. */
export class Partly extends Error {}

const results = [];

/**
 * Runs one check. `fn` returns nothing (works), or a string note (works, with a
 * remark), or throws Partly (partly) or anything else (fails).
 */
export async function check(command, detail, fn) {
  let status = 'works';
  let note = '';
  try {
    const out = await fn();
    if (typeof out === 'string') note = out;
  } catch (err) {
    if (err instanceof Partly) {
      status = 'partly';
      note = err.message;
    } else {
      status = 'fails';
      const message = String(err?.message ?? err).split('\n')[0];
      note = message.includes('<!doctype')
        ? `HTTP ${err?.$metadata?.httpStatusCode ?? 500} with an HTML error page: the emulator crashed (traceback in its log)`
        : `${err?.name ?? 'Error'}: ${message.slice(0, 200)}`;
    }
  }
  const row = { service: SERVICE, candidate: CANDIDATE, command, detail, status, note };
  results.push(row);
  process.stdout.write(JSON.stringify(row) + '\n');
  process.stderr.write(`  [${status.padEnd(6)}] ${command} ${detail ? `(${detail}) ` : ''}${note ? `- ${note}` : ''}\n`);
  return status === 'works';
}

/** Runs `fn` and returns its result, or undefined if it throws (for setup steps whose failure a later check reports). */
export async function attempt(fn) {
  try {
    return await fn();
  } catch (err) {
    process.stderr.write(`  (setup) ${err?.name}: ${String(err?.message).split('\n')[0]}\n`);
    return undefined;
  }
}

export function assert(cond, message) {
  if (!cond) throw new Error(message);
}

/** Expects `fn` to throw an error named `name`. */
export async function expectError(name, fn) {
  try {
    await fn();
  } catch (err) {
    if (err?.name === name) return;
    throw new Error(`expected ${name}, got ${err?.name}: ${err?.message}`);
  }
  throw new Partly(`accepted; AWS throws ${name}`);
}

/** SECRET_HASH = Base64(HMAC-SHA256(clientSecret, username + clientId)), as in api/src/lib/cognito.ts. */
export function secretHash(secret, username, clientId) {
  return createHmac('sha256', secret).update(username + clientId).digest('base64');
}

/** RFC 6238 TOTP (SHA-1, 6 digits, 30 s), from a base32 secret as AssociateSoftwareToken returns it. */
export function totp(base32Secret, at = Date.now()) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const ch of base32Secret.replace(/=+$/, '').toUpperCase()) {
    const v = alphabet.indexOf(ch);
    if (v < 0) throw new Error('bad base32');
    bits += v.toString(2).padStart(5, '0');
  }
  const bytes = Buffer.from(bits.match(/.{8}/g).map((b) => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 1000 / 30)));
  const h = createHmac('sha1', bytes).update(counter).digest();
  const o = h[h.length - 1] & 0xf;
  const n = ((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000).toString().padStart(6, '0');
  return n;
}

/** Recent log output of the emulator container (cognito-local prints confirmation codes there). */
export function containerLogs() {
  const name = process.env.SPIKE_CONTAINER;
  if (!name) return '';
  const out = spawnSync('docker', ['logs', '--tail', '400', name], { encoding: 'utf8' });
  return `${out.stdout ?? ''}${out.stderr ?? ''}`;
}

export function decodeJwt(token) {
  const [h, p] = token.split('.');
  return { header: JSON.parse(Buffer.from(h, 'base64url')), payload: JSON.parse(Buffer.from(p, 'base64url')) };
}

export function summary() {
  const counts = results.reduce((a, r) => ({ ...a, [r.status]: (a[r.status] ?? 0) + 1 }), {});
  process.stderr.write(`  ${SERVICE} on ${CANDIDATE}: ${JSON.stringify(counts)}\n`);
}
