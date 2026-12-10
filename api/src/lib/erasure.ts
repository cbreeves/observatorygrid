// Account erasure (docs/design/authorization.md §5.1, §11 decision 6).
// eraseUser runs an ordered list of erasers, one per data store. Each is
// idempotent, so after a failure part-way the whole routine can run again from
// the start and finish the job.
import { randomUUID } from 'node:crypto';
import { DeleteContactCommand } from '@aws-sdk/client-sesv2';
import { AdminDeleteUserCommand, AdminUserGlobalSignOutCommand } from '@aws-sdk/client-cognito-identity-provider';
import { DeleteCommand, ExecuteStatementCommand, QueryCommand, type QueryCommandInput, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import type { DocClient } from './authz.ts';
import { commentPrefix, deleteResponse, obsPk, QUOTA_SK, RESP_PREFIX, targetOf, type PurgeDeps } from './response-files.ts';

/** Anything with the SDK's `send`; stubbed in tests. */
export interface Sender {
  send(command: unknown): Promise<unknown>;
}

export interface ErasureDeps {
  cognito: Sender;
  ses: Sender;
  /** The observations bucket's objects (responses' files): deleted and multipart uploads aborted, nothing read. */
  s3: Sender;
  db: DocClient;
  userPoolId: string;
  contactList: string;
  /** The observations bucket. */
  bucket: string;
  tables: {
    /** AuthTable: sessions, and the pending pseudonym of an erasure in progress. */
    auth: string;
    profile: string;
    authz: string;
    /** ApplicationsTable (researcher applications). */
    applications: string;
    /** EquipmentTable (observers' equipment, trains, sites and observer profile). */
    equipment: string;
    /** RequestsTable (science requests and the commitments to them). */
    requests: string;
    /** InboxTable (contact messages, docs/design/contact-inbox.md §5). */
    inbox: string;
    /** ResponsesTable (responses to science requests, their files and the observer's quota). */
    responses: string;
  };
  /** Defaults to `deleted-user-<random UUID>`. */
  newPseudonym?: () => string;
  /** Milliseconds; defaults to Date.now. */
  clock?: () => number;
}

/** Who is being erased. */
export interface ErasureSubject {
  sub: string;
  /** Cognito username (for social sign-in it differs from the sub). */
  username: string;
  /** From the profile; undefined if there is none (nothing to unsubscribe). */
  email: string | undefined;
}

export interface Eraser {
  /** Store name, for logs and the order test. */
  name: string;
  erase(user: ErasureSubject, deps: ErasureDeps): Promise<void>;
}

const PSEUDONYM_PREFIX = 'deleted-user-';
/** The pending pseudonym outlives a failed erasure for at most this long (the privacy policy's 30 days). */
const PENDING_PSEUDONYM_SECONDS = 30 * 86400;
const SESSIONS_BY_SUB = 'by-sub';
const AUDIT_BY_ACTOR = 'audit-by-actor';
const AUDIT_BY_TARGET = 'audit-by-target';
const APPLICATIONS_BY_ID = 'by-id';
const REQUESTS_BY_OWNER = 'by-owner';
const REQUESTS_BY_OBSERVER = 'by-observer';
const INBOX_BY_SENDER = 'by-sender';
const RESPONSES_BY_OBSERVER = 'by-observer';
/** What a submitted response names as its observer once they are erased (§8: their name is replaced). */
export const ERASED_OBSERVER_NAME = 'A former observer';

const isNamed = (err: unknown, name: string) => err instanceof Error && err.name === name;

async function queryAll(db: DocClient, input: Omit<QueryCommandInput, 'ExclusiveStartKey'>): Promise<Record<string, unknown>[]> {
  const items: Record<string, unknown>[] = [];
  let start: Record<string, unknown> | undefined;
  do {
    const page = await db.send(new QueryCommand({ ...input, ExclusiveStartKey: start }));
    items.push(...(page.Items ?? []));
    start = page.LastEvaluatedKey;
  } while (start);
  return items;
}

// ------------------------------------------------------------ erasers

/** Direct grants and tokensValidAfter. Removed first, so a part-way failure never leaves privileges behind. */
const authzUser: Eraser = {
  name: 'authz-user',
  async erase({ sub }, { db, tables }) {
    const items = await queryAll(db, {
      TableName: tables.authz,
      KeyConditionExpression: 'pk = :pk',
      ExpressionAttributeValues: { ':pk': `USER#${sub}` },
      ProjectionExpression: 'pk, sk',
      ConsistentRead: true,
    });
    for (const item of items) {
      await db.send(new DeleteCommand({ TableName: tables.authz, Key: { pk: item.pk, sk: item.sk } }));
    }
  },
};

/** Replaces every occurrence of `sub` in strings and object keys, at any depth. */
export function replaceSub(value: unknown, sub: string, pseudonym: string): unknown {
  if (typeof value === 'string') return value.split(sub).join(pseudonym);
  if (Array.isArray(value)) return value.map((v) => replaceSub(v, sub, pseudonym));
  if (value instanceof Set) return new Set([...value].map((v) => replaceSub(v, sub, pseudonym)));
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k.split(sub).join(pseudonym), replaceSub(v, sub, pseudonym)]));
  }
  return value;
}

function containsSub(value: unknown, sub: string): boolean {
  if (typeof value === 'string') return value.includes(sub);
  if (Array.isArray(value) || value instanceof Set) return [...value].some((v) => containsSub(v, sub));
  if (value !== null && typeof value === 'object') {
    return Object.entries(value).some(([k, v]) => k.includes(sub) || containsSub(v, sub));
  }
  return false;
}

/**
 * The erasure's pseudonym, created on the first attempt and reused by a retry,
 * so all of a user's audit entries, the authz metadata they wrote and their
 * review decisions share one. It is kept in the auth table
 * (which the auth function may write; it may not write grants) only until the
 * audit eraser finishes, and expires on its own if erasure is never retried.
 */
async function pendingPseudonym(sub: string, deps: ErasureDeps): Promise<string> {
  const now = Math.floor((deps.clock ?? Date.now)() / 1000);
  const fresh = (deps.newPseudonym ?? (() => `${PSEUDONYM_PREFIX}${randomUUID()}`))();
  const out = (await deps.db.send(
    new UpdateCommand({
      TableName: deps.tables.auth,
      Key: { pk: `ERASURE#${sub}` },
      UpdateExpression: 'SET pseudonym = if_not_exists(pseudonym, :p), #ttl = if_not_exists(#ttl, :ttl)',
      ExpressionAttributeNames: { '#ttl': 'ttl' },
      ExpressionAttributeValues: { ':p': fresh, ':ttl': now + PENDING_PSEUDONYM_SECONDS },
      ReturnValues: 'ALL_NEW',
    }),
  )) as { Attributes?: Record<string, unknown> };
  const pseudonym = out.Attributes?.pseudonym;
  if (typeof pseudonym !== 'string' || !pseudonym.startsWith(PSEUDONYM_PREFIX)) throw new Error('erasure: no pseudonym stored');
  return pseudonym;
}

/**
 * Audit entries are kept; the user's sub in them is replaced by one pseudonym
 * (actorSub, targetSub, and wherever it appears in target, before and after).
 * Entries are found through the sparse actor and target indexes.
 */
const auditPseudonyms: Eraser = {
  name: 'audit-pseudonymize',
  async erase({ sub }, deps) {
    const { db, tables } = deps;
    const pseudonym = await pendingPseudonym(sub, deps);
    const keys = new Map<string, { pk: unknown; sk: unknown }>();
    for (const [index, attribute] of [[AUDIT_BY_ACTOR, 'actorSub'], [AUDIT_BY_TARGET, 'targetSub']] as const) {
      const found = await queryAll(db, {
        TableName: tables.authz,
        IndexName: index,
        KeyConditionExpression: '#a = :sub',
        ExpressionAttributeNames: { '#a': attribute },
        ExpressionAttributeValues: { ':sub': sub },
      });
      for (const item of found) keys.set(`${item.pk}\u0000${item.sk}`, { pk: item.pk, sk: item.sk });
    }
    for (const key of keys.values()) await pseudonymizeEntry(db, tables.authz, key, sub, pseudonym);
    // Done: the link from the sub to its pseudonym goes too.
    await db.send(new DeleteCommand({ TableName: tables.auth, Key: { pk: `ERASURE#${sub}` } }));
  },
};

const MAX_ENTRY_ATTEMPTS = 5;

async function pseudonymizeEntry(db: DocClient, table: string, key: { pk: unknown; sk: unknown }, sub: string, pseudonym: string) {
  for (let attempt = 1; ; attempt++) {
    // The indexes are KEYS_ONLY and eventually consistent: read the entry
    // itself, with a Query on its exact key (the auth function has no GetItem
    // on this table).
    const [entry] = await queryAll(db, {
      TableName: table,
      KeyConditionExpression: 'pk = :pk AND sk = :sk',
      ExpressionAttributeValues: { ':pk': key.pk, ':sk': key.sk },
      ConsistentRead: true,
    });
    if (!entry || !containsSub(replaceable(entry), sub)) return; // gone, or already rewritten

    const names: Record<string, string> = {};
    const values: Record<string, unknown> = {};
    const sets: string[] = [];
    for (const [attr, value] of Object.entries(replaceable(entry))) {
      if (value === undefined) continue;
      names[`#${attr}`] = attr;
      values[`:${attr}`] = replaceSub(value, sub, pseudonym);
      sets.push(`#${attr} = :${attr}`);
    }
    // Another user's erasure may rewrite the same entry concurrently (actor and
    // target both deleted). Each rewrite changes actorSub or targetSub, so
    // checking both catches it; then read again and redo.
    const conditions = ['attribute_exists(pk)'];
    for (const attr of ['actorSub', 'targetSub'] as const) {
      names[`#${attr}`] = attr;
      if (entry[attr] === undefined) {
        conditions.push(`attribute_not_exists(#${attr})`);
      } else {
        values[`:old_${attr}`] = entry[attr];
        conditions.push(`#${attr} = :old_${attr}`);
      }
    }
    try {
      await db.send(
        new UpdateCommand({
          TableName: table,
          Key: { pk: key.pk, sk: key.sk },
          UpdateExpression: `SET ${sets.join(', ')}`,
          ConditionExpression: conditions.join(' AND '),
          ExpressionAttributeNames: names,
          ExpressionAttributeValues: values,
        }),
      );
      return;
    } catch (err) {
      if (!isNamed(err, 'ConditionalCheckFailedException') || attempt >= MAX_ENTRY_ATTEMPTS) throw err;
    }
  }
}

/** The audit attributes that may hold a sub. Action and time are never touched. */
function replaceable(entry: Record<string, unknown>) {
  return { actorSub: entry.actorSub, targetSub: entry.targetSub, target: entry.target, before: entry.before, after: entry.after };
}

// ------------------------------------------------ what the user wrote as an admin or reviewer

/**
 * Every admin change is written in the same transaction as its audit entry,
 * with the writer as actorSub and the changed item's pk (or the application's
 * id) as target (authorization.md §5). So the items a user stamped with their
 * sub are found through the audit-by-actor index, without a scan and without
 * an index of their own. These erasers therefore run before the audit
 * pseudonymization, while the entries still carry the sub.
 */
async function targetsActedOnBy(sub: string, deps: ErasureDeps): Promise<Set<string>> {
  const { db, tables } = deps;
  const keys = await queryAll(db, {
    TableName: tables.authz,
    IndexName: AUDIT_BY_ACTOR,
    KeyConditionExpression: '#a = :sub',
    ExpressionAttributeNames: { '#a': 'actorSub' },
    ExpressionAttributeValues: { ':sub': sub },
  });
  const targets = new Set<string>();
  for (const key of keys) {
    // KEYS_ONLY index: read the entry itself for its target.
    const [entry] = await queryAll(db, {
      TableName: tables.authz,
      KeyConditionExpression: 'pk = :pk AND sk = :sk',
      ExpressionAttributeValues: { ':pk': key.pk, ':sk': key.sk },
      ConsistentRead: true,
    });
    if (entry?.actorSub === sub && typeof entry.target === 'string') targets.add(entry.target);
  }
  return targets;
}

/**
 * Sets `attribute` from `sub` to `pseudonym` on one existing item, through a
 * PartiQL UPDATE: unlike UpdateItem it never creates an item, so the auth
 * function's role (dynamodb:PartiQLUpdate, not UpdateItem) cannot create a
 * grant. The WHERE clause makes it conditional: if the item is gone or the
 * attribute no longer holds the sub, nothing changes and there is nothing
 * left to do.
 */
async function rewriteAttribute(db: DocClient, table: string, item: Record<string, unknown>, attribute: string, sub: string, pseudonym: string) {
  try {
    await db.send(
      new ExecuteStatementCommand({
        Statement: `UPDATE "${table}" SET "${attribute}" = ? WHERE "pk" = ? AND "sk" = ? AND "${attribute}" = ?`,
        Parameters: [pseudonym, item.pk, item.sk, sub],
      }),
    );
  } catch (err) {
    if (!isNamed(err, 'ConditionalCheckFailedException')) throw err;
  }
}

/** The pending pseudonym, created only when there is something to rewrite. */
function lazyPseudonym(sub: string, deps: ErasureDeps): () => Promise<string> {
  let pseudonym: Promise<string> | undefined;
  return () => (pseudonym ??= pendingPseudonym(sub, deps));
}

/** AuthzTable partitions whose items name the admin who wrote them, and those attributes. */
const METADATA_PARTITIONS = ['PERM#', 'ROLE#', 'USER#', 'ROUTE#', 'FLAG#'];
const METADATA_ATTRIBUTES = ['createdBy', 'grantedBy', 'updatedBy'] as const;

/**
 * createdBy, grantedBy and updatedBy on permissions, role and direct grants,
 * route requirements and flags: the deleted admin's sub becomes their
 * pseudonym. Nothing else on the items changes.
 */
const authzMetadata: Eraser = {
  name: 'authz-metadata',
  async erase({ sub }, deps) {
    const { db, tables } = deps;
    const pseudonym = lazyPseudonym(sub, deps);
    for (const target of await targetsActedOnBy(sub, deps)) {
      if (!METADATA_PARTITIONS.some((p) => target.startsWith(p))) continue;
      const items = await queryAll(db, {
        TableName: tables.authz,
        KeyConditionExpression: 'pk = :pk',
        ExpressionAttributeValues: { ':pk': target },
        ConsistentRead: true,
      });
      for (const item of items) {
        for (const attribute of METADATA_ATTRIBUTES) {
          if (item[attribute] === sub) await rewriteAttribute(db, tables.authz, item, attribute, sub, await pseudonym());
        }
      }
    }
  },
};

/**
 * reviewerSub on decisions the deleted reviewer made on other people's
 * applications (researcher-applications.md §6): found from the audit entries
 * (target APPLICATION#<id>), then the by-id index and the applicant's
 * partition. The decisions stay; who made them becomes the pseudonym.
 */
const reviewerDecisions: Eraser = {
  name: 'reviewer-decisions',
  async erase({ sub }, deps) {
    const { db, tables } = deps;
    const pseudonym = lazyPseudonym(sub, deps);
    for (const target of await targetsActedOnBy(sub, deps)) {
      if (!target.startsWith('APPLICATION#')) continue;
      const apps = await queryAll(db, {
        TableName: tables.applications,
        IndexName: APPLICATIONS_BY_ID,
        KeyConditionExpression: '#id = :id',
        ExpressionAttributeNames: { '#id': 'id' },
        ExpressionAttributeValues: { ':id': target.slice('APPLICATION#'.length) },
      });
      for (const app of apps) {
        // Gone (the applicant was erased) means nothing to rewrite.
        const decisions = await queryAll(db, {
          TableName: tables.applications,
          KeyConditionExpression: 'pk = :pk AND begins_with(sk, :d)',
          ExpressionAttributeValues: { ':pk': app.pk, ':d': `${String(app.sk)}#D#` },
          ConsistentRead: true,
        });
        for (const decision of decisions) {
          if (decision.reviewerSub === sub) await rewriteAttribute(db, tables.applications, decision, 'reviewerSub', sub, await pseudonym());
        }
      }
    }
  },
};

/**
 * Contact messages (docs/design/contact-inbox.md §5): every message the user
 * sent while signed in (found by senderSub through the by-sender index) is
 * deleted with its replies, the META item last, so a retry after a failure
 * part-way still finds the message. Messages sent signed out cannot be linked
 * to the account and follow retention. Replies the user wrote as an admin to
 * other people's messages stay; their authorSub becomes the pseudonym (found
 * from the audit entries, target MSG#<ref>). Runs before the audit
 * pseudonymization, which it relies on.
 */
const inbox: Eraser = {
  name: 'inbox',
  async erase({ sub }, deps) {
    const { db, tables } = deps;
    const sent = await queryAll(db, {
      TableName: tables.inbox,
      IndexName: INBOX_BY_SENDER,
      KeyConditionExpression: '#s = :sub',
      ExpressionAttributeNames: { '#s': 'senderSub' },
      ExpressionAttributeValues: { ':sub': sub },
    });
    for (const pk of new Set(sent.map((k) => String(k.pk)))) {
      if (!pk.startsWith('MSG#')) continue;
      const items = await queryAll(db, {
        TableName: tables.inbox,
        KeyConditionExpression: 'pk = :pk',
        ExpressionAttributeValues: { ':pk': pk },
        ProjectionExpression: 'pk, sk',
        ConsistentRead: true,
      });
      items.sort((a, b) => Number(a.sk === 'META') - Number(b.sk === 'META'));
      for (const item of items) {
        await db.send(new DeleteCommand({ TableName: tables.inbox, Key: { pk: item.pk, sk: item.sk } }));
      }
    }

    const pseudonym = lazyPseudonym(sub, deps);
    for (const target of await targetsActedOnBy(sub, deps)) {
      if (!target.startsWith('MSG#')) continue;
      // Gone (sender erased, or retention) means nothing to rewrite.
      const replies = await queryAll(db, {
        TableName: tables.inbox,
        KeyConditionExpression: 'pk = :pk AND begins_with(sk, :r)',
        ExpressionAttributeValues: { ':pk': target, ':r': 'REPLY#' },
        ConsistentRead: true,
      });
      for (const r of replies) {
        if (r.authorSub === sub) await rewriteAttribute(db, tables.inbox, r, 'authorSub', sub, await pseudonym());
      }
    }
  },
};

/**
 * Responses to science requests (docs/design/request-responses.md §8, decision 4). As a researcher: the responses
 * to the user's requests (found through by-owner, before the requests eraser deletes them) go entirely, files and
 * all, and their observers' quotas get the space back. As an observer: responses not yet submitted are deleted with
 * their files; submitted ones stay for the licensees, with observerSub and observerName pseudonymized (PartiQL
 * UPDATE: never creates an item), with the audit entries' pseudonym. Then the observer's quota item. Runs before the
 * audit pseudonymization, whose pseudonym it shares. Files are deleted by their recorded keys; nothing is read.
 */
const responses: Eraser = {
  name: 'responses',
  async erase({ sub }, deps) {
    const { db, tables } = deps;
    const files: PurgeDeps = { db, s3: deps.s3, table: tables.responses, bucket: deps.bucket };

    const owned = await queryAll(db, {
      TableName: tables.requests,
      IndexName: REQUESTS_BY_OWNER,
      KeyConditionExpression: '#o = :sub',
      ExpressionAttributeNames: { '#o': 'ownerSub' },
      ExpressionAttributeValues: { ':sub': sub },
    });
    for (const request of owned) {
      if (request.ownerSub !== sub || typeof request.pk !== 'string' || !request.pk.startsWith('REQ#')) continue;
      const answers = await queryAll(db, {
        TableName: tables.responses,
        KeyConditionExpression: 'pk = :pk AND begins_with(sk, :r)',
        ExpressionAttributeValues: { ':pk': request.pk, ':r': RESP_PREFIX },
        ConsistentRead: true,
      });
      for (const r of answers) await deleteResponse(files, targetOf(r), true);
    }

    const mine = await queryAll(db, {
      TableName: tables.responses,
      IndexName: RESPONSES_BY_OBSERVER,
      KeyConditionExpression: '#o = :sub',
      ExpressionAttributeNames: { '#o': 'observerSub' },
      ExpressionAttributeValues: { ':sub': sub },
    });
    const pseudonym = lazyPseudonym(sub, deps);
    for (const r of mine) {
      if (r.observerSub !== sub || typeof r.sk !== 'string' || !r.sk.startsWith(RESP_PREFIX)) continue;
      if (r.status === 'draft' || r.status === 'licensed') {
        // Nothing was licensed (§9.1 clause 6): the response and its files go. The quota item goes below.
        await deleteResponse(files, targetOf(r), false);
        continue;
      }
      // The observer's comments on it keep their text; the author becomes the same pseudonym (T-073). Before the
      // response itself: a retry finds the response by observerSub until the very last step.
      for (const c of await queryAll(db, {
        TableName: tables.responses,
        KeyConditionExpression: 'pk = :pk AND begins_with(sk, :c)',
        ExpressionAttributeValues: { ':pk': r.pk, ':c': commentPrefix(String(r.id)) },
        ConsistentRead: true,
      })) {
        if (c.authorSub !== sub || typeof c.sk !== 'string') continue;
        try {
          await db.send(
            new ExecuteStatementCommand({
              Statement: `UPDATE "${tables.responses}" SET "authorSub" = ? WHERE "pk" = ? AND "sk" = ? AND "authorSub" = ?`,
              Parameters: [await pseudonym(), c.pk, c.sk, sub],
            }),
          );
        } catch (err) {
          if (!isNamed(err, 'ConditionalCheckFailedException')) throw err;
        }
      }
      try {
        await db.send(
          new ExecuteStatementCommand({
            Statement: `UPDATE "${tables.responses}" SET "observerSub" = ? SET "observerName" = ? WHERE "pk" = ? AND "sk" = ? AND "observerSub" = ?`,
            Parameters: [await pseudonym(), ERASED_OBSERVER_NAME, r.pk, r.sk, sub],
          }),
        );
      } catch (err) {
        if (!isNamed(err, 'ConditionalCheckFailedException')) throw err;
      }
    }
    await db.send(new DeleteCommand({ TableName: tables.responses, Key: { pk: obsPk(sub), sk: QUOTA_SK } }));
  },
};

/** Marketing contact. Runs while the email is still known (the profile goes next). */
const emailContact: Eraser = {
  name: 'email-contact',
  async erase({ email }, { ses, contactList }) {
    if (!email) return;
    try {
      await ses.send(new DeleteContactCommand({ ContactListName: contactList, EmailAddress: email }));
    } catch (err) {
      if (!isNamed(err, 'NotFoundException')) throw err;
    }
  },
};

/** Profile. Point-in-time recovery copies age out within 30 days (api.yaml). */
const profile: Eraser = {
  name: 'profile',
  async erase({ sub }, { db, tables }) {
    await db.send(new DeleteCommand({ TableName: tables.profile, Key: { sub } }));
  },
};

/**
 * Researcher applications (docs/design/researcher-applications.md §6): every
 * USER#<sub> item, i.e. the applications, their earlier versions, the
 * decisions on them and the pending marker.
 */
const researcherApplications: Eraser = {
  name: 'researcher-applications',
  async erase({ sub }, { db, tables }) {
    const items = await queryAll(db, {
      TableName: tables.applications,
      KeyConditionExpression: 'pk = :pk',
      ExpressionAttributeValues: { ':pk': `USER#${sub}` },
      ProjectionExpression: 'pk, sk',
      ConsistentRead: true,
    });
    for (const item of items) {
      await db.send(new DeleteCommand({ TableName: tables.applications, Key: { pk: item.pk, sk: item.sk } }));
    }
  },
};

/**
 * Observers' equipment (docs/design/equipment.md §6): the whole USER#<sub>
 * partition, i.e. inventory items, imaging trains, sites (with their encrypted
 * locations) and the observer profile.
 */
const equipment: Eraser = {
  name: 'equipment',
  async erase({ sub }, { db, tables }) {
    const items = await queryAll(db, {
      TableName: tables.equipment,
      KeyConditionExpression: 'pk = :pk',
      ExpressionAttributeValues: { ':pk': `USER#${sub}` },
      ProjectionExpression: 'pk, sk',
      ConsistentRead: true,
    });
    for (const item of items) {
      await db.send(new DeleteCommand({ TableName: tables.equipment, Key: { pk: item.pk, sk: item.sk } }));
    }
  },
};

/**
 * Science requests the user wrote as a researcher (docs/design/science-requests.md §8): each request, found
 * through the by-owner index, is deleted with everything under its REQ#<id> key, i.e. the commitments observers
 * made to it. The META item goes last, so a retry after a failure part-way still finds the request.
 */
const researcherRequests: Eraser = {
  name: 'requests',
  async erase({ sub }, { db, tables }) {
    const owned = await queryAll(db, {
      TableName: tables.requests,
      IndexName: REQUESTS_BY_OWNER,
      KeyConditionExpression: '#o = :sub',
      ExpressionAttributeNames: { '#o': 'ownerSub' },
      ExpressionAttributeValues: { ':sub': sub },
    });
    for (const request of owned) {
      if (request.ownerSub !== sub || typeof request.pk !== 'string' || !request.pk.startsWith('REQ#')) continue;
      const items = await queryAll(db, {
        TableName: tables.requests,
        KeyConditionExpression: 'pk = :pk',
        ExpressionAttributeValues: { ':pk': request.pk },
        ProjectionExpression: 'pk, sk',
        ConsistentRead: true,
      });
      items.sort((a, b) => Number(a.sk === 'META') - Number(b.sk === 'META'));
      for (const item of items) {
        await db.send(new DeleteCommand({ TableName: tables.requests, Key: { pk: item.pk, sk: item.sk } }));
      }
    }
  },
};

/** Commitments the user made as an observer to other people's requests (§8), found through the by-observer index. */
const observerCommitments: Eraser = {
  name: 'commitments',
  async erase({ sub }, { db, tables }) {
    const commitments = await queryAll(db, {
      TableName: tables.requests,
      IndexName: REQUESTS_BY_OBSERVER,
      KeyConditionExpression: '#o = :sub',
      ExpressionAttributeNames: { '#o': 'observerSub' },
      ExpressionAttributeValues: { ':sub': sub },
    });
    for (const c of commitments) {
      if (c.observerSub !== sub || typeof c.sk !== 'string' || !c.sk.startsWith('COMMIT#')) continue;
      await db.send(new DeleteCommand({ TableName: tables.requests, Key: { pk: c.pk, sk: c.sk } }));
    }
  },
};

/**
 * Cognito: revoke every refresh token, then delete the user (which also ends
 * their group memberships). After this the user cannot sign in to retry, so
 * every eraser that can fail for a reason of its own runs before it.
 */
const cognitoUser: Eraser = {
  name: 'cognito-user',
  async erase({ username }, { cognito, userPoolId }) {
    try {
      await cognito.send(new AdminUserGlobalSignOutCommand({ UserPoolId: userPoolId, Username: username }));
      await cognito.send(new AdminDeleteUserCommand({ UserPoolId: userPoolId, Username: username }));
    } catch (err) {
      if (!isNamed(err, 'UserNotFoundException')) throw err;
    }
  },
};

/** Server-side sessions on every device. They also expire on their own (TTL). */
const sessions: Eraser = {
  name: 'sessions',
  async erase({ sub }, { db, tables }) {
    const items = await queryAll(db, {
      TableName: tables.auth,
      IndexName: SESSIONS_BY_SUB,
      KeyConditionExpression: '#sub = :sub',
      ExpressionAttributeNames: { '#sub': 'sub' },
      ExpressionAttributeValues: { ':sub': sub },
    });
    for (const item of items) {
      await db.send(new DeleteCommand({ TableName: tables.auth, Key: { pk: item.pk } }));
    }
  },
};

/**
 * Every store that holds a user's data, in the order they are erased. The
 * order is fixed (test/erasure.test.ts asserts it).
 *
 * A new store that holds anything about a user (the observability store, for
 * one) adds its eraser here, idempotent, and a test in test/erasure.test.ts
 * that after eraseUser the store returns nothing for the sub, and that a retry
 * after its failure completes.
 */
export const ERASERS: readonly Eraser[] = Object.freeze([
  authzUser,
  authzMetadata,
  reviewerDecisions,
  inbox,
  responses,
  auditPseudonyms,
  emailContact,
  profile,
  researcherApplications,
  equipment,
  researcherRequests,
  observerCommitments,
  cognitoUser,
  sessions,
]);

/**
 * Erases `user` from every store. Throws on the first failure; running it
 * again (with the same subject) completes the job.
 */
export async function eraseUser(user: ErasureSubject, deps: ErasureDeps, erasers: readonly Eraser[] = ERASERS): Promise<void> {
  if (!user.sub || !user.username) throw new Error('erasure: sub and username are required');
  for (const eraser of erasers) await eraser.erase(user, deps);
}
