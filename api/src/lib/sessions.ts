// Server-side session and OAuth transaction records in the auth table. The
// browser holds only a random session ID (in an HttpOnly cookie); the table
// holds its SHA-256 and a KMS-encrypted Cognito refresh token.
import { createHash, randomBytes } from 'node:crypto';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DeleteCommand, DynamoDBDocumentClient, GetCommand, PutCommand } from '@aws-sdk/lib-dynamodb';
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
