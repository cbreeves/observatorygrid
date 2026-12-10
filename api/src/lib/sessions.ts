// Server-side session and OAuth transaction records in the auth table. The
// browser holds only a random session ID (in an HttpOnly cookie); the table
// holds its SHA-256 and a KMS-encrypted Cognito refresh token.
import { createHash, randomBytes } from 'node:crypto';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DeleteCommand, DynamoDBDocumentClient, GetCommand, PutCommand, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { config } from './config.ts';
import { openSecret, sealSecret } from './kms.ts';

export const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));

export const SESSION_COOKIE = '__Host-og_session';
export const OAUTH_COOKIE = '__Host-og_oauth';

export const randomToken = () => randomBytes(32).toString('base64url');
const hash = (value: string) => createHash('sha256').update(value).digest('base64url');
const now = () => Math.floor(Date.now() / 1000);

export interface Session {
  sub: string;
  username: string;
  refreshToken: string;
  expiresAt: number;
}

export async function createSession(sub: string, username: string, refreshToken: string) {
  const id = randomToken();
  const pk = `SESSION#${hash(id)}`;
  const expiresAt = now() + config.sessionDays * 86400;
  await ddb.send(
    new PutCommand({
      TableName: config.authTable,
      Item: {
        pk,
        sub,
        username,
        refreshToken: await sealSecret(refreshToken, pk),
        createdAt: now(),
        expiresAt,
        ttl: expiresAt,
      },
      ConditionExpression: 'attribute_not_exists(pk)',
    }),
  );
  return { id, maxAge: expiresAt - now() };
}

export async function loadSession(id: string): Promise<Session | undefined> {
  const pk = `SESSION#${hash(id)}`;
  const { Item } = await ddb.send(new GetCommand({ TableName: config.authTable, Key: { pk }, ConsistentRead: true }));
  // TTL deletion is lazy; expiry is enforced here.
  if (!Item || Item.expiresAt <= now()) return undefined;
  return {
    sub: Item.sub,
    username: Item.username,
    refreshToken: await openSecret(Item.refreshToken, pk),
    expiresAt: Item.expiresAt,
  };
}

export async function deleteSession(id: string) {
  await ddb.send(new DeleteCommand({ TableName: config.authTable, Key: { pk: `SESSION#${hash(id)}` } }));
}

/** Stores the PKCE verifier for one authorization request; valid for ten minutes. */
export async function saveOAuthState(state: string, codeVerifier: string, provider: string) {
  const expiresAt = now() + 600;
  await ddb.send(
    new PutCommand({
      TableName: config.authTable,
      Item: { pk: `OAUTH#${hash(state)}`, codeVerifier, provider, expiresAt, ttl: expiresAt },
    }),
  );
}

/** Returns and deletes the transaction in one step, so a state value works only once. */
export async function takeOAuthState(state: string): Promise<{ codeVerifier: string } | undefined> {
  const { Attributes } = await ddb.send(
    new DeleteCommand({
      TableName: config.authTable,
      Key: { pk: `OAUTH#${hash(state)}` },
      ReturnValues: 'ALL_OLD',
    }),
  );
  if (!Attributes || Attributes.expiresAt <= now()) return undefined;
  return { codeVerifier: Attributes.codeVerifier };
}

// ---------------------------------------------------------------- MFA sign-in

const MFA_MAX_ATTEMPTS = 5;

export interface MfaChallenge {
  /** Cognito's opaque challenge session; never sent to the browser. */
  cognitoSession: string;
  /** Cognito username (USER_ID_FOR_SRP), used for SECRET_HASH on the response. */
  username: string;
  attempts: number;
}

/** Parks a pending MFA sign-in server-side. The browser gets only the random ID. */
export async function saveMfaChallenge(cognitoSession: string, username: string, ttlSeconds: number): Promise<string> {
  const id = randomToken();
  const expiresAt = now() + ttlSeconds;
  await ddb.send(
    new PutCommand({
      TableName: config.authTable,
      Item: { pk: `MFA#${hash(id)}`, cognitoSession, username, attempts: 0, expiresAt, ttl: expiresAt },
    }),
  );
  return id;
}

/**
 * Counts one attempt and returns the challenge, or undefined once it has
 * expired or used up its attempts. Counting before checking the code means a
 * burst of parallel guesses cannot exceed the limit.
 */
export async function useMfaChallenge(id: string): Promise<MfaChallenge | undefined> {
  try {
    const { Attributes } = await ddb.send(
      new UpdateCommand({
        TableName: config.authTable,
        Key: { pk: `MFA#${hash(id)}` },
        UpdateExpression: 'ADD attempts :one',
        ConditionExpression: 'attribute_exists(pk) AND attempts < :max AND expiresAt > :now',
        ExpressionAttributeValues: { ':one': 1, ':max': MFA_MAX_ATTEMPTS, ':now': now() },
        ReturnValues: 'ALL_NEW',
      }),
    );
    return Attributes as MfaChallenge;
  } catch (err) {
    if (err instanceof Error && err.name === 'ConditionalCheckFailedException') return undefined;
    throw err;
  }
}

export async function deleteMfaChallenge(id: string) {
  await ddb.send(new DeleteCommand({ TableName: config.authTable, Key: { pk: `MFA#${hash(id)}` } }));
}

/** Name of the auth table's index of session records by Cognito subject (api.yaml). */
const SESSIONS_BY_SUB = 'by-sub';

/**
 * Deletes every session record belonging to a user, on all devices. Used by the
 * admin API's "sign out everywhere"; account erasure has its own eraser
 * (lib/erasure.ts) that works on injected clients.
 */
export async function deleteAllSessions(sub: string): Promise<void> {
  let start: Record<string, unknown> | undefined;
  do {
    const page = await ddb.send(
      new QueryCommand({
        TableName: config.authTable,
        IndexName: SESSIONS_BY_SUB,
        KeyConditionExpression: '#sub = :sub',
        ExpressionAttributeNames: { '#sub': 'sub' },
        ExpressionAttributeValues: { ':sub': sub },
        ExclusiveStartKey: start,
      }),
    );
    for (const item of page.Items ?? []) {
      await ddb.send(new DeleteCommand({ TableName: config.authTable, Key: { pk: item.pk } }));
    }
    start = page.LastEvaluatedKey;
  } while (start);
}
