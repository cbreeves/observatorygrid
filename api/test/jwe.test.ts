import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, privateDecrypt, constants } from 'node:crypto';
import { CompactEncrypt, compactDecrypt } from 'jose';
import { decryptJwe, encryptJwe, JweError, type UnwrapKey } from '../src/lib/jwe.ts';

const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const kid = 'test-key';
// Stands in for KMS Decrypt with RSAES_OAEP_SHA_256.
const unwrap: UnwrapKey = async (ek) =>
  privateDecrypt({ key: privateKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, ek);
const inner = 'eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiIxMjMifQ.c2ln';

test('round trip', async () => {
  const jwe = encryptJwe(inner, publicKey, kid);
  assert.equal(jwe.split('.').length, 5);
  assert.equal(await decryptJwe(jwe, unwrap, kid), inner);
});

test('interoperates with jose in both directions', async () => {
  const ours = encryptJwe(inner, publicKey, kid);
  const { plaintext } = await compactDecrypt(ours, privateKey);
  assert.equal(new TextDecoder().decode(plaintext), inner);

  const theirs = await new CompactEncrypt(new TextEncoder().encode(inner))
    .setProtectedHeader({ alg: 'RSA-OAEP-256', enc: 'A256GCM', kid, cty: 'JWT', typ: 'JWT' })
    .encrypt(publicKey);
  assert.equal(await decryptJwe(theirs, unwrap, kid), inner);
});

test('rejects a modified header, ciphertext, or tag', async () => {
  const parts = encryptJwe(inner, publicKey, kid).split('.');
  const flip = (s: string) => {
    const b = Buffer.from(s, 'base64url');
    b[0] ^= 1;
    return b.toString('base64url');
  };
  for (const i of [3, 4]) {
    const tampered = parts.map((p, j) => (j === i ? flip(p) : p)).join('.');
    await assert.rejects(decryptJwe(tampered, unwrap, kid), JweError);
  }
  const header = JSON.parse(Buffer.from(parts[0], 'base64url').toString());
  const swapped = Buffer.from(JSON.stringify({ ...header, typ: 'JOSE' })).toString('base64url');
  await assert.rejects(decryptJwe([swapped, ...parts.slice(1)].join('.'), unwrap, kid), JweError);
});

test('rejects other algorithms and keys', async () => {
  const parts = encryptJwe(inner, publicKey, kid).split('.');
  const withHeader = (h: object) =>
    [Buffer.from(JSON.stringify(h)).toString('base64url'), ...parts.slice(1)].join('.');
  await assert.rejects(decryptJwe(withHeader({ alg: 'RSA1_5', enc: 'A256GCM', kid }), unwrap, kid), /algorithms/);
  await assert.rejects(decryptJwe(withHeader({ alg: 'dir', enc: 'A256GCM', kid }), unwrap, kid), /algorithms/);
  await assert.rejects(decryptJwe(withHeader({ alg: 'RSA-OAEP-256', enc: 'A256GCM', kid: 'x' }), unwrap, kid), /key/);
  await assert.rejects(decryptJwe('a.b.c', unwrap, kid), /compact/);
});
