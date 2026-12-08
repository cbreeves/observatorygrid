// Registration and sign-in. This function is the only holder of Cognito
// tokens: it signs users in as a confidential client, keeps the refresh token
// server-side, and gives the browser only (a) an HttpOnly session cookie and
// (b) a short-lived JWE that wraps the Cognito access token.
import { createHash } from 'node:crypto';
import type { APIGatewayProxyEventV2 } from 'aws-lambda';
import { DeleteContactCommand, SESv2Client } from '@aws-sdk/client-sesv2';
import {
  AdminDeleteUserCommand,
  AdminGetUserCommand,
  AdminInitiateAuthCommand,
  AdminRespondToAuthChallengeCommand,
  AdminSetUserMFAPreferenceCommand,
  AdminUserGlobalSignOutCommand,
  AssociateSoftwareTokenCommand,
  ConfirmForgotPasswordCommand,
  ConfirmSignUpCommand,
  ForgotPasswordCommand,
  ResendConfirmationCodeCommand,
  RevokeTokenCommand,
  SignUpCommand,
  VerifySoftwareTokenCommand,
  type AuthenticationResultType,
} from '@aws-sdk/client-cognito-identity-provider';
import { config } from '../lib/config.ts';
import {
  cognito, exchangeCode, getClientSecret, secretHash, supportedIdentityProviders, verifyAccessToken, verifyIdToken, type TokenSet,
} from '../lib/cognito.ts';
import {
  assertSameSite, clearCookie, errorResult, getCookie, HttpError, json, readJson, redirect, setCookie, str, type Result,
} from '../lib/http.ts';
import { encryptJwe } from '../lib/jwe.ts';
import { jwePublicKey } from '../lib/kms.ts';
import { deleteProfile, getProfile, setMfaEnabled, upsertProfileFromSignIn } from '../lib/profiles.ts';
import {
  createSession, deleteAllSessions, deleteMfaChallenge, deleteSession, loadSession, OAUTH_COOKIE, randomToken, saveMfaChallenge,
  saveOAuthState, SESSION_COOKIE, takeOAuthState, useMfaChallenge, type Session,
} from '../lib/sessions.ts';

/** URL path segment → Cognito identity provider name. */
const PROVIDERS: Record<string, string> = {
  google: 'Google',
  facebook: 'Facebook',
  apple: 'SignInWithApple',
};

/** Path keys of the social providers currently enabled on the app client. */
async function enabledProviders(): Promise<string[]> {
  const names = await supportedIdentityProviders();
  return Object.keys(PROVIDERS).filter((key) => names.includes(PROVIDERS[key]));
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const TOTP_CODE = /^\d{6}$/;
/** Matches the app client's AuthSessionValidity (minutes) in identity.yaml. */
const MFA_CHALLENGE_SECONDS = 5 * 60;
const ISSUER = 'ObservatoryGrid';
const callbackUrl = () => `${config.siteOrigin}/api/auth/callback`;

export async function handler(event: APIGatewayProxyEventV2): Promise<Result> {
  try {
    switch (event.routeKey) {
      case 'GET /api/auth/providers':
        return await providers();
      case 'POST /api/auth/register':
        return await register(event);
      case 'POST /api/auth/confirm':
        return await confirm(event);
      case 'POST /api/auth/resend':
        return await resend(event);
      case 'POST /api/auth/login':
        return await login(event);
      case 'POST /api/auth/mfa/challenge':
        return await mfaChallenge(event);
      case 'POST /api/auth/mfa/setup':
        return await mfaSetup(event);
      case 'POST /api/auth/mfa/verify':
        return await mfaVerify(event);
      case 'POST /api/auth/mfa/disable':
        return await mfaDisable(event);
      case 'POST /api/auth/forgot':
        return await forgot(event);
      case 'POST /api/auth/reset':
        return await reset(event);
      case 'POST /api/auth/refresh':
        return await refresh(event);
      case 'POST /api/auth/account/delete':
        return await deleteAccount(event);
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
  if (out.ChallengeName === 'SOFTWARE_TOKEN_MFA' && out.Session) {
    // Keep Cognito's challenge session server-side; the browser gets a random handle.
    const username = out.ChallengeParameters?.USER_ID_FOR_SRP ?? address;
    const challenge = await saveMfaChallenge(out.Session, username, MFA_CHALLENGE_SECONDS);
    return json(200, { next: 'mfa', challenge });
  }
  if (out.ChallengeName) {
    throw new HttpError(409, 'challenge_unsupported', 'This account needs a sign-in step this site does not support yet.');
  }
  return startSession(tokenSet(out.AuthenticationResult));
}

/** Second sign-in step: the code from the user's authenticator app. */
async function mfaChallenge(event: APIGatewayProxyEventV2): Promise<Result> {
  assertSameSite(event);
  const body = readJson(event);
  const id = str(body, 'challenge', 128);
  const code = totpCode(body);

  const challenge = await useMfaChallenge(id);
  if (!challenge) throw new HttpError(401, 'mfa_expired', 'That sign-in attempt has expired. Sign in again.');

  try {
    const out = await cognito.send(
      new AdminRespondToAuthChallengeCommand({
        UserPoolId: config.userPoolId,
        ClientId: config.clientId,
        ChallengeName: 'SOFTWARE_TOKEN_MFA',
        Session: challenge.cognitoSession,
        ChallengeResponses: {
          USERNAME: challenge.username,
          SOFTWARE_TOKEN_MFA_CODE: code,
          SECRET_HASH: await secretHash(challenge.username),
        },
      }),
    );
    await deleteMfaChallenge(id);
    return startSession(tokenSet(out.AuthenticationResult));
  } catch (err) {
    // A wrong code leaves the attempt open (up to its attempt limit); anything else ends it.
    if (err instanceof Error && err.name === 'CodeMismatchException') {
      throw new HttpError(400, 'bad_code', 'That code is not correct. Check your authenticator app and try again.');
    }
    await deleteMfaChallenge(id);
    if (err instanceof Error && err.name === 'NotAuthorizedException') {
      throw new HttpError(401, 'mfa_expired', 'That sign-in attempt has expired. Sign in again.');
    }
    throw err;
  }
}

/** Starts TOTP enrollment: returns the shared secret and an otpauth:// URI for a QR code. */
async function mfaSetup(event: APIGatewayProxyEventV2): Promise<Result> {
  assertSameSite(event);
  const { session } = await requireSession(event);
  const profile = await requirePasswordAccount(session.sub);

  const out = await cognito.send(new AssociateSoftwareTokenCommand({ AccessToken: await freshAccessToken(session) }));
  if (!out.SecretCode) throw new Error('Cognito returned no TOTP secret');

  const label = encodeURIComponent(`${ISSUER}:${profile.email}`);
  const params = new URLSearchParams({ secret: out.SecretCode, issuer: ISSUER, algorithm: 'SHA1', digits: '6', period: '30' });
  return json(200, { secret: out.SecretCode, otpauthUri: `otpauth://totp/${label}?${params}` });
}

/** Finishes enrollment with a first code from the app, then makes TOTP required at sign-in. */
async function mfaVerify(event: APIGatewayProxyEventV2): Promise<Result> {
  assertSameSite(event);
  const code = totpCode(readJson(event));
  const { session } = await requireSession(event);
  await requirePasswordAccount(session.sub);

  const out = await cognito.send(
    new VerifySoftwareTokenCommand({
      AccessToken: await freshAccessToken(session),
      UserCode: code,
      FriendlyDeviceName: 'Authenticator app',
    }),
  );
  if (out.Status !== 'SUCCESS') throw new HttpError(400, 'bad_code', 'That code is not correct. Try the next one.');

  await setTotp(session.username, true);
  await setMfaEnabled(session.sub, true);
  return json(200, { mfaEnabled: true });
}

/**
 * Turning MFA off is a step-up action: the caller must prove the password and
 * a current code, so a stolen session cookie alone cannot remove the second factor.
 */
async function mfaDisable(event: APIGatewayProxyEventV2): Promise<Result> {
  assertSameSite(event);
  const body = readJson(event);
  const password = str(body, 'password', 256);
  const code = totpCode(body);
  const { session } = await requireSession(event);
  await requirePasswordAccount(session.sub);

  if (!(await stepUp(session.username, password, code)).mfa) {
    throw new HttpError(409, 'mfa_not_enabled', 'Two-factor authentication is not turned on for this account.');
  }
  await setTotp(session.username, false);
  await setMfaEnabled(session.sub, false);
  return json(200, { mfaEnabled: false });
}

/**
 * Re-checks the password, and the authenticator code when MFA is on, before a
 * sensitive change. Tokens the check issues are revoked straight away.
 */
async function stepUp(username: string, password: string, code: string | undefined): Promise<{ mfa: boolean }> {
  const first = await cognito.send(
    new AdminInitiateAuthCommand({
      UserPoolId: config.userPoolId,
      ClientId: config.clientId,
      AuthFlow: 'ADMIN_USER_PASSWORD_AUTH',
      AuthParameters: { USERNAME: username, PASSWORD: password, SECRET_HASH: await secretHash(username) },
    }),
  );
  let result = first.AuthenticationResult;
  const mfa = first.ChallengeName === 'SOFTWARE_TOKEN_MFA' && !!first.Session;
  if (mfa) {
    if (!code) throw new HttpError(400, 'mfa_required', 'Enter the 6-digit code from your authenticator app.');
    const second = await cognito.send(
      new AdminRespondToAuthChallengeCommand({
        UserPoolId: config.userPoolId,
        ClientId: config.clientId,
        ChallengeName: 'SOFTWARE_TOKEN_MFA',
        Session: first.Session,
        ChallengeResponses: { USERNAME: username, SOFTWARE_TOKEN_MFA_CODE: code, SECRET_HASH: await secretHash(username) },
      }),
    );
    result = second.AuthenticationResult;
  } else if (first.ChallengeName) {
    throw new HttpError(409, 'challenge', 'Sign out and sign in again, then retry.');
  }
  if (result?.RefreshToken) {
    await cognito.send(new RevokeTokenCommand({ Token: result.RefreshToken, ClientId: config.clientId, ClientSecret: await getClientSecret() }));
  }
  return { mfa };
}

const ses = new SESv2Client({});

/**
 * Deletes the account. Password accounts confirm with the password (and code,
 * when MFA is on); every account confirms by typing its email address. Steps
 * run so that a failure part-way can be retried: the Cognito user goes last,
 * and the next sign-in would recreate a deleted profile until it does.
 */
async function deleteAccount(event: APIGatewayProxyEventV2): Promise<Result> {
  assertSameSite(event);
  const body = readJson(event);
  const { session } = await requireSession(event);
  const profile = await getProfile(session.sub);
  if (!profile) throw new HttpError(404, 'no_profile', 'No profile found. Sign out and sign in again.');
  if (str(body, 'confirmEmail', 320).toLowerCase() !== profile.email.toLowerCase()) {
    throw new HttpError(400, 'confirm_mismatch', 'Type your email address exactly as shown to confirm.');
  }
  if (profile.provider === 'Cognito') {
    const code = typeof body.code === 'string' && body.code.trim() ? totpCode(body) : undefined;
    await stepUp(session.username, str(body, 'password', 256), code);
  }

  try {
    await ses.send(new DeleteContactCommand({ ContactListName: config.contactList, EmailAddress: profile.email }));
  } catch (err) {
    if (!(err instanceof Error && err.name === 'NotFoundException')) throw err;
  }
  await deleteProfile(session.sub);
  // Revoke every refresh token, then remove the user; ignore a user already gone on retry.
  try {
    await cognito.send(new AdminUserGlobalSignOutCommand({ UserPoolId: config.userPoolId, Username: session.username }));
    await cognito.send(new AdminDeleteUserCommand({ UserPoolId: config.userPoolId, Username: session.username }));
  } catch (err) {
    if (!(err instanceof Error && err.name === 'UserNotFoundException')) throw err;
  }
  await deleteAllSessions(session.sub);
  return json(200, { deleted: true }, [clearCookie(SESSION_COOKIE)]);
}

function totpCode(body: Record<string, unknown>): string {
  const code = str(body, 'code', 16).replace(/\s/g, '');
  if (!TOTP_CODE.test(code)) throw new HttpError(400, 'invalid_code', 'Enter the 6-digit code from your authenticator app.');
  return code;
}

async function setTotp(username: string, enabled: boolean) {
  await cognito.send(
    new AdminSetUserMFAPreferenceCommand({
      UserPoolId: config.userPoolId,
      Username: username,
      SoftwareTokenMfaSettings: { Enabled: enabled, PreferredMfa: enabled },
    }),
  );
}

async function requireSession(event: APIGatewayProxyEventV2): Promise<{ id: string; session: Session }> {
  const id = getCookie(event, SESSION_COOKIE);
  const session = id ? await loadSession(id) : undefined;
  if (!id || !session) throw new HttpError(401, 'no_session', 'Your session has ended. Sign in again.');
  return { id, session };
}

/** MFA here protects password sign-in; social accounts use their provider's own MFA. */
async function requirePasswordAccount(sub: string) {
  const profile = await getProfile(sub);
  if (!profile) throw new HttpError(404, 'no_profile', 'No profile found. Sign out and sign in again.');
  if (profile.provider !== 'Cognito') {
    throw new HttpError(409, 'federated_account', 'Two-factor authentication for this account is managed by your sign-in provider.');
  }
  return profile;
}

/** A current Cognito access token for the session, from its stored refresh token. */
async function freshAccessToken(session: Session): Promise<string> {
  const out = await cognito.send(
    new AdminInitiateAuthCommand({
      UserPoolId: config.userPoolId,
      ClientId: config.clientId,
      AuthFlow: 'REFRESH_TOKEN_AUTH',
      // For a client with a secret, the refresh SECRET_HASH uses the Cognito username (the sub-style username).
      AuthParameters: { REFRESH_TOKEN: session.refreshToken, SECRET_HASH: await secretHash(session.username) },
    }),
  );
  const token = out.AuthenticationResult?.AccessToken;
  if (!token) throw new Error('Cognito returned no access token');
  return token;
}

function tokenSet(result: AuthenticationResultType | undefined): TokenSet {
  if (!result?.AccessToken || !result.IdToken || !result.RefreshToken) throw new Error('Cognito returned no tokens');
  return { accessToken: result.AccessToken, idToken: result.IdToken, refreshToken: result.RefreshToken };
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

  let accessToken: string;
  try {
    accessToken = await freshAccessToken(session);
  } catch (err) {
    // Revoked or expired refresh token, or a disabled user: end the session.
    if (err instanceof Error && (err.name === 'NotAuthorizedException' || err.name === 'UserNotFoundException')) {
      await deleteSession(id);
      return json(401, { error: 'session_ended' }, [clearCookie(SESSION_COOKIE)]);
    }
    throw err;
  }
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

/** Social sign-in options. If Cognito cannot be asked, offer email/password only. */
async function providers(): Promise<Result> {
  try {
    return json(200, { providers: await enabledProviders() });
  } catch (err) {
    console.error('Could not read the app client identity providers', err);
    return json(200, { providers: [] });
  }
}

async function socialStart(event: APIGatewayProxyEventV2): Promise<Result> {
  const key = event.pathParameters?.provider ?? '';
  const enabled = await enabledProviders().catch((err) => {
    console.error('Could not read the app client identity providers', err);
    return [] as string[];
  });
  if (!enabled.includes(key)) {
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
  // Cognito is the source of truth for MFA; mirror it onto the profile at each sign-in.
  const user = await cognito.send(new AdminGetUserCommand({ UserPoolId: config.userPoolId, Username: access.username }));
  await upsertProfileFromSignIn({
    mfaEnabled: user.UserMFASettingList?.includes('SOFTWARE_TOKEN_MFA') ?? false,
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
    EnableSoftwareTokenMFAException: [400, 'bad_code', 'That code is not correct. Try the next one.'],
    SoftwareTokenMFANotFoundException: [409, 'mfa_not_set_up', 'Start setting up your authenticator app again.'],
  };
  const hit = map[err.name];
  return hit ? new HttpError(...hit) : err;
}
