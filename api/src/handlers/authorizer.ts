// HTTP API Lambda authorizer (payload 2.0, simple responses). Decrypts the
// bearer JWE with the KMS-held RSA key, then fully validates the nested
// Cognito access token. API Gateway's native JWT authorizer cannot do either.
import type { APIGatewayRequestAuthorizerEventV2 } from 'aws-lambda';
import { verifyAccessToken } from '../lib/cognito.ts';
import { config } from '../lib/config.ts';
import { decryptJwe } from '../lib/jwe.ts';
import { kidFor, kmsUnwrap } from '../lib/kms.ts';

interface SimpleResponse {
  isAuthorized: boolean;
  context?: Record<string, string>;
}

const expectedKid = () => kidFor(config.jweKeyId);

export async function handler(event: APIGatewayRequestAuthorizerEventV2): Promise<SimpleResponse> {
  const header = event.headers?.authorization ?? '';
  const match = /^Bearer ([A-Za-z0-9_\-.]+)$/.exec(header);
  if (!match) return { isAuthorized: false };

  try {
    const inner = await decryptJwe(match[1], (ek) => kmsUnwrap(ek), expectedKid());
    const claims = await verifyAccessToken(inner);
    return {
      isAuthorized: true,
      context: { sub: claims.sub, username: claims.username, scope: claims.scope ?? '' },
    };
  } catch (err) {
    // Log the reason, never the token.
    console.warn('Authorization denied', err instanceof Error ? err.name + ': ' + err.message : 'unknown');
    return { isAuthorized: false };
  }
}
