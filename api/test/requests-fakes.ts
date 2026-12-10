// SPDX-License-Identifier: Apache-2.0
// Fakes for the requests function's tests (no AWS): RequestsTable in memory with the expressions the function uses,
// read-only copies of the other tables it reads, the audit store, and KMS for site locations.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { DecryptCommand, EncryptCommand } from '@aws-sdk/client-kms';
import { DeleteCommand, GetCommand, PutCommand, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import type { AuditEntry, DocClient, TransactItem } from '../src/lib/authz.ts';

export type Item = Record<string, unknown>;

export const DATA_KEY = 'arn:aws:kms:eu-west-2:000000000000:key/data-key-for-tests';

export function awsError(name: string): Error {
  const err = new Error(name);
  err.name = name;
  return err;
}

// ------------------------------------------------------------ fake RequestsTable

export const INDEX_KEYS: Record<string, [string, string]> = {
  'by-status': ['status', 'publishedAt'],
  'by-owner': ['ownerSub', 'updatedAt'],
  'by-observer': ['observerSub', 'committedAt'],
};

/**
 * Get, Put, Update, Delete and Query (the table, and the three indexes: only items carrying both index keys) with
 * the expressions requests.ts uses; anything else fails the test. Queries are paginated to exercise the loops.
 */
export class FakeDb {
  rows: Item[] = [];
  /** The other tables the requests function reads (never writes): equipment, profiles, applications. */
  other: Record<string, Item[]> = { equipment: [], profiles: [], applications: [] };
  pageSize = 2;
  calls: { name: string; input: Item }[] = [];

  get client(): DocClient {
    return { send: (cmd: unknown) => this.send(cmd) } as unknown as DocClient;
  }

  find(pk: unknown, sk: unknown) {
    return this.rows.find((r) => r.pk === pk && r.sk === sk);
  }

  async send(cmd: unknown): Promise<unknown> {
    const { input } = cmd as { input: Item };
    this.calls.push({ name: (cmd as object).constructor.name, input });
    if (input.TableName !== 'requests') return this.readOther(cmd, input);
    if (cmd instanceof GetCommand) {
      assert.equal(input.ConsistentRead, true);
      const key = input.Key as Item;
      const row = this.find(key.pk, key.sk);
      return { Item: row && structuredClone(row) };
    }
    if (cmd instanceof QueryCommand) return this.query(input);
    if (cmd instanceof PutCommand) return this.apply({ Put: input });
    if (cmd instanceof UpdateCommand) return this.apply({ Update: input });
    if (cmd instanceof DeleteCommand) return this.apply({ Delete: input });
    throw new Error(`unexpected command ${(cmd as object).constructor.name}`);
  }

  /** Read-only access to the other tables: Get by `sub` (profiles), Query by `pk` (equipment, applications). */
  readOther(cmd: unknown, input: Item) {
    const rows = this.other[String(input.TableName)] ?? assert.fail(`unexpected table ${input.TableName}`);
    if (cmd instanceof GetCommand) {
      assert.equal(input.TableName, 'profiles');
      const key = input.Key as Item;
      assert.deepEqual(Object.keys(key), ['sub']);
      const row = rows.find((r) => r.sub === key.sub);
      return { Item: row && structuredClone(row) };
    }
    if (cmd instanceof QueryCommand) {
      assert.notEqual(input.TableName, 'profiles');
      assert.equal(input.IndexName, undefined);
      assert.equal(input.ConsistentRead, true);
      assert.equal(input.KeyConditionExpression, 'pk = :pk');
      const pk = (input.ExpressionAttributeValues as Item)[':pk'];
      const matches = rows.filter((r) => r.pk === pk).sort((a, b) => String(a.sk).localeCompare(String(b.sk)));
      const start = Number((input.ExclusiveStartKey as Item | undefined)?.offset ?? 0);
      const page = matches.slice(start, start + this.pageSize).map((r) => structuredClone(r));
      return { Items: page, LastEvaluatedKey: start + this.pageSize < matches.length ? { offset: start + this.pageSize } : undefined };
    }
    throw new Error(`the requests function never writes ${input.TableName} (${(cmd as object).constructor.name})`);
  }

  query(input: Item) {
    const values = input.ExpressionAttributeValues as Item;
    const names = (input.ExpressionAttributeNames ?? {}) as Record<string, string>;
    const expr = String(input.KeyConditionExpression);
    const name = (t: string) => names[t] ?? t;
    let matches: Item[];
    let sortKey: string;
    if (input.IndexName) {
      const [hash, range] = INDEX_KEYS[String(input.IndexName)] ?? assert.fail(`unexpected index ${input.IndexName}`);
      const m = /^(#?\w+) = (:\w+)(?: AND (#?\w+) >= (:\w+))?$/.exec(expr);
      assert.ok(m && name(m[1]) === hash, `unexpected condition ${expr}`);
      if (m[3]) assert.equal(name(m[3]), range);
      matches = this.rows.filter(
        (r) => r[hash] !== undefined && r[range] !== undefined && r[hash] === values[m[2]] && (!m[3] || String(r[range]) >= String(values[m[4]])),
      );
      sortKey = range;
    } else {
      assert.equal(input.ConsistentRead, true);
      const m = /^pk = (:\w+)(?: AND begins_with\(sk, (:\w+)\))?$/.exec(expr);
      assert.ok(m, `unexpected condition ${expr}`);
      matches = this.rows.filter((r) => r.pk === values[m[1]] && (!m[2] || String(r.sk).startsWith(String(values[m[2]]))));
      sortKey = 'sk';
    }
    matches.sort((a, b) => String(a[sortKey]).localeCompare(String(b[sortKey])) || String(a.pk).localeCompare(String(b.pk)));
    if (input.ScanIndexForward === false) matches.reverse();
    if (input.ProjectionExpression) {
      const keep = String(input.ProjectionExpression).split(/,\s*/);
      matches = matches.map((r) => Object.fromEntries(keep.map((k) => [k, r[k]])));
    }
    const start = Number((input.ExclusiveStartKey as Item | undefined)?.offset ?? 0);
    const page = matches.slice(start, start + this.pageSize).map((r) => structuredClone(r));
    return { Items: page, LastEvaluatedKey: start + this.pageSize < matches.length ? { offset: start + this.pageSize } : undefined };
  }

  check(row: Item | undefined, input: Item): boolean {
    const expr = input.ConditionExpression as string | undefined;
    if (!expr) return true;
    const names = (input.ExpressionAttributeNames ?? {}) as Record<string, string>;
    const values = (input.ExpressionAttributeValues ?? {}) as Item;
    return expr.split(' AND ').every((part) => {
      let m: RegExpExecArray | null;
      if ((m = /^attribute_not_exists\((#?\w+)\)$/.exec(part))) return row?.[names[m[1]] ?? m[1]] === undefined;
      if ((m = /^(#?\w+) = (:\w+)$/.exec(part))) return row !== undefined && row[names[m[1]] ?? m[1]] === values[m[2]];
      throw new Error(`unexpected condition ${part}`);
    });
  }

  /** Applies one operation; `ops` of a transaction are checked together first (see transact). */
  apply(op: Item): unknown {
    this.transact([op], 'ConditionalCheckFailedException');
    return {};
  }

  transact(ops: Item[], failure = 'TransactionCanceledException') {
    const parsed = ops.map((op) => {
      const [kind, input] = Object.entries(op)[0] as [string, Item];
      const key = kind === 'Put' ? (input.Item as Item) : (input.Key as Item);
      return { kind, input, key };
    });
    if (parsed.some(({ input, key }) => !this.check(this.find(key.pk, key.sk), input))) throw awsError(failure);
    for (const { kind, input, key } of parsed) {
      if (kind === 'Put') {
        this.rows = this.rows.filter((r) => !(r.pk === key.pk && r.sk === key.sk));
        this.rows.push(structuredClone(input.Item as Item));
      } else if (kind === 'Delete') {
        this.rows = this.rows.filter((r) => !(r.pk === key.pk && r.sk === key.sk));
      } else {
        assert.equal(kind, 'Update');
        this.update(key, input);
      }
    }
  }

  update(key: Item, input: Item) {
    const names = (input.ExpressionAttributeNames ?? {}) as Record<string, string>;
    const values = input.ExpressionAttributeValues as Item;
    const name = (t: string) => names[t] ?? t;
    let row = this.find(key.pk, key.sk);
    if (!row) this.rows.push((row = { pk: key.pk, sk: key.sk }));
    const [setPart, removePart] = String(input.UpdateExpression).split(' REMOVE ');
    assert.ok(setPart.startsWith('SET '));
    for (const assignment of setPart.slice(4).split(/,\s*/)) {
      let m: RegExpExecArray | null;
      if ((m = /^(#?\w+) = (#?\w+) \+ (:\w+)$/.exec(assignment))) {
        assert.equal(m[1], m[2]);
        row[name(m[1])] = Number(row[name(m[1])] ?? 0) + Number(values[m[3]]);
      } else if ((m = /^(#?\w+) = (:\w+)$/.exec(assignment))) {
        row[name(m[1])] = structuredClone(values[m[2]]);
      } else {
        throw new Error(`unexpected assignment ${assignment}`);
      }
    }
    for (const attr of removePart ? removePart.split(/,\s*/) : []) delete row[name(attr)];
  }
}

/** writeWithAudit: the items and the entry in one transaction (here: the items atomically, the entry recorded). */
export class FakeStore {
  entries: AuditEntry[] = [];
  fail: string | undefined;
  readonly db: FakeDb;
  constructor(db: FakeDb) {
    this.db = db;
  }
  async writeWithAudit(items: readonly TransactItem[], entry: AuditEntry) {
    if (this.fail) throw awsError(this.fail);
    for (const item of items) {
      const input = Object.values(item as Item)[0] as Item;
      assert.equal(input.TableName, 'requests');
    }
    this.db.transact(items as Item[]);
    this.entries.push(structuredClone(entry));
    return { pk: 'AUDIT#2026-12', sk: 'x' };
  }
}

/** Ciphertexts are random bytes; the plaintext and its context are kept aside, as KMS would. Decrypt only. */
export class FakeKms {
  sealed = new Map<string, { plaintext: string; context: Item; keyId: string }>();
  calls: { name: string; input: Item }[] = [];
  failDecrypt = false;

  async send(cmd: EncryptCommand | DecryptCommand): Promise<{ CiphertextBlob?: Uint8Array; Plaintext?: Uint8Array }> {
    const input = cmd.input as Item;
    this.calls.push({ name: cmd.constructor.name, input });
    assert.ok(cmd instanceof DecryptCommand, 'the requests function never encrypts');
    if (this.failDecrypt) throw awsError('KMSInternalException');
    const entry = this.sealed.get(Buffer.from(input.CiphertextBlob as Uint8Array).toString('base64'));
    // A different context, key or a tampered ciphertext: KMS refuses.
    if (!entry || JSON.stringify(entry.context) !== JSON.stringify(input.EncryptionContext) || entry.keyId !== input.KeyId) {
      throw awsError('InvalidCiphertextException');
    }
    return { Plaintext: Buffer.from(entry.plaintext, 'utf8') };
  }

  /** A ciphertext as the equipment function stores it, made for `sub`. */
  seal(location: { latitude: number; longitude: number }, sub: string): string {
    const blob = randomBytes(48).toString('base64');
    this.sealed.set(blob, { plaintext: JSON.stringify(location), context: { purpose: 'site-location', sub }, keyId: DATA_KEY });
    return blob;
  }
}
