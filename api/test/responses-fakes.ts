// SPDX-License-Identifier: Apache-2.0
// Fakes for the responses function's tests (no AWS): DynamoDB in memory (ResponsesTable with its by-observer index,
// RequestsTable, profiles, applications and the audit entries of AuthzTable) evaluating the expressions the function
// uses, and an S3 bucket that records objects and multipart uploads. Presigning is real (local signing, nothing sent).
import assert from 'node:assert/strict';
import {
  AbortMultipartUploadCommand, CompleteMultipartUploadCommand, CreateMultipartUploadCommand, DeleteObjectCommand, DeleteObjectsCommand,
  GetObjectCommand, HeadObjectCommand, ListObjectsV2Command, ListPartsCommand, S3Client,
} from '@aws-sdk/client-s3';
import { DeleteCommand, GetCommand, PutCommand, QueryCommand, TransactWriteCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import type { DocClient } from '../src/lib/authz.ts';

export type Item = Record<string, unknown>;

export function awsError(name: string): Error {
  const err = new Error(name);
  err.name = name;
  return err;
}

const KEYS: Record<string, string[]> = { profiles: ['sub'] };
const keyOf = (table: string) => KEYS[table] ?? ['pk', 'sk'];

/** Tables the function may write; anything else written fails the test. */
const WRITABLE = new Set(['responses', 'requests', 'authz']);

export class FakeDb {
  tables: Record<string, Item[]> = { responses: [], requests: [], profiles: [], applications: [], authz: [] };
  calls: { name: string; input: Item }[] = [];
  pageSize = 3;
  /** Runs before each command (to interleave a concurrent writer). */
  before: ((name: string, input: Item) => void) | undefined;

  get client(): DocClient {
    return { send: (cmd: unknown) => this.send(cmd) } as unknown as DocClient;
  }

  find(table: string, key: Item): Item | undefined {
    return this.tables[table].find((i) => keyOf(table).every((k) => i[k] === key[k]));
  }

  async send(cmd: unknown): Promise<unknown> {
    const name = (cmd as object).constructor.name;
    const { input } = cmd as { input: Item };
    this.calls.push({ name, input: structuredClone(input) });
    // Yield, so concurrent calls interleave as they would against DynamoDB.
    await new Promise((r) => setImmediate(r));
    this.before?.(name, input);
    if (cmd instanceof TransactWriteCommand) {
      const ops = (input.TransactItems as Item[]).map((op) => {
        const [kind, body] = Object.entries(op)[0] as [string, Item];
        return { kind, body };
      });
      this.apply(ops, 'TransactionCanceledException');
      return {};
    }
    const table = String(input.TableName);
    assert.ok(this.tables[table], `unknown table ${table}`);
    if (cmd instanceof GetCommand) {
      if (table !== 'profiles') assert.equal(input.ConsistentRead, true, 'consistent reads');
      const row = this.find(table, input.Key as Item);
      return { Item: row && structuredClone(row) };
    }
    if (cmd instanceof QueryCommand) return this.query(table, input);
    if (cmd instanceof PutCommand) return this.apply([{ kind: 'Put', body: input }]);
    if (cmd instanceof UpdateCommand) return this.apply([{ kind: 'Update', body: input }]);
    if (cmd instanceof DeleteCommand) return this.apply([{ kind: 'Delete', body: input }]);
    throw new Error(`unexpected command ${name}`);
  }

  query(table: string, input: Item) {
    const values = input.ExpressionAttributeValues as Item;
    const names = (input.ExpressionAttributeNames ?? {}) as Record<string, string>;
    const expr = String(input.KeyConditionExpression);
    let rows: Item[];
    if (input.IndexName === 'by-retention') {
      assert.equal(table, 'responses');
      const m = /^retainBucket = (:\w+) AND retainUntil <= (:\w+)$/.exec(expr);
      assert.ok(m, expr);
      // Sparse: only items carrying both keys.
      rows = this.tables[table].filter((r) => r.retainBucket === values[m[1]] && typeof r.retainUntil === 'string' && r.retainUntil <= String(values[m[2]]));
      rows.sort((a, b) => String(a.retainUntil).localeCompare(String(b.retainUntil)));
    } else if (input.IndexName === 'by-status') {
      // The requests expiry sweep's reads (the close hook's tests).
      assert.equal(table, 'requests');
      const m = /^(#?\w+) = (:\w+)$/.exec(expr);
      assert.ok(m && (names[m[1]] ?? m[1]) === 'status', expr);
      rows = this.tables[table].filter((r) => r.status === values[m[2]] && r.publishedAt !== undefined);
      rows.sort((a, b) => String(a.publishedAt).localeCompare(String(b.publishedAt)));
    } else if (input.IndexName) {
      assert.equal(`${table}/${input.IndexName}`, 'responses/by-observer');
      const m = /^(#?\w+) = (:\w+)$/.exec(expr);
      assert.ok(m && (names[m[1]] ?? m[1]) === 'observerSub', expr);
      rows = this.tables[table].filter((r) => r.observerSub === values[m[2]] && r.createdAt !== undefined);
      rows.sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
    } else {
      assert.equal(input.ConsistentRead, true, 'consistent reads');
      const m = /^pk = (:\w+)(?: AND begins_with\(sk, (:\w+)\))?$/.exec(expr);
      assert.ok(m, `unexpected condition ${expr}`);
      rows = this.tables[table].filter((r) => r.pk === values[m[1]] && (!m[2] || String(r.sk).startsWith(String(values[m[2]]))));
      rows.sort((a, b) => String(a.sk).localeCompare(String(b.sk)));
    }
    if (input.ScanIndexForward === false) rows.reverse();
    // A start key from an earlier page: its offset, or (a cursor the function built itself) the row after its sk.
    const from = input.ExclusiveStartKey as Item | undefined;
    const start = from?.offset !== undefined ? Number(from.offset) : from?.sk !== undefined ? rows.findIndex((r) => String(r.sk) > String(from.sk)) : 0;
    const begin = start < 0 ? rows.length : start;
    const size = Math.min(this.pageSize, Number(input.Limit ?? Infinity));
    let page = rows.slice(begin, begin + size).map((r) => structuredClone(r));
    const lastRow = page[page.length - 1];
    // Like DynamoDB: the filter applies after the page's limit.
    if (input.FilterExpression) page = page.filter((r) => this.check(r, { ConditionExpression: input.FilterExpression, ExpressionAttributeNames: names, ExpressionAttributeValues: values }));
    return {
      ...(input.Select === 'COUNT' ? {} : { Items: page }),
      Count: page.length,
      LastEvaluatedKey: begin + size < rows.length ? { offset: begin + size, pk: lastRow?.pk, sk: lastRow?.sk } : undefined,
    };
  }

  /** Checks every condition first, then applies every operation (a transaction's all-or-nothing). */
  apply(ops: { kind: string; body: Item }[], failure = 'ConditionalCheckFailedException'): unknown {
    const parsed = ops.map(({ kind, body }) => {
      const table = String(body.TableName);
      assert.ok(WRITABLE.has(table), `the responses function never writes ${table}`);
      const key = kind === 'Put' ? Object.fromEntries(keyOf(table).map((k) => [k, (body.Item as Item)[k]])) : (body.Key as Item);
      return { kind, body, table, key };
    });
    for (const p of parsed) if (!this.check(this.find(p.table, p.key), p.body)) throw awsError(failure);
    let old: Item | undefined;
    for (const { kind, body, table, key } of parsed) {
      const existing = this.find(table, key);
      if (kind === 'Put') {
        this.tables[table] = this.tables[table].filter((r) => r !== existing);
        this.tables[table].push(structuredClone(body.Item as Item));
      } else if (kind === 'Delete') {
        old = existing && structuredClone(existing);
        this.tables[table] = this.tables[table].filter((r) => r !== existing);
      } else {
        assert.equal(kind, 'Update');
        this.update(table, key, existing, body);
      }
    }
    return ops.length === 1 && ops[0].body.ReturnValues === 'ALL_OLD' && old ? { Attributes: old } : {};
  }

  check(row: Item | undefined, body: Item): boolean {
    const expr = body.ConditionExpression as string | undefined;
    if (!expr) return true;
    const names = (body.ExpressionAttributeNames ?? {}) as Record<string, string>;
    const values = (body.ExpressionAttributeValues ?? {}) as Item;
    const attr = (t: string) => row?.[names[t] ?? t];
    const term = (part: string): boolean => {
      let m: RegExpExecArray | null;
      if ((m = /^attribute_not_exists\((#?\w+)\)$/.exec(part))) return attr(m[1]) === undefined;
      if ((m = /^attribute_exists\((#?\w+)\)$/.exec(part))) return attr(m[1]) !== undefined;
      if ((m = /^(#?\w+) = (:\w+)$/.exec(part))) return row !== undefined && attr(m[1]) === values[m[2]];
      if ((m = /^(#?\w+) < (:\w+)$/.exec(part))) {
        const a = attr(m[1]);
        return a !== undefined && Number(a) < Number(values[m[2]]);
      }
      if ((m = /^(#?\w+) <= (:\w+)$/.exec(part))) {
        const [a, b] = [attr(m[1]), values[m[2]]];
        if (a === undefined) return false;
        return typeof b === 'string' ? String(a) <= b : Number(a) <= Number(b);
      }
      if ((m = /^(#?\w+) IN \((:\w+(?:, :\w+)*)\)$/.exec(part))) return row !== undefined && m[2].split(', ').some((v) => attr(m![1]) === values[v]);
      throw new Error(`unexpected condition ${part}`);
    };
    return expr.split(' AND ').every((part) => part.replace(/^\((.*)\)$/, '$1').split(' OR ').some(term));
  }

  update(table: string, key: Item, existing: Item | undefined, body: Item) {
    const names = (body.ExpressionAttributeNames ?? {}) as Record<string, string>;
    const values = body.ExpressionAttributeValues as Item;
    const name = (t: string) => names[t] ?? t;
    const row = existing ?? { ...key };
    if (!existing) this.tables[table].push(row);
    const full = String(body.UpdateExpression);
    const [expr, removePart] = full.startsWith('REMOVE ') ? ['SET ', full.slice(7)] : full.split(' REMOVE ');
    for (const attr of removePart ? removePart.split(/,\s*/) : []) delete row[name(attr)];
    assert.ok(expr.startsWith('SET '), full);
    for (const assignment of expr.slice(4).split(/,\s*(?![^(]*\))/).filter(Boolean)) {
      let m: RegExpExecArray | null;
      if ((m = /^(#?\w+) = if_not_exists\((#?\w+), (:\w+)\)(?: \+ (:\w+))?$/.exec(assignment))) {
        assert.equal(m[1], m[2]);
        const base = row[name(m[1])] ?? values[m[3]];
        row[name(m[1])] = m[4] ? Number(base) + Number(values[m[4]]) : base;
      } else if ((m = /^(#?\w+) = (#?\w+) \+ (:\w+)$/.exec(assignment))) {
        assert.equal(m[1], m[2]);
        assert.notEqual(row[name(m[1])], undefined, `adding to a missing ${name(m[1])}`);
        row[name(m[1])] = Number(row[name(m[1])]) + Number(values[m[3]]);
      } else if ((m = /^(#?\w+) = (:\w+)$/.exec(assignment))) {
        row[name(m[1])] = structuredClone(values[m[2]]);
      } else {
        throw new Error(`unexpected assignment ${assignment}`);
      }
    }
  }
}

// ------------------------------------------------------------ S3

export const BUCKET = 'observatorygrid-observations-test';

interface Multipart {
  key: string;
  parts: Map<number, { etag: string; size: number }>;
}

/** The bucket: object sizes by key, and multipart uploads in progress. "The browser" writes with put()/putPart(). */
export class FakeS3 {
  objects = new Map<string, number>();
  /** Contents, for objects whose bytes matter (inspection); others read as zeros. */
  bodies = new Map<string, Uint8Array>();
  uploads = new Map<string, Multipart>();
  calls: { name: string; input: Item }[] = [];
  /** Keys per ListObjectsV2 page (S3's is up to 1000), small to exercise the loops. */
  listPage = 1000;
  /**
   * HeadObject on a missing key answers 403, as S3 does to a role whose s3:ListBucket doesn't cover the request
   * (T-124); false: 404, as to one that may list the bucket.
   */
  missingIsForbidden = false;
  /** Keys whose HeadObject answers 403 although they exist (a real permission problem). */
  headForbidden = new Set<string>();
  private n = 0;

  async send(cmd: unknown): Promise<unknown> {
    const name = (cmd as object).constructor.name;
    const input = (cmd as { input: Item }).input;
    this.calls.push({ name, input: structuredClone(input) });
    assert.equal(input.Bucket, BUCKET);
    if (cmd instanceof ListObjectsV2Command) {
      const prefix = String(input.Prefix);
      // One response's prefix (the sweep), or one object's key (sizeOnS3 confirming a 403).
      assert.match(prefix, /^responses\/[^/]+\/[^/]+\/(?:.+[^/])?$/, 'lists one response prefix or one key only');
      // As S3: keys in order, and the continuation token marks the last key returned (so deleting listed keys
      // between pages skips nothing).
      const after = input.ContinuationToken === undefined ? undefined : String(input.ContinuationToken);
      const keys = [...this.objects.keys()].filter((k) => k.startsWith(prefix) && (after === undefined || k > after)).sort();
      const size = Math.min(this.listPage, Number(input.MaxKeys ?? 1000));
      const page = keys.slice(0, size);
      const more = keys.length > size;
      return { Contents: page.map((Key) => ({ Key })), IsTruncated: more, NextContinuationToken: more ? page[page.length - 1] : undefined };
    }
    if (cmd instanceof DeleteObjectsCommand) {
      const objects = (input.Delete as { Objects: { Key: string }[] }).Objects;
      assert.ok(objects.length > 0 && objects.length <= 1000);
      for (const { Key } of objects) {
        assert.match(Key, /^responses\//);
        this.objects.delete(Key);
        this.bodies.delete(Key);
      }
      return {};
    }
    const key = String(input.Key);
    assert.match(key, /^responses\//, 'only keys under responses/');
    if (cmd instanceof HeadObjectCommand) {
      if (this.headForbidden.has(key) || (this.missingIsForbidden && !this.objects.has(key))) {
        throw Object.assign(awsError('Forbidden'), { $metadata: { httpStatusCode: 403 } });
      }
      if (!this.objects.has(key)) throw awsError('NotFound');
      return { ContentLength: this.objects.get(key) };
    }
    if (cmd instanceof DeleteObjectCommand) {
      this.objects.delete(key);
      this.bodies.delete(key);
      return {};
    }
    if (cmd instanceof GetObjectCommand) {
      if (!this.objects.has(key)) throw awsError('NoSuchKey');
      const size = this.objects.get(key)!;
      const m = /^bytes=(\d+)-(\d+)$/.exec(String(input.Range));
      assert.ok(m, 'ranged reads only');
      const start = Number(m[1]);
      if (start >= size) throw awsError('InvalidRange');
      const end = Math.min(Number(m[2]), size - 1);
      const body = this.bodies.get(key) ?? new Uint8Array(size);
      const bytes = body.slice(start, end + 1);
      return { Body: { transformToByteArray: async () => bytes } };
    }
    if (cmd instanceof CreateMultipartUploadCommand) {
      const id = `mpu-${++this.n}`;
      this.uploads.set(id, { key, parts: new Map() });
      return { UploadId: id };
    }
    const upload = this.uploads.get(String(input.UploadId));
    if (!upload || upload.key !== key) throw awsError('NoSuchUpload');
    if (cmd instanceof ListPartsCommand) {
      return { Parts: [...upload.parts].sort(([a], [b]) => a - b).map(([n, p]) => ({ PartNumber: n, ETag: p.etag, Size: p.size })), IsTruncated: false };
    }
    if (cmd instanceof AbortMultipartUploadCommand) {
      this.uploads.delete(String(input.UploadId));
      return {};
    }
    if (cmd instanceof CompleteMultipartUploadCommand) {
      const listed = ((input.MultipartUpload as Item).Parts as { PartNumber: number; ETag: string }[]);
      let size = 0;
      for (const p of listed) {
        const got = upload.parts.get(p.PartNumber);
        if (!got || got.etag !== p.ETag) throw awsError('InvalidPart');
        size += got.size;
      }
      this.uploads.delete(String(input.UploadId));
      this.objects.set(key, size);
      return {};
    }
    throw new Error(`unexpected S3 command ${name}`);
  }

  put(key: string, size: number) {
    this.objects.set(key, size);
  }

  /** An object with real contents. */
  putBytes(key: string, bytes: Uint8Array) {
    this.objects.set(key, bytes.length);
    this.bodies.set(key, bytes);
  }

  putPart(uploadId: string, n: number, size: number): string {
    const etag = `"etag-${uploadId}-${n}"`;
    this.uploads.get(uploadId)!.parts.set(n, { etag, size });
    return etag;
  }
}

/** A client that only signs: static test credentials, a fixed region; it never sends anything. */
export const signer = new S3Client({
  region: 'eu-west-2',
  credentials: { accessKeyId: 'TESTACCESSKEYID', secretAccessKey: 'test-secret-not-a-key' },
  requestChecksumCalculation: 'WHEN_REQUIRED',
  responseChecksumValidation: 'WHEN_REQUIRED',
});
