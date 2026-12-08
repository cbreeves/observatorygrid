import { createPublicKey, type KeyObject } from 'node:crypto';
import { DecryptCommand, EncryptCommand, GetPublicKeyCommand, KMSClient } from '@aws-sdk/client-kms';
import { config } from './config.ts';

const kms = new KMSClient({});

let publicKey: Promise<{ key: KeyObject; kid: string }> | undefined;

/** The JWE key's public half, fetched once per execution environment. */
export function jwePublicKey(): Promise<{ key: KeyObject; kid: string }> {
  publicKey ??= kms.send(new GetPublicKeyCommand({ KeyId: config.jweKeyId })).then((out) => {
    if (!out.PublicKey || !out.KeyId) throw new Error('KMS returned no public key');
    return {
      key: createPublicKey({ key: Buffer.from(out.PublicKey), format: 'der', type: 'spki' }),
      kid: kidFor(out.KeyId),
    };
  });
  return publicKey;
}

/** The JWE `kid` is the key's UUID, not its full ARN. */
export function kidFor(keyIdOrArn: string): string {
  return keyIdOrArn.split('/').pop()!;
}

/** Recovers a JWE content encryption key with the RSA private key held in KMS. */
export async function kmsUnwrap(encryptedKey: Buffer): Promise<Buffer> {
  const out = await kms.send(
    new DecryptCommand({
      KeyId: config.jweKeyId,
      CiphertextBlob: encryptedKey,
      EncryptionAlgorithm: 'RSAES_OAEP_SHA_256',
    }),
  );
  if (!out.Plaintext) throw new Error('KMS returned no plaintext');
  return Buffer.from(out.Plaintext);
}

/** Encrypts a stored secret (a refresh token) under the data key, bound to its record. */
export async function sealSecret(plaintext: string, recordId: string): Promise<string> {
  const out = await kms.send(
    new EncryptCommand({
      KeyId: config.dataKeyId,
      Plaintext: Buffer.from(plaintext, 'utf8'),
      EncryptionContext: { purpose: 'refresh-token', record: recordId },
    }),
  );
  return Buffer.from(out.CiphertextBlob!).toString('base64');
}

export async function openSecret(ciphertext: string, recordId: string): Promise<string> {
  const out = await kms.send(
    new DecryptCommand({
      KeyId: config.dataKeyId,
      CiphertextBlob: Buffer.from(ciphertext, 'base64'),
      EncryptionContext: { purpose: 'refresh-token', record: recordId },
    }),
  );
  return Buffer.from(out.Plaintext!).toString('utf8');
}
