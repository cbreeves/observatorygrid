// Compact JWE (RFC 7516) with RSA-OAEP-256 key encryption and A256GCM content
// encryption. Encryption uses the KMS key's public half locally; decryption
// recovers the content encryption key (CEK) through an injected unwrap function
// so the RSA private key never leaves KMS.
import { createCipheriv, createDecipheriv, publicEncrypt, randomBytes, constants, type KeyObject } from 'node:crypto';

export const JWE_ALG = 'RSA-OAEP-256';
export const JWE_ENC = 'A256GCM';

export interface JweHeader {
  alg: typeof JWE_ALG;
  enc: typeof JWE_ENC;
  kid: string;
  cty: 'JWT';
  typ: 'JWT';
}

const b64u = (buf: Buffer | string) => Buffer.from(buf).toString('base64url');
const fromB64u = (s: string) => Buffer.from(s, 'base64url');

export function encryptJwe(innerJwt: string, publicKey: KeyObject, kid: string): string {
  const header: JweHeader = { alg: JWE_ALG, enc: JWE_ENC, kid, cty: 'JWT', typ: 'JWT' };
  const protectedHeader = b64u(JSON.stringify(header));
  const cek = randomBytes(32);
  const iv = randomBytes(12);

  const encryptedKey = publicEncrypt(
    { key: publicKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
    cek,
  );

  const cipher = createCipheriv('aes-256-gcm', cek, iv);
  // RFC 7516 §5.1 step 14: the AAD is the ASCII of the encoded protected header.
  cipher.setAAD(Buffer.from(protectedHeader, 'ascii'));
  const ciphertext = Buffer.concat([cipher.update(innerJwt, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();

  return [protectedHeader, b64u(encryptedKey), b64u(iv), b64u(ciphertext), b64u(tag)].join('.');
}

export class JweError extends Error {}

/** Recovers the 32-byte CEK from the JWE encrypted key (KMS Decrypt in production). */
export type UnwrapKey = (encryptedKey: Buffer, kid: string) => Promise<Buffer>;

export async function decryptJwe(token: string, unwrap: UnwrapKey, expectedKid: string): Promise<string> {
  const parts = token.split('.');
  if (parts.length !== 5) throw new JweError('not a compact JWE');
  const [protectedHeader, ek, ivPart, ctPart, tagPart] = parts;

  let header: Partial<JweHeader>;
  try {
    header = JSON.parse(fromB64u(protectedHeader).toString('utf8'));
  } catch {
    throw new JweError('unreadable header');
  }
  // Accept exactly one algorithm pair and our own key: never let the token choose.
  if (header.alg !== JWE_ALG || header.enc !== JWE_ENC) throw new JweError('unexpected algorithms');
  if (header.kid !== expectedKid) throw new JweError('unexpected key');
  if ('zip' in header || 'crit' in header) throw new JweError('unsupported header parameter');

  const iv = fromB64u(ivPart);
  const tag = fromB64u(tagPart);
  if (iv.length !== 12 || tag.length !== 16) throw new JweError('bad iv or tag length');

  const cek = await unwrap(fromB64u(ek), header.kid);
  if (cek.length !== 32) throw new JweError('bad content key length');

  try {
    const decipher = createDecipheriv('aes-256-gcm', cek, iv);
    decipher.setAAD(Buffer.from(protectedHeader, 'ascii'));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(fromB64u(ctPart)), decipher.final()]).toString('utf8');
  } catch {
    throw new JweError('decryption failed');
  } finally {
    cek.fill(0);
  }
}
