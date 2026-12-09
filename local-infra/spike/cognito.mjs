// SPDX-License-Identifier: Apache-2.0
// Cognito: every command in api/src/handlers/auth.ts, admin.ts, lib/cognito.ts,
// lib/erasure.ts and lib/researcher-review.ts, with their arguments, plus
// token verification with aws-jwt-verify against the emulator's JWKS.
import {
  CANDIDATE, Partly, RUN_ID, assert, attempt, check, client, containerLogs, decodeJwt, localFetch, sdk, secretHash, summary, totp,
} from './lib.mjs';

const C = sdk('@aws-sdk/client-cognito-identity-provider');
const { CognitoJwtVerifier, JwtVerifier } = sdk('aws-jwt-verify');
const { SimpleJwksCache } = sdk('aws-jwt-verify/jwk');
const cognito = client(C.CognitoIdentityProviderClient);
const endpoint = process.env.AWS_ENDPOINT_URL_COGNITO_IDENTITY_PROVIDER;

const PASSWORD = 'Local-dev-1!pass';
const NEW_PASSWORD = 'Local-dev-2!pass';
const domain = 'observatorygrid.test';

let poolId;
let clientId;
let clientSecret;
const hash = (username) => secretHash(clientSecret ?? '', username, clientId);

// ---------------------------------------------------------------- seeding
await check('CreateUserPool', 'seed: email as username, TOTP MFA optional, password policy', async () => {
  const out = await cognito.send(new C.CreateUserPoolCommand({
    PoolName: `og-spike-${RUN_ID}`,
    UsernameAttributes: ['email'],
    AutoVerifiedAttributes: ['email'],
    MfaConfiguration: 'OPTIONAL',
    Policies: { PasswordPolicy: { MinimumLength: 12, RequireLowercase: true, RequireUppercase: true, RequireNumbers: true, RequireSymbols: true } },
    Schema: [{ Name: 'given_name', AttributeDataType: 'String', Mutable: true }, { Name: 'family_name', AttributeDataType: 'String', Mutable: true }],
  }));
  poolId = out.UserPool.Id;
  if (!CognitoJwtVerifier.USER_POOL_ID_REGEX.test(poolId)) {
    throw new Partly(`pool id "${poolId}" is not <region>_<id>: CognitoJwtVerifier.create() rejects it`);
  }
});
await check('SetUserPoolMfaConfig', 'seed: SOFTWARE_TOKEN_MFA enabled, OPTIONAL', async () => {
  await cognito.send(new C.SetUserPoolMfaConfigCommand({ UserPoolId: poolId, MfaConfiguration: 'OPTIONAL', SoftwareTokenMfaConfiguration: { Enabled: true } }));
});
await check('CreateUserPoolClient', 'seed: GenerateSecret, ADMIN_USER_PASSWORD_AUTH + REFRESH_TOKEN_AUTH, revocation', async () => {
  const out = await cognito.send(new C.CreateUserPoolClientCommand({
    UserPoolId: poolId, ClientName: 'web', GenerateSecret: true,
    ExplicitAuthFlows: ['ALLOW_ADMIN_USER_PASSWORD_AUTH', 'ALLOW_REFRESH_TOKEN_AUTH'],
    EnableTokenRevocation: true, SupportedIdentityProviders: ['COGNITO'],
    ReadAttributes: ['email', 'email_verified', 'given_name', 'family_name'], WriteAttributes: ['email', 'given_name', 'family_name'],
    AccessTokenValidity: 15, IdTokenValidity: 15, RefreshTokenValidity: 30,
    TokenValidityUnits: { AccessToken: 'minutes', IdToken: 'minutes', RefreshToken: 'days' },
  }));
  clientId = out.UserPoolClient.ClientId;
  clientSecret = out.UserPoolClient.ClientSecret;
  if (!clientSecret) throw new Partly('no ClientSecret generated');
});
await check('DescribeUserPoolClient', 'SupportedIdentityProviders (supportedIdentityProviders())', async () => {
  const out = await cognito.send(new C.DescribeUserPoolClientCommand({ UserPoolId: poolId, ClientId: clientId }));
  const idps = out.UserPoolClient?.SupportedIdentityProviders;
  assert(JSON.stringify(idps) === '["COGNITO"]', `SupportedIdentityProviders: ${JSON.stringify(idps)}`);
  if (clientSecret && out.UserPoolClient.ClientSecret !== clientSecret) throw new Partly('ClientSecret differs from CreateUserPoolClient');
});

/** Seeds a confirmed user with a permanent password, as seed.py would. Returns the Cognito username. */
async function seedUser(email) {
  await cognito.send(new C.AdminCreateUserCommand({
    UserPoolId: poolId, Username: email, MessageAction: 'SUPPRESS',
    UserAttributes: [{ Name: 'email', Value: email }, { Name: 'email_verified', Value: 'true' }, { Name: 'given_name', Value: 'Ada' }, { Name: 'family_name', Value: 'Admin' }],
  }));
  await cognito.send(new C.AdminSetUserPasswordCommand({ UserPoolId: poolId, Username: email, Password: PASSWORD, Permanent: true }));
  const user = await cognito.send(new C.AdminGetUserCommand({ UserPoolId: poolId, Username: email }));
  return user.Username;
}
const admin = `admin-${RUN_ID}@${domain}`;
let adminUsername;
await check('AdminCreateUser+AdminSetUserPassword', 'seed: confirmed user, permanent password', async () => {
  adminUsername = await seedUser(admin);
  if (adminUsername === admin) return 'Username is the email address (AWS: a UUID, the sub)';
});

// ---------------------------------------------------------------- groups (admin.ts)
await check('CreateGroup', 'GroupName + Description', async () => {
  for (const g of ['admin', 'researcher', `role-${RUN_ID}`]) {
    await cognito.send(new C.CreateGroupCommand({ UserPoolId: poolId, GroupName: g, Description: `${g} role` }));
  }
});
await check('UpdateGroup', 'Description', async () => {
  await cognito.send(new C.UpdateGroupCommand({ UserPoolId: poolId, GroupName: `role-${RUN_ID}`, Description: 'changed' }));
});
await check('GetGroup', 'Description read back', async () => {
  const out = await cognito.send(new C.GetGroupCommand({ UserPoolId: poolId, GroupName: `role-${RUN_ID}` }));
  assert(out.Group?.Description === 'changed', JSON.stringify(out.Group));
});
await check('ListGroups', 'Limit 60, NextToken loop', async () => {
  const names = [];
  let token;
  do {
    const out = await cognito.send(new C.ListGroupsCommand({ UserPoolId: poolId, Limit: 60, NextToken: token }));
    names.push(...(out.Groups ?? []).map((g) => g.GroupName));
    token = out.NextToken;
  } while (token);
  assert(names.length === 3, JSON.stringify(names));
});
await check('AdminAddUserToGroup', 'admin and role', async () => {
  for (const g of ['admin', `role-${RUN_ID}`]) {
    await cognito.send(new C.AdminAddUserToGroupCommand({ UserPoolId: poolId, Username: adminUsername, GroupName: g }));
  }
});
await check('AdminListGroupsForUser', 'Limit 60, NextToken loop', async () => {
  const names = [];
  let token;
  do {
    const out = await cognito.send(new C.AdminListGroupsForUserCommand({ UserPoolId: poolId, Username: adminUsername, Limit: 60, NextToken: token }));
    names.push(...(out.Groups ?? []).map((g) => g.GroupName));
    token = out.NextToken;
  } while (token);
  assert(names.sort().join() === ['admin', `role-${RUN_ID}`].sort().join(), JSON.stringify(names));
});
await check('ListUsersInGroup', 'Limit 1 and Limit 2', async () => {
  const one = await cognito.send(new C.ListUsersInGroupCommand({ UserPoolId: poolId, GroupName: 'admin', Limit: 1 }));
  assert(one.Users?.length === 1 && one.Users[0].Username === adminUsername, JSON.stringify(one.Users));
  const two = await cognito.send(new C.ListUsersInGroupCommand({ UserPoolId: poolId, GroupName: 'admin', Limit: 2 }));
  assert(two.Users?.length === 1, JSON.stringify(two.Users));
});
await check('AdminRemoveUserFromGroup', 'then the group lists no users', async () => {
  await cognito.send(new C.AdminRemoveUserFromGroupCommand({ UserPoolId: poolId, Username: adminUsername, GroupName: `role-${RUN_ID}` }));
  const out = await cognito.send(new C.ListUsersInGroupCommand({ UserPoolId: poolId, GroupName: `role-${RUN_ID}`, Limit: 1 }));
  assert((out.Users ?? []).length === 0, JSON.stringify(out.Users));
});
await check('DeleteGroup', 'then GetGroup → ResourceNotFoundException', async () => {
  await cognito.send(new C.DeleteGroupCommand({ UserPoolId: poolId, GroupName: `role-${RUN_ID}` }));
  try {
    await cognito.send(new C.GetGroupCommand({ UserPoolId: poolId, GroupName: `role-${RUN_ID}` }));
  } catch (err) {
    assert(err.name === 'ResourceNotFoundException', err.name);
    return;
  }
  throw new Error('group still there');
});

// ---------------------------------------------------------------- sign-in (auth.ts login)
let tokens;
await check('AdminInitiateAuth', 'ADMIN_USER_PASSWORD_AUTH with SECRET_HASH', async () => {
  const out = await cognito.send(new C.AdminInitiateAuthCommand({
    UserPoolId: poolId, ClientId: clientId, AuthFlow: 'ADMIN_USER_PASSWORD_AUTH',
    AuthParameters: { USERNAME: admin, PASSWORD, SECRET_HASH: hash(admin) },
  }));
  tokens = out.AuthenticationResult;
  assert(tokens?.AccessToken && tokens.IdToken && tokens.RefreshToken, `no tokens: ${JSON.stringify(out)}`);
});
await check('AdminInitiateAuth', 'wrong SECRET_HASH is refused', async () => {
  try {
    await cognito.send(new C.AdminInitiateAuthCommand({
      UserPoolId: poolId, ClientId: clientId, AuthFlow: 'ADMIN_USER_PASSWORD_AUTH',
      AuthParameters: { USERNAME: admin, PASSWORD, SECRET_HASH: secretHash('wrong', admin, clientId) },
    }));
  } catch (err) {
    assert(err.name === 'NotAuthorizedException', err.name);
    return;
  }
  throw new Partly('accepted a wrong SECRET_HASH (not checked)');
});
await check('AdminInitiateAuth', 'wrong password → NotAuthorizedException', async () => {
  try {
    await cognito.send(new C.AdminInitiateAuthCommand({
      UserPoolId: poolId, ClientId: clientId, AuthFlow: 'ADMIN_USER_PASSWORD_AUTH',
      AuthParameters: { USERNAME: admin, PASSWORD: 'Wrong-password-1!', SECRET_HASH: hash(admin) },
    }));
  } catch (err) {
    assert(err.name === 'NotAuthorizedException', err.name);
    return;
  }
  throw new Error('wrong password accepted');
});

let access;
let id;
await check('access token', "claims: sub, username, client_id, token_use, 'cognito:groups'", async () => {
  ({ payload: access } = decodeJwt(tokens.AccessToken));
  ({ payload: id } = decodeJwt(tokens.IdToken));
  const missing = ['sub', 'username', 'client_id', 'token_use', 'iss', 'exp'].filter((k) => !(k in access));
  assert(!missing.length, `missing ${missing}: ${JSON.stringify(access)}`);
  assert(access.token_use === 'access' && access.client_id === clientId, JSON.stringify(access));
  const groups = access['cognito:groups'];
  assert(Array.isArray(groups) && groups.includes('admin'), `cognito:groups = ${JSON.stringify(groups)}`);
  return `iss ${access.iss}`;
});
await check('id token', 'claims: email, email_verified, given_name, family_name, aud', async () => {
  assert(id.token_use === 'id' && id.aud === clientId, JSON.stringify(id));
  const missing = ['email', 'email_verified', 'given_name', 'family_name'].filter((k) => !(k in id));
  if (missing.length) throw new Partly(`missing ${missing.join(', ')}`);
});

// ---------------------------------------------------------------- token verification (aws-jwt-verify)
const issuer = access?.iss;
const jwksCandidates = [`${endpoint}/${poolId}/.well-known/jwks.json`, issuer && `${issuer}/.well-known/jwks.json`].filter(Boolean);
let jwksUri;
let jwks;
await check('JWKS', 'served by the emulator at <endpoint>/<poolId>/.well-known/jwks.json', async () => {
  for (const url of jwksCandidates) {
    const res = await attempt(() => localFetch(url));
    if (res?.ok) {
      jwks = await res.json();
      jwksUri = url;
      assert(Array.isArray(jwks.keys) && jwks.keys.length, 'no keys');
      const { header } = decodeJwt(tokens.AccessToken);
      assert(jwks.keys.some((k) => k.kid === header.kid), `token kid ${header.kid} not in JWKS`);
      return url === jwksCandidates[0] ? undefined : `at ${url}`;
    }
  }
  throw new Error(`not found at ${jwksCandidates.join(' or ')}`);
});
/**
 * A JWKS fetcher that ignores the URI the verifier derived and reads the
 * configured COGNITO_JWKS_URI instead, over http or https (aws-jwt-verify's own
 * fetcher refuses http). What T-033 would build from the setting.
 */
const configuredFetcher = () => ({
  async fetch() {
    const res = await localFetch(jwksUri);
    if (!res.ok) throw new Error(`JWKS HTTP ${res.status}`);
    return res.arrayBuffer();
  },
});
const accessCheck = ({ payload }) => {
  if (payload.token_use !== 'access') throw new Error(`token_use ${payload.token_use}`);
  if (payload.client_id !== clientId) throw new Error('client_id');
};
const idCheck = ({ payload }) => {
  if (payload.token_use !== 'id') throw new Error(`token_use ${payload.token_use}`);
};

await check('aws-jwt-verify', "CognitoJwtVerifier as today, JWKS preloaded with cacheJwks()", async () => {
  assert(jwks, 'no JWKS');
  const v = CognitoJwtVerifier.create({ userPoolId: poolId, clientId, tokenUse: 'access' });
  v.cacheJwks(jwks); // never let it fetch from cognito-idp.<region>.amazonaws.com
  await v.verify(tokens.AccessToken);
});
await check('aws-jwt-verify', 'JwtVerifier with issuer + http jwksUri, default fetcher', async () => {
  assert(jwksUri, 'no JWKS');
  await JwtVerifier.create({ issuer, jwksUri, audience: null, customJwtCheck: accessCheck }).verify(tokens.AccessToken);
});
/** Verifiers that work, by name, for the failure-path check. */
const working = [];
await check('aws-jwt-verify', 'CognitoJwtVerifier + SimpleJwksCache fetching COGNITO_JWKS_URI (COGNITO_ISSUER unset)', async () => {
  assert(jwksUri, 'no JWKS');
  const cache = new SimpleJwksCache({ fetcher: configuredFetcher() });
  const access = CognitoJwtVerifier.create({ userPoolId: poolId, clientId, tokenUse: 'access' }, { jwksCache: cache });
  const idv = CognitoJwtVerifier.create({ userPoolId: poolId, clientId, tokenUse: 'id' }, { jwksCache: cache });
  await access.verify(tokens.AccessToken);
  await idv.verify(tokens.IdToken);
  working.push(['CognitoJwtVerifier', access, idv]);
});
await check('aws-jwt-verify', 'JwtVerifier with COGNITO_ISSUER + COGNITO_JWKS_URI, http-capable fetcher', async () => {
  assert(jwksUri, 'no JWKS');
  const cache = new SimpleJwksCache({ fetcher: configuredFetcher() });
  const access = JwtVerifier.create({ issuer, jwksUri, audience: null, customJwtCheck: accessCheck }, { jwksCache: cache });
  const idv = JwtVerifier.create({ issuer, jwksUri, audience: clientId, customJwtCheck: idCheck }, { jwksCache: cache });
  await access.verify(tokens.AccessToken);
  await idv.verify(tokens.IdToken);
  working.push(['JwtVerifier', access, idv]);
  return `COGNITO_ISSUER=${issuer.replace(poolId, '<poolId>')}, COGNITO_JWKS_URI=${jwksUri.replace(poolId, '<poolId>')}`;
});
await check('aws-jwt-verify', 'failure paths: tampered, re-signed with another key, wrong client, id-as-access, expired', async () => {
  assert(working.length, 'no working verifier to test');
  const { generateKeyPairSync, createSign } = await import('node:crypto');
  const [h, p, s] = tokens.AccessToken.split('.');
  const forged = JSON.parse(Buffer.from(p, 'base64url'));
  forged['cognito:groups'] = ['admin', 'superuser'];
  const forgedPayload = Buffer.from(JSON.stringify(forged)).toString('base64url');
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const resigned = `${h}.${forgedPayload}.${createSign('RSA-SHA256').update(`${h}.${forgedPayload}`).sign(privateKey).toString('base64url')}`;
  const otherClient = JwtVerifier.create({ issuer, jwksUri, audience: null, customJwtCheck: ({ payload }) => { if (payload.client_id !== 'other') throw new Error('client_id'); } },
    { jwksCache: new SimpleJwksCache({ fetcher: configuredFetcher() }) });
  for (const [name, access] of working) {
    await access.verify(tokens.AccessToken); // the genuine token passes first
    const refused = async (label, fn) => {
      try { await fn(); } catch { return; }
      throw new Error(`${name}: ${label} accepted`);
    };
    await refused('tampered', () => access.verify(`${h}.${forgedPayload}.${s}`));
    await refused('re-signed', () => access.verify(resigned));
    await refused('id token as access', () => access.verify(tokens.IdToken));
    await refused('expired (graceSeconds -1 day)', () => access.verify(tokens.AccessToken, { graceSeconds: -86400 }));
  }
  try { await otherClient.verify(tokens.AccessToken); } catch { return working.map((w) => w[0]).join(', '); }
  throw new Error('wrong client accepted');
});

// ---------------------------------------------------------------- refresh (auth.ts freshAccessToken / refresh)
await check('AdminInitiateAuth', 'REFRESH_TOKEN_AUTH with SECRET_HASH of the Cognito username', async () => {
  const out = await cognito.send(new C.AdminInitiateAuthCommand({
    UserPoolId: poolId, ClientId: clientId, AuthFlow: 'REFRESH_TOKEN_AUTH',
    AuthParameters: { REFRESH_TOKEN: tokens.RefreshToken, SECRET_HASH: hash(access.username) },
  }));
  assert(out.AuthenticationResult?.AccessToken, JSON.stringify(out));
  const fresh = decodeJwt(out.AuthenticationResult.AccessToken).payload;
  assert(fresh['cognito:groups']?.includes('admin'), 'refreshed token lacks cognito:groups');
});

// ---------------------------------------------------------------- users (admin.ts, researcher-review.ts)
await check('AdminGetUser', 'Username, UserAttributes, UserMFASettingList', async () => {
  const out = await cognito.send(new C.AdminGetUserCommand({ UserPoolId: poolId, Username: access.username }));
  const attrs = Object.fromEntries((out.UserAttributes ?? []).map((a) => [a.Name, a.Value]));
  assert(attrs.sub === access.sub && attrs.email === admin, JSON.stringify(attrs));
  return `UserMFASettingList ${JSON.stringify(out.UserMFASettingList ?? null)} before enrolment`;
});
await check('ListUsers', 'Filter email ^= "prefix", Limit', async () => {
  const out = await cognito.send(new C.ListUsersCommand({ UserPoolId: poolId, Filter: `email ^= "admin-${RUN_ID}"`, Limit: 20 }));
  assert(out.Users?.length === 1 && out.Users[0].Username === adminUsername, JSON.stringify(out.Users?.map((u) => u.Username)));
});
await check('ListUsers', 'Filter sub = "..."', async () => {
  const out = await cognito.send(new C.ListUsersCommand({ UserPoolId: poolId, Filter: `sub = "${access.sub}"`, Limit: 1 }));
  assert(out.Users?.length === 1, JSON.stringify(out.Users));
});

// ---------------------------------------------------------------- TOTP MFA (auth.ts mfaSetup / mfaVerify / login / mfa)
let secretCode;
await check('AssociateSoftwareToken', 'AccessToken → SecretCode (base32)', async () => {
  const out = await cognito.send(new C.AssociateSoftwareTokenCommand({ AccessToken: tokens.AccessToken }));
  secretCode = out.SecretCode;
  assert(/^[A-Z2-7]+=*$/i.test(secretCode ?? ''), `SecretCode ${secretCode}`);
});
await check('VerifySoftwareToken', 'wrong code is refused', async () => {
  try {
    await cognito.send(new C.VerifySoftwareTokenCommand({ AccessToken: tokens.AccessToken, UserCode: '000000', FriendlyDeviceName: 'Authenticator app' }));
  } catch (err) {
    return err.name;
  }
  throw new Partly('accepted 000000 (codes not checked)');
});
await check('VerifySoftwareToken', 'RFC 6238 code from SecretCode → Status SUCCESS', async () => {
  const out = await cognito.send(new C.VerifySoftwareTokenCommand({ AccessToken: tokens.AccessToken, UserCode: totp(secretCode), FriendlyDeviceName: 'Authenticator app' }));
  assert(out.Status === 'SUCCESS', `Status ${out.Status}`);
});
await check('AdminSetUserMFAPreference', 'SoftwareTokenMfaSettings Enabled + Preferred', async () => {
  await cognito.send(new C.AdminSetUserMFAPreferenceCommand({ UserPoolId: poolId, Username: access.username, SoftwareTokenMfaSettings: { Enabled: true, PreferredMfa: true } }));
  const out = await cognito.send(new C.AdminGetUserCommand({ UserPoolId: poolId, Username: access.username }));
  assert(out.UserMFASettingList?.includes('SOFTWARE_TOKEN_MFA'), `UserMFASettingList ${JSON.stringify(out.UserMFASettingList)}`);
});
let challenge;
await check('AdminInitiateAuth', 'with MFA on → SOFTWARE_TOKEN_MFA challenge, Session, USER_ID_FOR_SRP', async () => {
  const out = await cognito.send(new C.AdminInitiateAuthCommand({
    UserPoolId: poolId, ClientId: clientId, AuthFlow: 'ADMIN_USER_PASSWORD_AUTH',
    AuthParameters: { USERNAME: admin, PASSWORD, SECRET_HASH: hash(admin) },
  }));
  assert(out.ChallengeName === 'SOFTWARE_TOKEN_MFA' && out.Session, `ChallengeName ${out.ChallengeName}, AuthenticationResult ${!!out.AuthenticationResult}`);
  challenge = { session: out.Session, username: out.ChallengeParameters?.USER_ID_FOR_SRP ?? admin };
  if (!out.ChallengeParameters?.USER_ID_FOR_SRP) throw new Partly('no ChallengeParameters.USER_ID_FOR_SRP (the code falls back to the email)');
});
const respond = (code, session = challenge.session) => cognito.send(new C.AdminRespondToAuthChallengeCommand({
  UserPoolId: poolId, ClientId: clientId, ChallengeName: 'SOFTWARE_TOKEN_MFA', Session: session,
  ChallengeResponses: { USERNAME: challenge.username, SOFTWARE_TOKEN_MFA_CODE: code, SECRET_HASH: hash(challenge.username) },
}));
await check('AdminRespondToAuthChallenge', 'wrong code → CodeMismatchException', async () => {
  assert(challenge, 'no challenge');
  try {
    await respond('000000');
  } catch (err) {
    assert(err.name === 'CodeMismatchException', `${err.name}: ${err.message}`);
    return;
  }
  throw new Partly('accepted 000000 (codes not checked)');
});
let mfaTokens;
await check('AdminRespondToAuthChallenge', 'SOFTWARE_TOKEN_MFA with the right code → tokens', async () => {
  assert(challenge, 'no challenge');
  let out;
  try {
    out = await respond(totp(secretCode));
  } catch (err) {
    // AWS lets a session survive a wrong code; an emulator may not. Retry with a fresh challenge.
    const again = await cognito.send(new C.AdminInitiateAuthCommand({
      UserPoolId: poolId, ClientId: clientId, AuthFlow: 'ADMIN_USER_PASSWORD_AUTH',
      AuthParameters: { USERNAME: admin, PASSWORD, SECRET_HASH: hash(admin) },
    }));
    out = await respond(totp(secretCode), again.Session);
    mfaTokens = out.AuthenticationResult;
    assert(mfaTokens?.AccessToken, 'no tokens');
    throw new Partly(`works with a fresh session; after a wrong code the session was dropped (${err.name})`);
  }
  mfaTokens = out.AuthenticationResult;
  assert(mfaTokens?.AccessToken, JSON.stringify(out));
});

// ---------------------------------------------------------------- sign-up (auth.ts signup / confirm / resend)
/** The latest 6-digit code the emulator logged for `email` (cognito-local prints them). */
function loggedCode(email) {
  const logs = containerLogs();
  const at = logs.lastIndexOf(email);
  if (at < 0) return undefined;
  return logs.slice(at).match(/\b(\d{6})\b/)?.[1];
}
const newUser = `user-${RUN_ID}@${domain}`;
await check('SignUp', 'SecretHash, email/given_name/family_name → CodeDeliveryDetails', async () => {
  const out = await cognito.send(new C.SignUpCommand({
    ClientId: clientId, SecretHash: hash(newUser), Username: newUser, Password: PASSWORD,
    UserAttributes: [{ Name: 'email', Value: newUser }, { Name: 'given_name', Value: 'Una' }, { Name: 'family_name', Value: 'User' }],
  }));
  assert(out.UserSub, 'no UserSub');
  if (!out.CodeDeliveryDetails?.Destination) throw new Partly('no CodeDeliveryDetails.Destination (the UI shows it)');
});
await check('ResendConfirmationCode', 'SecretHash', async () => {
  await cognito.send(new C.ResendConfirmationCodeCommand({ ClientId: clientId, SecretHash: hash(newUser), Username: newUser }));
});
await check('ConfirmSignUp', 'wrong code → CodeMismatchException', async () => {
  try {
    await cognito.send(new C.ConfirmSignUpCommand({ ClientId: clientId, SecretHash: hash(newUser), Username: newUser, ConfirmationCode: '000000' }));
  } catch (err) {
    assert(err.name === 'CodeMismatchException', `${err.name}: ${err.message}`);
    return;
  }
  throw new Partly('accepted 000000 (codes not checked; any code confirms)');
});
await check('ConfirmSignUp', 'the delivered code (read from the emulator)', async () => {
  const code = loggedCode(newUser);
  try {
    await cognito.send(new C.ConfirmSignUpCommand({ ClientId: clientId, SecretHash: hash(newUser), Username: newUser, ConfirmationCode: code ?? '123456' }));
  } catch (err) {
    // Already confirmed by the "wrong code" check above is fine.
    if (err.name !== 'NotAuthorizedException') throw err;
  }
  const out = await cognito.send(new C.AdminGetUserCommand({ UserPoolId: poolId, Username: newUser }));
  assert(out.UserStatus === 'CONFIRMED', `UserStatus ${out.UserStatus}`);
  return code ? 'code found in the container log' : 'no code delivered anywhere (none is checked)';
});

// ---------------------------------------------------------------- password reset (auth.ts forgot / reset)
await check('ForgotPassword', 'unknown user → UserNotFoundException', async () => {
  const ghost = `ghost-${RUN_ID}@${domain}`;
  try {
    await cognito.send(new C.ForgotPasswordCommand({ ClientId: clientId, SecretHash: hash(ghost), Username: ghost }));
  } catch (err) {
    assert(err.name === 'UserNotFoundException', err.name);
    return;
  }
  throw new Partly('no error for an unknown user (the code answers the same either way)');
});
let resetCode;
await check('ForgotPassword', 'SecretHash → CodeDeliveryDetails', async () => {
  const out = await cognito.send(new C.ForgotPasswordCommand({ ClientId: clientId, SecretHash: hash(newUser), Username: newUser }));
  resetCode = loggedCode(newUser);
  if (!out.CodeDeliveryDetails) throw new Partly('no CodeDeliveryDetails');
});
await check('ConfirmForgotPassword', 'code + new password, then sign in with it', async () => {
  const code = resetCode ?? '123456';
  try {
    await cognito.send(new C.ConfirmForgotPasswordCommand({ ClientId: clientId, SecretHash: hash(newUser), Username: newUser, ConfirmationCode: code, Password: NEW_PASSWORD }));
  } catch (err) {
    throw new Error(`${err.name}: ${err.message} (code ${resetCode ? 'from the log' : 'unknown'})`);
  }
  const out = await cognito.send(new C.AdminInitiateAuthCommand({
    UserPoolId: poolId, ClientId: clientId, AuthFlow: 'ADMIN_USER_PASSWORD_AUTH',
    AuthParameters: { USERNAME: newUser, PASSWORD: NEW_PASSWORD, SECRET_HASH: hash(newUser) },
  }));
  assert(out.AuthenticationResult?.AccessToken, 'sign-in with the new password failed');
  if (!resetCode) return 'any code is accepted';
});

// ---------------------------------------------------------------- sign-out, revocation, erasure
const refreshWith = (rt, username) => cognito.send(new C.AdminInitiateAuthCommand({
  UserPoolId: poolId, ClientId: clientId, AuthFlow: 'REFRESH_TOKEN_AUTH',
  AuthParameters: { REFRESH_TOKEN: rt, SECRET_HASH: hash(username) },
}));
const refusedRefresh = async (rt, username) => {
  try {
    await refreshWith(rt, username);
  } catch (err) {
    assert(err.name === 'NotAuthorizedException', `${err.name}: ${err.message}`);
    return true;
  }
  return false;
};
await check('RevokeToken', 'Token = refresh token, ClientId, ClientSecret; then refresh is refused', async () => {
  const rt = mfaTokens?.RefreshToken ?? tokens.RefreshToken;
  await cognito.send(new C.RevokeTokenCommand({ Token: rt, ClientId: clientId, ClientSecret: clientSecret }));
  if (!(await refusedRefresh(rt, access.username))) throw new Partly('revoked refresh token still works');
});
await check('AdminUserGlobalSignOut', 'then the earlier refresh token is refused', async () => {
  await cognito.send(new C.AdminUserGlobalSignOutCommand({ UserPoolId: poolId, Username: access.username }));
  if (!(await refusedRefresh(tokens.RefreshToken, access.username))) throw new Partly('refresh token still works after global sign-out');
});
await check('AdminUserGlobalSignOut', 'diagnostic: Username = the email address, not the Cognito username', async () => {
  const out = await cognito.send(new C.AdminInitiateAuthCommand({
    UserPoolId: poolId, ClientId: clientId, AuthFlow: 'ADMIN_USER_PASSWORD_AUTH',
    AuthParameters: { USERNAME: newUser, PASSWORD: NEW_PASSWORD, SECRET_HASH: hash(newUser) },
  }));
  const rt = out.AuthenticationResult.RefreshToken;
  const name = decodeJwt(out.AuthenticationResult.AccessToken).payload.username;
  await cognito.send(new C.AdminUserGlobalSignOutCommand({ UserPoolId: poolId, Username: newUser }));
  if (!(await refusedRefresh(rt, name))) throw new Partly('refresh token still works');
});
await check('AdminDeleteUser', 'then AdminGetUser → UserNotFoundException', async () => {
  await cognito.send(new C.AdminDeleteUserCommand({ UserPoolId: poolId, Username: newUser }));
  try {
    await cognito.send(new C.AdminGetUserCommand({ UserPoolId: poolId, Username: newUser }));
  } catch (err) {
    assert(err.name === 'UserNotFoundException', err.name);
    return;
  }
  throw new Error('user still there');
});

process.stderr.write(`  (${CANDIDATE}: pool ${poolId}, issuer ${issuer})\n`);
summary();
