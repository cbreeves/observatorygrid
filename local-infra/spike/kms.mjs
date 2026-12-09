// SPDX-License-Identifier: Apache-2.0
// KMS: the calls in api/src/lib/kms.ts, with the JWE from api/src/lib/jwe.ts.
import { createPublicKey } from 'node:crypto';
import { Partly, assert, attempt, check, client, expectError, sdk, summary } from './lib.mjs';
import { decryptJwe, encryptJwe } from '../../api/src/lib/jwe.ts';

const { KMSClient, CreateKeyCommand, CreateAliasCommand, DecryptCommand, EncryptCommand, GetPublicKeyCommand } = sdk('@aws-sdk/client-kms');
const kms = client(KMSClient);

/** As kidFor() in lib/kms.ts: the JWE kid is the key's UUID, not its ARN. */
const kidFor = (keyIdOrArn) => keyIdOrArn.split('/').pop();

// --- seeding (what T-033's seed step needs) ---
let rsaKeyId;
let dataKeyId;
await check('CreateKey', 'seed: RSA_2048, ENCRYPT_DECRYPT', async () => {
  const out = await kms.send(new CreateKeyCommand({ KeySpec: 'RSA_2048', KeyUsage: 'ENCRYPT_DECRYPT', Description: 'spike jwe' }));
  rsaKeyId = out.KeyMetadata.KeyId;
  assert(out.KeyMetadata.EncryptionAlgorithms?.includes('RSAES_OAEP_SHA_256'), `EncryptionAlgorithms: ${out.KeyMetadata.EncryptionAlgorithms}`);
});
await check('CreateKey', 'seed: SYMMETRIC_DEFAULT', async () => {
  const out = await kms.send(new CreateKeyCommand({ Description: 'spike data' }));
  dataKeyId = out.KeyMetadata.KeyId;
});
const suffix = Date.now();
await check('CreateAlias', 'seed: aliases for both keys', async () => {
  await kms.send(new CreateAliasCommand({ AliasName: `alias/spike-data-${suffix}`, TargetKeyId: dataKeyId }));
  await kms.send(new CreateAliasCommand({ AliasName: `alias/spike-jwe-${suffix}`, TargetKeyId: rsaKeyId }));
});

// --- jwePublicKey() ---
let publicKey;
let kid;
await check('GetPublicKey', 'RSA-2048 SPKI DER, KeyId as ARN', async () => {
  const out = await kms.send(new GetPublicKeyCommand({ KeyId: rsaKeyId }));
  assert(out.PublicKey && out.KeyId, 'no public key');
  publicKey = createPublicKey({ key: Buffer.from(out.PublicKey), format: 'der', type: 'spki' });
  assert(publicKey.asymmetricKeyDetails?.modulusLength === 2048, 'not RSA-2048');
  kid = kidFor(out.KeyId);
  if (!out.KeyId.startsWith('arn:')) return `KeyId returned as "${out.KeyId}", not an ARN; kidFor() handles both`;
});

// --- kmsUnwrap(): decryptJwe with KMS Decrypt RSAES_OAEP_SHA_256 ---
await check('Decrypt', 'RSAES_OAEP_SHA_256 of a CEK wrapped by lib/jwe.ts', async () => {
  assert(publicKey, 'no public key (GetPublicKey failed)');
  const inner = 'header.payload.signature-of-an-inner-jwt';
  const token = encryptJwe(inner, publicKey, kid);
  const unwrap = async (encryptedKey) => {
    const out = await kms.send(new DecryptCommand({ KeyId: rsaKeyId, CiphertextBlob: encryptedKey, EncryptionAlgorithm: 'RSAES_OAEP_SHA_256' }));
    assert(out.Plaintext, 'no plaintext');
    return Buffer.from(out.Plaintext);
  };
  const back = await decryptJwe(token, unwrap, kid);
  assert(back === inner, 'round trip mismatch');
});
await check('Encrypt+Decrypt', 'diagnostic: RSAES_OAEP_SHA_256 round trip inside the emulator (not used by the API)', async () => {
  const out = await kms.send(new EncryptCommand({ KeyId: rsaKeyId, Plaintext: Buffer.alloc(32, 7), EncryptionAlgorithm: 'RSAES_OAEP_SHA_256' }));
  const len = out.CiphertextBlob.length;
  const back = await kms.send(new DecryptCommand({ KeyId: rsaKeyId, CiphertextBlob: out.CiphertextBlob, EncryptionAlgorithm: 'RSAES_OAEP_SHA_256' }));
  assert(Buffer.from(back.Plaintext).equals(Buffer.alloc(32, 7)), 'mismatch');
  // A real RSA-2048 ciphertext is 256 bytes; anything else is the emulator's own format.
  if (len !== 256) throw new Partly(`round trips, but the ciphertext is ${len} bytes, not a 256-byte RSA block: not real RSA-OAEP`);
});
await check('Decrypt', 'RSA: tampered encrypted key is refused', async () => {
  assert(publicKey, 'no public key');
  const token = encryptJwe('x.y.z', publicKey, kid).split('.');
  const ek = Buffer.from(token[1], 'base64url');
  ek[10] ^= 0xff;
  try {
    await kms.send(new DecryptCommand({ KeyId: rsaKeyId, CiphertextBlob: ek, EncryptionAlgorithm: 'RSAES_OAEP_SHA_256' }));
  } catch (err) {
    return `${err.name}`;
  }
  throw new Partly('tampered ciphertext decrypted');
});

// --- sealSecret() / openSecret() ---
const context = { purpose: 'refresh-token', record: 'spike-record' };
let sealed;
await check('Encrypt', 'symmetric, with EncryptionContext', async () => {
  const out = await kms.send(new EncryptCommand({ KeyId: dataKeyId, Plaintext: Buffer.from('a-refresh-token', 'utf8'), EncryptionContext: context }));
  sealed = Buffer.from(out.CiphertextBlob).toString('base64');
});
await check('Decrypt', 'symmetric, same EncryptionContext', async () => {
  const out = await kms.send(new DecryptCommand({ KeyId: dataKeyId, CiphertextBlob: Buffer.from(sealed, 'base64'), EncryptionContext: context }));
  assert(Buffer.from(out.Plaintext).toString('utf8') === 'a-refresh-token', 'mismatch');
});
await check('Decrypt', 'symmetric, wrong EncryptionContext is refused', async () => {
  await expectError('InvalidCiphertextException', () =>
    kms.send(new DecryptCommand({ KeyId: dataKeyId, CiphertextBlob: Buffer.from(sealed, 'base64'), EncryptionContext: { ...context, record: 'other' } })));
});
await check('Decrypt', 'symmetric, KeyId omitted', async () => {
  // DATA_KEY_ID may be a key id, ARN or alias; check the key id form decrypts without KeyId too.
  const out = await attempt(() => kms.send(new DecryptCommand({ CiphertextBlob: Buffer.from(sealed, 'base64'), EncryptionContext: context })));
  if (!out) throw new Partly('Decrypt without KeyId fails (the API always passes KeyId, so not needed)');
});

await check('GetPublicKey+Decrypt+Encrypt', 'KeyId = alias/... (stable ids for local config)', async () => {
  const jweAlias = `alias/spike-jwe-${suffix}`;
  const dataAlias = `alias/spike-data-${suffix}`;
  const pub = await kms.send(new GetPublicKeyCommand({ KeyId: jweAlias }));
  const key = createPublicKey({ key: Buffer.from(pub.PublicKey), format: 'der', type: 'spki' });
  const aliasKid = kidFor(pub.KeyId);
  const token = encryptJwe('a.b.c', key, aliasKid);
  const back = await decryptJwe(token, async (ek) => Buffer.from((await kms.send(new DecryptCommand({ KeyId: jweAlias, CiphertextBlob: ek, EncryptionAlgorithm: 'RSAES_OAEP_SHA_256' }))).Plaintext), aliasKid);
  assert(back === 'a.b.c', 'JWE via alias failed');
  const enc = await kms.send(new EncryptCommand({ KeyId: dataAlias, Plaintext: Buffer.from('t'), EncryptionContext: context }));
  await kms.send(new DecryptCommand({ KeyId: dataAlias, CiphertextBlob: enc.CiphertextBlob, EncryptionContext: context }));
  assert(aliasKid === kidFor(rsaKeyId), `kid from alias lookup is ${aliasKid}, not the key id`);
});

summary();
