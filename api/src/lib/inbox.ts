// Contact messages and the admin Inbox: storage, rate limits, emails
// (docs/design/contact-inbox.md §4, §5). Used by handlers/inbox.ts.
//
// InboxTable layout (pk / sk):
//   MSG#<ref>      META                 the message: status, topic, subject, message, email, name?, details?,
//                                       senderSub? (signed in), senderKind, priority?, createdAt, updatedAt,
//                                       openedAt?, closedAt?, notes?, issueUrl?, ttl? (closed/spam retention)
//   MSG#<ref>      REPLY#<iso>#<id>     an admin's reply: body, subject, authorSub, at, state (sending|sent|failed)
//   RATE#<hmac>    H#<yyyy-mm-ddThh>    submissions from one source IP in that hour (n, ttl 48 h)
//   USER#<sub>     H#<hour> | D#<day>   submissions from one account in that hour or day (n, ttl 48 h)
//   SALT           <yyyy-mm-dd>         that day's random HMAC salt for source IPs (ttl 48 h)
//   NOTIFY         META                 lastSentAt (ms), pending (messages since the last notification)
// GSI by-status (status, createdAt): the Inbox list, newest first. GSI by-sender (senderSub, createdAt):
// account erasure. Both sparse: only META items carry those attributes.
//
// Privacy: the IP address itself is never stored or logged, only an HMAC of it
// with a salt that changes daily and expires. Logs carry ids and error names
// only, never message text, emails, names, IPs or their hashes.
import { createHmac, randomBytes } from 'node:crypto';
import { SendEmailCommand } from '@aws-sdk/client-sesv2';
import { GetCommand, PutCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import type { APIGatewayProxyEventV2 } from 'aws-lambda';
import type { DocClient } from './authz.ts';
import { REF_ALPHABET, type Topic, TOPICS } from '../../../shared/contact.ts';

/** Anything with the SDK's `send`; stubbed in tests. */
export interface Sender {
  send(command: unknown): Promise<unknown>;
}

export interface InboxMail {
  client: Sender;
  /** From-address (EMAIL_FROM). */
  from: string;
  configurationSet: string;
  /** `https://<domain>` (SITE_ORIGIN). */
  siteOrigin: string;
  /** Operations address for new-message notifications; empty: none are sent. */
  notifyAddress: string;
  /** Reply-To on acknowledgements and replies; empty: replies are refused. */
  replyTo: string;
}

// ------------------------------------------------------------ times and limits

const DAY_S = 86_400;

/** Rate limits (§4). */
export const RATE_LIMITS = {
  userPerHour: 5,
  userPerDay: 20,
  ipPerHour: 5,
} as const;

/** Rate counters and salts are kept this long (§4: the IP code is deleted within 48 hours). */
export const RATE_TTL_SECONDS = 2 * DAY_S;
/** Closed messages are deleted this long after closing, spam sooner (§5). */
export const CLOSED_TTL_SECONDS = 365 * DAY_S;
export const SPAM_TTL_SECONDS = 30 * DAY_S;
/** At most one operations notification per this interval (§4). */
export const NOTIFY_INTERVAL_MS = 10 * 60_000;

export const META = 'META';
export const msgPk = (ref: string) => `MSG#${ref}`;

const hourOf = (ms: number) => new Date(ms).toISOString().slice(0, 13);
const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const epochS = (ms: number) => Math.floor(ms / 1000);

export const isNamed = (err: unknown, name: string) => err instanceof Error && err.name === name;
export const errName = (err: unknown) => (err instanceof Error && err.name ? err.name : 'Error');

/** A new reference, e.g. `C-7K2QXA` (shared/contact.ts REF_PATTERN). */
export function newRef(random: (n: number) => Uint8Array = randomBytes): string {
  const bytes = random(6);
  let out = 'C-';
  for (let i = 0; i < 6; i++) out += REF_ALPHABET[bytes[i] % 32];
  return out;
}

// ------------------------------------------------------------ source IP

/**
 * The client's IP address. The API is reached through CloudFront, which
 * appends the viewer's address to X-Forwarded-For (API Gateway may append
 * CloudFront's own, which is the request's sourceIp). Entries a client sends
 * itself come first, so the right-most entry that is not the immediate peer is
 * the one CloudFront added. Without the header, the immediate peer.
 */
export function clientIp(event: APIGatewayProxyEventV2): string {
  const peer = event.requestContext?.http?.sourceIp ?? '';
  const forwarded = (event.headers?.['x-forwarded-for'] ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  for (let i = forwarded.length - 1; i >= 0; i--) if (forwarded[i] !== peer) return forwarded[i];
  return peer || 'unknown';
}

const salts = new Map<string, string>();

/** Today's salt: created at random by the first request of the day, read by the rest. */
export async function dailySalt(db: DocClient, table: string, nowMs: number, random: (n: number) => Uint8Array = randomBytes): Promise<string> {
  const day = dayOf(nowMs);
  const cached = salts.get(`${table}/${day}`);
  if (cached) return cached;
  const key = { pk: 'SALT', sk: day };
  const read = async () => {
    const { Item } = (await db.send(new GetCommand({ TableName: table, Key: key, ConsistentRead: true }))) as { Item?: Record<string, unknown> };
    return typeof Item?.salt === 'string' ? Item.salt : undefined;
  };
  let salt = await read();
  if (!salt) {
    const fresh = Buffer.from(random(32)).toString('base64url');
    try {
      await db.send(
        new PutCommand({
          TableName: table,
          Item: { ...key, salt: fresh, ttl: epochS(nowMs) + RATE_TTL_SECONDS },
          ConditionExpression: 'attribute_not_exists(pk)',
        }),
      );
      salt = fresh;
    } catch (err) {
      // Another request created it first: use that one.
      if (!isNamed(err, 'ConditionalCheckFailedException')) throw err;
      salt = await read();
      if (!salt) throw new Error('inbox: salt missing after a conflicting write');
    }
  }
  salts.clear(); // only today's is ever needed
  salts.set(`${table}/${day}`, salt);
  return salt;
}

/** For tests: forget cached salts. */
export function resetSaltCache(): void {
  salts.clear();
}

/** The one-way code of an IP address under a salt (never logged). */
export function ipCode(ip: string, salt: string): string {
  return createHmac('sha256', salt).update(ip).digest('base64url').slice(0, 32);
}

// ------------------------------------------------------------ rate counters

export interface RateBucket {
  pk: string;
  sk: string;
  max: number;
}

export function userBuckets(sub: string, nowMs: number): RateBucket[] {
  return [
    { pk: `USER#${sub}`, sk: `H#${hourOf(nowMs)}`, max: RATE_LIMITS.userPerHour },
    { pk: `USER#${sub}`, sk: `D#${dayOf(nowMs)}`, max: RATE_LIMITS.userPerDay },
  ];
}

export function ipBuckets(code: string, nowMs: number): RateBucket[] {
  return [{ pk: `RATE#${code}`, sk: `H#${hourOf(nowMs)}`, max: RATE_LIMITS.ipPerHour }];
}

/**
 * The counter increment for a transaction: fails its condition once the
 * bucket is full, so the whole submission is refused and nothing counts.
 */
export function bucketUpdate(table: string, bucket: RateBucket, nowMs: number) {
  return {
    Update: {
      TableName: table,
      Key: { pk: bucket.pk, sk: bucket.sk },
      UpdateExpression: 'ADD #n :one SET #ttl = :ttl',
      ConditionExpression: 'attribute_not_exists(#n) OR #n < :max',
      ExpressionAttributeNames: { '#n': 'n', '#ttl': 'ttl' },
      ExpressionAttributeValues: { ':one': 1, ':max': bucket.max, ':ttl': epochS(nowMs) + RATE_TTL_SECONDS },
    },
  };
}

// ------------------------------------------------------------ emails

export interface Email {
  to: string;
  subject: string;
  text: string;
  replyTo?: string;
}

/** Sends one plain-text email through SES with the shared configuration set. */
export async function sendEmail(mail: InboxMail, email: Email): Promise<void> {
  await mail.client.send(
    new SendEmailCommand({
      FromEmailAddress: mail.from,
      Destination: { ToAddresses: [email.to] },
      ReplyToAddresses: email.replyTo ? [email.replyTo] : undefined,
      ConfigurationSetName: mail.configurationSet,
      Content: {
        Simple: {
          Subject: { Data: email.subject, Charset: 'UTF-8' },
          Body: { Text: { Data: email.text, Charset: 'UTF-8' } },
        },
      },
    }),
  );
}

/**
 * The acknowledgement to the sender (§3): link-free, and no copy of the message
 * or anything else the sender typed (the address may not be theirs), only the
 * reference.
 */
export function acknowledgementEmail(to: string, ref: string, replyTo: string): Email {
  const text = [
    'Hello,',
    '',
    'Thank you for contacting ObservatoryGrid. We received your message and will',
    'answer at this address if it needs a reply.',
    '',
    `Your reference: ${ref}`,
    '',
    'You receive this email because this address was entered on the ObservatoryGrid',
    'contact form. If that was not you, you can ignore this email.',
  ].join('\n');
  return { to, subject: `We received your message (${ref})`, text: `${text}\n`, replyTo: replyTo || undefined };
}

/** The Inbox tab of the admin page. */
export function inboxLink(siteOrigin: string): string {
  return `${siteOrigin.replace(/\/+$/, '')}/admin?tab=inbox`;
}

/** The operations notification (§4): topic and link only, plus how many arrived since the last one. */
export function notificationEmail(to: string, topic: Topic, earlier: number, siteOrigin: string): Email {
  const lines = ['A new message arrived in the ObservatoryGrid Inbox.', '', `Topic: ${TOPICS[topic]}`];
  if (earlier > 0) {
    lines.push('', `${earlier} earlier message${earlier === 1 ? '' : 's'} arrived since the last notification.`);
  }
  lines.push('', inboxLink(siteOrigin));
  return { to, subject: `New message in the Inbox (${topic})`, text: `${lines.join('\n')}\n` };
}

/** A reply's subject: the message's subject and reference. */
export function replySubject(subject: string, ref: string): string {
  return `Re: ${subject} [${ref}]`;
}

// ------------------------------------------------------------ notification (debounced)

/**
 * Emails the operations address about a new message, at most once per
 * NOTIFY_INTERVAL_MS: the first message after a quiet interval sends, and
 * counts the messages that arrived meanwhile; the others only add to that
 * count. Returns whether an email was sent.
 */
export async function notifyNewMessage(db: DocClient, table: string, mail: InboxMail, topic: Topic, nowMs: number): Promise<boolean> {
  if (!mail.notifyAddress) return false;
  const key = { pk: 'NOTIFY', sk: META };
  let earlier: number;
  try {
    const out = (await db.send(
      new UpdateCommand({
        TableName: table,
        Key: key,
        UpdateExpression: 'SET lastSentAt = :now, pending = :zero',
        ConditionExpression: 'attribute_not_exists(lastSentAt) OR lastSentAt <= :cutoff',
        ExpressionAttributeValues: { ':now': nowMs, ':zero': 0, ':cutoff': nowMs - NOTIFY_INTERVAL_MS },
        ReturnValues: 'ALL_OLD',
      }),
    )) as { Attributes?: Record<string, unknown> };
    earlier = Number(out.Attributes?.pending ?? 0) || 0;
  } catch (err) {
    if (!isNamed(err, 'ConditionalCheckFailedException')) throw err;
    await db.send(
      new UpdateCommand({ TableName: table, Key: key, UpdateExpression: 'ADD pending :one', ExpressionAttributeValues: { ':one': 1 } }),
    );
    return false;
  }
  await sendEmail(mail, notificationEmail(mail.notifyAddress, topic, earlier, mail.siteOrigin));
  return true;
}
