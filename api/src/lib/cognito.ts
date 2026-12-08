import { createHmac } from 'node:crypto';
import { CognitoIdentityProviderClient } from '@aws-sdk/client-cognito-identity-provider';
import { GetSecretValueCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import { CognitoJwtVerifier } from 'aws-jwt-verify';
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

/** SECRET_HASH = Base64(HMAC-SHA256(clientSecret, username + clientId)). */
export async function secretHash(username: string): Promise<string> {
  return createHmac('sha256', await getClientSecret())
    .update(username + config.clientId)
    .digest('base64');
}

let accessVerifier: ReturnType<typeof makeAccessVerifier> | undefined;
let idVerifier: ReturnType<typeof makeIdVerifier> | undefined;

function makeAccessVerifier() {
  return CognitoJwtVerifier.create({ userPoolId: config.userPoolId, clientId: config.clientId, tokenUse: 'access' });
}
function makeIdVerifier() {
  return CognitoJwtVerifier.create({ userPoolId: config.userPoolId, clientId: config.clientId, tokenUse: 'id' });
}

/** Verifies a Cognito access token's signature, issuer, client, token_use, and expiry. */
export function verifyAccessToken(token: string) {
  accessVerifier ??= makeAccessVerifier();
  return accessVerifier.verify(token);
}

export function verifyIdToken(token: string) {
  idVerifier ??= makeIdVerifier();
  return idVerifier.verify(token);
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
