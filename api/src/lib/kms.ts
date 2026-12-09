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

// ------------------------------------------------------------ site locations (docs/design/equipment.md §6)

/** The KMS client's `send`, or a stub in tests. */
export interface KmsSender {
  send(command: EncryptCommand | DecryptCommand): Promise<{ CiphertextBlob?: Uint8Array; Plaintext?: Uint8Array }>;
}

export const kmsClient: KmsSender = kms as unknown as KmsSender;

export interface SiteLocation {
  latitude: number;
  longitude: number;
}

/** The encryption context of a site location. The equipment function's IAM allows the data key only with this purpose. */
export const siteLocationContext = (sub: string) => ({ purpose: 'site-location', sub });

/**
 * Encrypts a site's exact location under the data key, bound to its owner. Errors carry only the KMS
 * error's name, never the location.
 */
export async function sealSiteLocation(location: SiteLocation, sub: string, client: KmsSender = kmsClient, keyId = config.dataKeyId): Promise<string> {
  const plaintext = JSON.stringify({ latitude: location.latitude, longitude: location.longitude });
  let out: { CiphertextBlob?: Uint8Array };
  try {
    out = await client.send(new EncryptCommand({ KeyId: keyId, Plaintext: Buffer.from(plaintext, 'utf8'), EncryptionContext: siteLocationContext(sub) }));
  } catch (err) {
    throw new Error(`site location: encrypt failed (${errorName(err)})`);
  }
  if (!out.CiphertextBlob) throw new Error('site location: KMS returned no ciphertext');
  return Buffer.from(out.CiphertextBlob).toString('base64');
}

/**
 * Decrypts a site location sealed by sealSiteLocation for the same owner. Throws (with only the KMS
 * error's name) if the ciphertext was made for someone else, was tampered with, or isn't a location.
 */
export async function openSiteLocation(ciphertext: string, sub: string, client: KmsSender = kmsClient, keyId = config.dataKeyId): Promise<SiteLocation> {
  let out: { Plaintext?: Uint8Array };
  try {
    out = await client.send(new DecryptCommand({ KeyId: keyId, CiphertextBlob: Buffer.from(ciphertext, 'base64'), EncryptionContext: siteLocationContext(sub) }));
  } catch (err) {
    throw new Error(`site location: decrypt failed (${errorName(err)})`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(out.Plaintext ?? new Uint8Array()).toString('utf8'));
  } catch {
    throw new Error('site location: not a location');
  }
  const { latitude, longitude } = (parsed ?? {}) as Record<string, unknown>;
  if (typeof latitude !== 'number' || typeof longitude !== 'number' || !Number.isFinite(latitude) || !Number.isFinite(longitude)) {
    throw new Error('site location: not a location');
  }
  return { latitude, longitude };
}

const errorName = (err: unknown) => (err instanceof Error && /^\w{1,64}$/.test(err.name) ? err.name : 'error');
