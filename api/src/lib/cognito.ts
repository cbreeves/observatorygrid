import { createHmac } from 'node:crypto';
import { CognitoIdentityProviderClient, DescribeUserPoolClientCommand } from '@aws-sdk/client-cognito-identity-provider';
import { GetSecretValueCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import { CognitoJwtVerifier } from 'aws-jwt-verify';
import { SimpleJwksCache } from 'aws-jwt-verify/jwk';
import { config } from './config.ts';

export const cognito = new CognitoIdentityProviderClient({});
const secrets = new SecretsManagerClient({});

let clientSecret: Promise<string> | undefined;

/** The confidential app client's secret, read from Secrets Manager once per environment. */
export function getClientSecret(): Promise<string> {
  clientSecret ??= secrets
    .send(new GetSecretValueCommand({ SecretId: config.clientSecretArn }))
    .then((out) => {
      if (!out.SecretString) throw new Error('Client secret is empty');
      return out.SecretString;
    });
  return clientSecret;
}

const PROVIDER_TTL_MS = 5 * 60 * 1000;
let supported: { names: Promise<string[]>; expires: number } | undefined;

/**
 * Identity providers enabled on the app client (for example COGNITO, Google),
 * read from Cognito rather than from a stack export so that turning a provider
 * on in identity.yaml needs no API redeploy. Cached for five minutes; a failed
 * lookup is not cached.
 */
export function supportedIdentityProviders(): Promise<string[]> {
  if (!supported || Date.now() >= supported.expires) {
    const names = cognito
      .send(new DescribeUserPoolClientCommand({ UserPoolId: config.userPoolId, ClientId: config.clientId }))
      .then((out) => out.UserPoolClient?.SupportedIdentityProviders ?? []);
    names.catch(() => { supported = undefined; });
    supported = { names, expires: Date.now() + PROVIDER_TTL_MS };
  }
  return supported.names;
}

/** SECRET_HASH = Base64(HMAC-SHA256(clientSecret, username + clientId)). */
export async function secretHash(username: string): Promise<string> {
  return createHmac('sha256', await getClientSecret())
    .update(username + config.clientId)
    .digest('base64');
}

export interface VerifierSettings {
  userPoolId: string;
  clientId: string;
  /** COGNITO_JWKS_URI; undefined in AWS. */
  jwksUri: string | undefined;
}

/**
 * The JWKS cache for COGNITO_JWKS_URI, or undefined when the setting is absent
 * (always, in AWS): then aws-jwt-verify derives the JWKS address from the user
 * pool and fetches it itself, exactly as without this setting. When present,
 * every key lookup reads that URI instead (over http or https: aws-jwt-verify's
 * own fetcher refuses http). Issuer, client, token_use, expiry and signature are
 * checked the same way in both cases (docs/design/local-infra.md §2.2).
 */
export function jwksCacheFor(jwksUri: string | undefined): SimpleJwksCache | undefined {
  if (!jwksUri) return undefined;
  return new SimpleJwksCache({
    fetcher: {
      async fetch() {
        const response = await fetch(jwksUri);
        if (!response.ok) throw new Error(`JWKS fetch returned ${response.status}`);
        return response.arrayBuffer();
      },
    },
  });
}

export function makeVerifiers(s: VerifierSettings) {
  const jwksCache = jwksCacheFor(s.jwksUri);
  const extra = jwksCache ? { jwksCache } : undefined;
  return {
    access: CognitoJwtVerifier.create({ userPoolId: s.userPoolId, clientId: s.clientId, tokenUse: 'access' }, extra),
    id: CognitoJwtVerifier.create({ userPoolId: s.userPoolId, clientId: s.clientId, tokenUse: 'id' }, extra),
  };
}

let verifiers: ReturnType<typeof makeVerifiers> | undefined;
const getVerifiers = () =>
  (verifiers ??= makeVerifiers({ userPoolId: config.userPoolId, clientId: config.clientId, jwksUri: config.cognitoJwksUri }));

/** Verifies a Cognito access token's signature, issuer, client, token_use, and expiry. */
export function verifyAccessToken(token: string) {
  return getVerifiers().access.verify(token);
}

export function verifyIdToken(token: string) {
  return getVerifiers().id.verify(token);
}

export interface TokenSet {
  accessToken: string;
  idToken: string;
  refreshToken: string;
}

/** Exchanges an authorization code (with its PKCE verifier) at the Cognito token endpoint. */
export async function exchangeCode(code: string, codeVerifier: string, redirectUri: string): Promise<TokenSet> {
  const basic = Buffer.from(`${config.clientId}:${await getClientSecret()}`).toString('base64');
  const response = await fetch(`https://${config.cognitoDomain}/oauth2/token`, {
    method: 'POST',
    headers: { authorization: `Basic ${basic}`, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: config.clientId,
      code,
      redirect_uri: redirectUri,
      code_verifier: codeVerifier,
    }),
  });
  if (!response.ok) throw new Error(`Token endpoint returned ${response.status}`);
  const body = (await response.json()) as { access_token?: string; id_token?: string; refresh_token?: string };
  if (!body.access_token || !body.id_token || !body.refresh_token) throw new Error('Token endpoint omitted tokens');
  return { accessToken: body.access_token, idToken: body.id_token, refreshToken: body.refresh_token };
}
