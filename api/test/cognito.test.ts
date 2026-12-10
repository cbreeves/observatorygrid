// Token verification settings (docs/design/local-infra.md §2.2, §3): COGNITO_JWKS_URI
// is optional; without it verification is exactly as before, and with it only
// the place the keys are read from changes. Tokens are signed locally and the
// JWKS is served by a local HTTP server: nothing here calls AWS.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createSign, generateKeyPairSync, type KeyObject } from 'node:crypto';
import { config } from '../src/lib/config.ts';
import { jwksCacheFor, makeVerifiers } from '../src/lib/cognito.ts';

const POOL = 'us-east-1_testpool';
const OTHER_POOL = 'us-east-1_otherpool';
const CLIENT = 'client-1';
const ISSUER = `https://cognito-idp.us-east-1.amazonaws.com/${POOL}`;
const KID = 'key-1';

const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const other = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwks = { keys: [{ ...(publicKey.export({ format: 'jwk' }) as Record<string, string>), kid: KID, alg: 'RS256', use: 'sig' }] };

let hits = 0;
const server = createServer((req, res) => {
  hits++;
  if (req.url === '/jwks.json') {
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(jwks));
  } else {
    res.writeHead(404).end();
  }
});
await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
const JWKS_URI = `http://127.0.0.1:${(server.address() as AddressInfo).port}/jwks.json`;
after(() => server.close());

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
function sign(payload: Record<string, unknown>, key: KeyObject = privateKey, kid = KID): string {
  const head = `${b64({ alg: 'RS256', kid })}.${b64(payload)}`;
  return `${head}.${createSign('RSA-SHA256').update(head).sign(key).toString('base64url')}`;
}
const now = () => Math.floor(Date.now() / 1000);
const access = (over: Record<string, unknown> = {}) =>
  sign({ sub: 'sub-1', iss: ISSUER, client_id: CLIENT, token_use: 'access', username: 'u1', iat: now(), exp: now() + 600, ...over });
const id = (over: Record<string, unknown> = {}) =>
  sign({ sub: 'sub-1', iss: ISSUER, aud: CLIENT, token_use: 'id', email: 'a@example.test', iat: now(), exp: now() + 600, ...over });

/** Tokens every verifier must refuse, whatever the settings. */
function badTokens(): [string, string][] {
  const [h, p] = access().split('.');
  const forged = b64({ ...JSON.parse(Buffer.from(p, 'base64url').toString()), 'cognito:groups': ['admin'] });
  const resigned = `${h}.${forged}.${createSign('RSA-SHA256').update(`${h}.${forged}`).sign(other.privateKey).toString('base64url')}`;
  return [
    ['tampered payload', `${h}.${forged}.${access().split('.')[2]}`],
    ['re-signed with another key', resigned],
    ['wrong client', access({ client_id: 'other-client' })],
    ['id token as access token', id()],
    ['expired', access({ iat: now() - 1200, exp: now() - 600 })],
    ['another issuer (another user pool)', access({ iss: `https://cognito-idp.us-east-1.amazonaws.com/${OTHER_POOL}` })],
    ['an emulator issuer', access({ iss: `http://127.0.0.1:5001/${POOL}` })],
    ['no signature', `${access().split('.').slice(0, 2).join('.')}.`],
  ];
}

test('config.cognitoJwksUri is undefined unless COGNITO_JWKS_URI is set and non-empty', () => {
  const saved = process.env.COGNITO_JWKS_URI;
  try {
    delete process.env.COGNITO_JWKS_URI;
    assert.equal(config.cognitoJwksUri, undefined);
    process.env.COGNITO_JWKS_URI = '';
    assert.equal(config.cognitoJwksUri, undefined);
    process.env.COGNITO_JWKS_URI = JWKS_URI;
    assert.equal(config.cognitoJwksUri, JWKS_URI);
  } finally {
    if (saved === undefined) delete process.env.COGNITO_JWKS_URI;
    else process.env.COGNITO_JWKS_URI = saved;
  }
});

test('unset: no custom JWKS cache, so aws-jwt-verify derives and fetches the JWKS itself', () => {
  assert.equal(jwksCacheFor(undefined), undefined);
  assert.equal(jwksCacheFor(''), undefined);
});

test('unset: the issuer, client and token_use checks are today\'s, and the local JWKS URI is never read', async () => {
  const before = hits;
  const v = makeVerifiers({ userPoolId: POOL, clientId: CLIENT, jwksUri: undefined });
  // Preload the keys so the default cache never goes to cognito-idp.<region>.amazonaws.com.
  v.access.cacheJwks(jwks as never);
  v.id.cacheJwks(jwks as never);
  assert.equal((await v.access.verify(access())).sub, 'sub-1');
  assert.equal((await v.id.verify(id())).sub, 'sub-1');
  for (const [name, token] of badTokens()) await assert.rejects(v.access.verify(token), name);
  await assert.rejects(v.id.verify(access()), 'access token as id token');
  await assert.rejects(v.id.verify(id({ aud: 'other-client' })), 'id token for another client');
  assert.equal(hits, before, 'the JWKS server was not contacted');
});

test('unset: without preloaded keys the verifier does not fall back to any local address', async () => {
  const before = hits;
  const v = makeVerifiers({ userPoolId: POOL, clientId: CLIENT, jwksUri: undefined });
  // The default fetcher would go to the AWS issuer's https JWKS; make that fail fast and visibly.
  const cache = (v.access as unknown as { jwksCache: { fetcher: { fetch: (uri: string) => Promise<ArrayBuffer> } } }).jwksCache;
  const asked: string[] = [];
  cache.fetcher = { fetch: async (uri: string) => { asked.push(uri); throw new Error('no network in tests'); } };
  await assert.rejects(v.access.verify(access()));
  assert.deepEqual(asked, [`${ISSUER}/.well-known/jwks.json`]);
  assert.equal(hits, before);
});

test('set: tokens verify with keys read from COGNITO_JWKS_URI over http', async () => {
  const before = hits;
  const v = makeVerifiers({ userPoolId: POOL, clientId: CLIENT, jwksUri: JWKS_URI });
  assert.equal((await v.access.verify(access())).sub, 'sub-1');
  assert.equal((await v.id.verify(id())).email, 'a@example.test');
  assert.ok(hits > before, 'the JWKS came from the configured URI');
});

test('set: the failure paths are refused exactly as when unset', async () => {
  const v = makeVerifiers({ userPoolId: POOL, clientId: CLIENT, jwksUri: JWKS_URI });
  for (const [name, token] of badTokens()) await assert.rejects(v.access.verify(token), name);
  await assert.rejects(v.id.verify(access()), 'access token as id token');
  await assert.rejects(v.id.verify(id({ aud: 'other-client' })), 'id token for another client');
  await assert.rejects(v.access.verify(sign({ sub: 's', iss: ISSUER, client_id: CLIENT, token_use: 'access', exp: now() + 60 }, privateKey, 'unknown-kid')),
    'a key id the JWKS does not have');
});

test('set: a JWKS URI that fails refuses the token', async () => {
  const v = makeVerifiers({ userPoolId: POOL, clientId: CLIENT, jwksUri: JWKS_URI.replace('jwks.json', 'missing.json') });
  await assert.rejects(v.access.verify(access()));
});
