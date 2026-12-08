// Registration and sign-in. This function is the only holder of Cognito
// tokens: it signs users in as a confidential client, keeps the refresh token
// server-side, and gives the browser only (a) an HttpOnly session cookie and
// (b) a short-lived JWE that wraps the Cognito access token.
import { createHash } from 'node:crypto';
import type { APIGatewayProxyEventV2 } from 'aws-lambda';
import {
  AdminInitiateAuthCommand,
  ConfirmForgotPasswordCommand,
  ConfirmSignUpCommand,
  ForgotPasswordCommand,
  ResendConfirmationCodeCommand,
  RevokeTokenCommand,
  SignUpCommand,
} from '@aws-sdk/client-cognito-identity-provider';
import { config } from '../lib/config.ts';
import { cognito, exchangeCode, getClientSecret, secretHash, verifyAccessToken, verifyIdToken, type TokenSet } from '../lib/cognito.ts';
import {
  assertSameSite, clearCookie, errorResult, getCookie, HttpError, json, readJson, redirect, setCookie, str, type Result,
} from '../lib/http.ts';
import { encryptJwe } from '../lib/jwe.ts';
import { jwePublicKey } from '../lib/kms.ts';
import { upsertProfileFromSignIn } from '../lib/profiles.ts';
import {
  createSession, deleteSession, loadSession, OAUTH_COOKIE, randomToken, saveOAuthState, SESSION_COOKIE, takeOAuthState,
} from '../lib/sessions.ts';

/** URL path segment → Cognito identity provider name. */
const PROVIDERS: Record<string, string> = {
  google: 'Google',
  facebook: 'Facebook',
  apple: 'SignInWithApple',
};

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const callbackUrl = () => `${config.siteOrigin}/api/auth/callback`;

export async function handler(event: APIGatewayProxyEventV2): Promise<Result> {
  try {
    switch (event.routeKey) {
      case 'GET /api/auth/providers':
        return json(200, { providers: config.enabledProviders.filter((p) => p in PROVIDERS) });
      case 'POST /api/auth/register':
        return await register(event);
      case 'POST /api/auth/confirm':
        return await confirm(event);
      case 'POST /api/auth/resend':
        return await resend(event);
      case 'POST /api/auth/login':
        return await login(event);
      case 'POST /api/auth/forgot':
        return await forgot(event);
      case 'POST /api/auth/reset':
        return await reset(event);
      case 'POST /api/auth/refresh':
        return await refresh(event);
      case 'POST /api/auth/logout':
        return await logout(event);
      case 'GET /api/auth/social/{provider}':
        return await socialStart(event);
      case 'GET /api/auth/callback':
        return await socialCallback(event);
      default:
        return json(404, { error: 'not_found' });
    }
  } catch (err) {
    return errorResult(cognitoError(err));
  }
}

function email(body: Record<string, unknown>): string {
  const value = str(body, 'email', 254).toLowerCase();
  if (!EMAIL.test(value)) throw new HttpError(400, 'invalid_email', 'Enter a valid email address.');
  return value;
}

async function register(event: APIGatewayProxyEventV2): Promise<Result> {
  assertSameSite(event);
  const body = readJson(event);
  const address = email(body);
  const out = await cognito.send(
    new SignUpCommand({
      ClientId: config.clientId,
      SecretHash: await secretHash(address),
      Username: address,
      Password: str(body, 'password', 256),
      UserAttributes: [
        { Name: 'email', Value: address },
        { Name: 'given_name', Value: str(body, 'givenName', 100) },
        { Name: 'family_name', Value: str(body, 'familyName', 100) },
      ],
    }),
  );
  return json(200, { next: 'confirm', destination: out.CodeDeliveryDetails?.Destination });
}

async function confirm(event: APIGatewayProxyEventV2): Promise<Result> {
  assertSameSite(event);
  const body = readJson(event);
  const address = email(body);
  await cognito.send(
    new ConfirmSignUpCommand({
      ClientId: config.clientId,
      SecretHash: await secretHash(address),
      Username: address,
      ConfirmationCode: str(body, 'code', 16),
    }),
  );
  return json(200, { next: 'signin' });
}

async function resend(event: APIGatewayProxyEventV2): Promise<Result> {
  assertSameSite(event);
  const address = email(readJson(event));
  await cognito.send(
    new ResendConfirmationCodeCommand({ ClientId: config.clientId, SecretHash: await secretHash(address), Username: address }),
  );
  return json(200, { next: 'confirm' });
}

async function login(event: APIGatewayProxyEventV2): Promise<Result> {
  assertSameSite(event);
  const body = readJson(event);
  const address = email(body);
  const out = await cognito.send(
    new AdminInitiateAuthCommand({
      UserPoolId: config.userPoolId,
      ClientId: config.clientId,
      AuthFlow: 'ADMIN_USER_PASSWORD_AUTH',
      AuthParameters: { USERNAME: address, PASSWORD: str(body, 'password', 256), SECRET_HASH: await secretHash(address) },
    }),
  );
  if (out.ChallengeName) {
    // MFA and forced password changes are not enabled on this pool yet.
    throw new HttpError(409, 'challenge_unsupported', 'This account needs a sign-in step this site does not support yet.');
  }
  const result = out.AuthenticationResult;
  if (!result?.AccessToken || !result.IdToken || !result.RefreshToken) throw new Error('Cognito returned no tokens');
  return startSession({ accessToken: result.AccessToken, idToken: result.IdToken, refreshToken: result.RefreshToken });
}

async function forgot(event: APIGatewayProxyEventV2): Promise<Result> {
  assertSameSite(event);
  const address = email(readJson(event));
  try {
    await cognito.send(
      new ForgotPasswordCommand({ ClientId: config.clientId, SecretHash: await secretHash(address), Username: address }),
    );
  } catch (err) {
    // Same answer whether or not the account exists.
    if (!(err instanceof Error && err.name === 'UserNotFoundException')) throw err;
  }
  return json(200, { next: 'reset' });
}

async function reset(event: APIGatewayProxyEventV2): Promise<Result> {
  assertSameSite(event);
  const body = readJson(event);
  const address = email(body);
  await cognito.send(
    new ConfirmForgotPasswordCommand({
      ClientId: config.clientId,
      SecretHash: await secretHash(address),
      Username: address,
      ConfirmationCode: str(body, 'code', 16),
      Password: str(body, 'password', 256),
    }),
  );
  return json(200, { next: 'signin' });
}

/** Issues a new JWE from the session's refresh token. Called on page load and before expiry. */
async function refresh(event: APIGatewayProxyEventV2): Promise<Result> {
  assertSameSite(event);
  const id = getCookie(event, SESSION_COOKIE);
  const session = id ? await loadSession(id) : undefined;
  if (!id || !session) return json(401, { error: 'no_session' }, [clearCookie(SESSION_COOKIE)]);

  let accessToken: string | undefined;
  try {
    const out = await cognito.send(
      new AdminInitiateAuthCommand({
        UserPoolId: config.userPoolId,
        ClientId: config.clientId,
        AuthFlow: 'REFRESH_TOKEN_AUTH',
        // For a client with a secret, the refresh SECRET_HASH uses the Cognito username (the sub-style username).
        AuthParameters: { REFRESH_TOKEN: session.refreshToken, SECRET_HASH: await secretHash(session.username) },
      }),
    );
    accessToken = out.AuthenticationResult?.AccessToken;
  } catch (err) {
    // Revoked or expired refresh token, or a disabled user: end the session.
    if (err instanceof Error && err.name === 'NotAuthorizedException') {
      await deleteSession(id);
      return json(401, { error: 'session_ended' }, [clearCookie(SESSION_COOKIE)]);
    }
    throw err;
  }
  if (!accessToken) throw new Error('Cognito returned no access token');
  return json(200, await wrap(accessToken));
}

async function logout(event: APIGatewayProxyEventV2): Promise<Result> {
  assertSameSite(event);
  const id = getCookie(event, SESSION_COOKIE);
  const session = id ? await loadSession(id) : undefined;
  if (id && session) {
    // Revoking the refresh token also invalidates access tokens issued from it for Cognito's own APIs.
    await cognito.send(
      new RevokeTokenCommand({ Token: session.refreshToken, ClientId: config.clientId, ClientSecret: await getClientSecret() }),
    );
    await deleteSession(id);
  }
  return json(200, { signedOut: true }, [clearCookie(SESSION_COOKIE)]);
}

async function socialStart(event: APIGatewayProxyEventV2): Promise<Result> {
  const key = event.pathParameters?.provider ?? '';
  if (!(key in PROVIDERS) || !config.enabledProviders.includes(key)) {
    return redirect('/signin?error=provider');
  }
  const state = randomToken();
  const codeVerifier = randomToken();
  await saveOAuthState(state, codeVerifier, key);

  const authorize = new URL(`https://${config.cognitoDomain}/oauth2/authorize`);
  authorize.search = new URLSearchParams({
    response_type: 'code',
    client_id: config.clientId,
    redirect_uri: callbackUrl(),
    identity_provider: PROVIDERS[key],
    scope: 'openid email profile',
    state,
    code_challenge: createHash('sha256').update(codeVerifier).digest('base64url'),
    code_challenge_method: 'S256',
  }).toString();

  // The cookie binds the transaction to this browser, so a state value lifted
  // from someone else's redirect cannot complete a login here.
  return redirect(authorize.toString(), [setCookie(OAUTH_COOKIE, state, 600)]);
}

async function socialCallback(event: APIGatewayProxyEventV2): Promise<Result> {
  const query = event.queryStringParameters ?? {};
  const clear = clearCookie(OAUTH_COOKIE);
  if (query.error) return redirect('/signin?error=cancelled', [clear]);

  const state = query.state;
  const code = query.code;
  if (!state || !code || getCookie(event, OAUTH_COOKIE) !== state) {
    return redirect('/signin?error=state', [clear]);
  }
  const transaction = await takeOAuthState(state);
  if (!transaction) return redirect('/signin?error=state', [clear]);

  try {
    const tokens = await exchangeCode(code, transaction.codeVerifier, callbackUrl());
    const { cookie } = await establish(tokens);
    // The page that loads next calls /api/auth/refresh for its JWE.
    return redirect('/profile', [clear, cookie]);
  } catch (err) {
    console.error('Social sign-in failed', err);
    return redirect('/signin?error=social', [clear]);
  }
}

async function startSession(tokens: TokenSet): Promise<Result> {
  const { cookie, accessToken } = await establish(tokens);
  return json(200, await wrap(accessToken), [cookie]);
}

/** Verifies fresh tokens, records the sign-in on the profile, and opens a server-side session. */
async function establish(tokens: TokenSet) {
  const [access, id] = await Promise.all([verifyAccessToken(tokens.accessToken), verifyIdToken(tokens.idToken)]);
  if (access.sub !== id.sub) throw new Error('Token subjects differ');

  const identities = id.identities as Array<{ providerName?: string }> | undefined;
  const provider = identities?.[0]?.providerName ?? 'Cognito';
  await upsertProfileFromSignIn({
    sub: id.sub,
    email: String(id.email ?? ''),
    // Federated providers vouch for the address; Cognito users verified it with a code.
    emailVerified: String(id.email_verified) === 'true' || provider !== 'Cognito',
    givenName: String(id.given_name ?? ''),
    familyName: String(id.family_name ?? ''),
    provider,
  });

  const session = await createSession(access.sub, access.username, tokens.refreshToken);
  return { cookie: setCookie(SESSION_COOKIE, session.id, session.maxAge), accessToken: tokens.accessToken };
}

/** Wraps a Cognito access token in a JWE for the browser. Its expiry is the inner token's. */
async function wrap(accessToken: string) {
  const claims = await verifyAccessToken(accessToken);
  const { key, kid } = await jwePublicKey();
  return { token: encryptJwe(accessToken, key, kid), expiresAt: claims.exp };
}

/** Turns Cognito exceptions into messages the sign-up and sign-in pages can show. */
function cognitoError(err: unknown): unknown {
  if (!(err instanceof Error) || err instanceof HttpError) return err;
  const map: Record<string, [number, string, string]> = {
    UsernameExistsException: [409, 'exists', 'An account with this email already exists. Try signing in.'],
    InvalidPasswordException: [400, 'weak_password', err.message.replace(/^Password did not conform with policy: /, '')],
    CodeMismatchException: [400, 'bad_code', 'That code is not correct.'],
    ExpiredCodeException: [400, 'expired_code', 'That code has expired. Request a new one.'],
    NotAuthorizedException: [401, 'bad_credentials', 'Incorrect email or password.'],
    UserNotFoundException: [401, 'bad_credentials', 'Incorrect email or password.'],
    UserNotConfirmedException: [403, 'unconfirmed', 'Confirm your email address to finish registering.'],
    LimitExceededException: [429, 'rate_limited', 'Too many attempts. Wait a few minutes and try again.'],
    TooManyRequestsException: [429, 'rate_limited', 'Too many attempts. Wait a few minutes and try again.'],
    TooManyFailedAttemptsException: [429, 'rate_limited', 'Too many attempts. Wait a few minutes and try again.'],
    InvalidParameterException: [400, 'invalid', 'Some of the details are not valid.'],
  };
  const hit = map[err.name];
  return hit ? new HttpError(...hit) : err;
}
