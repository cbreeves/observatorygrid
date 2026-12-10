// Authorization data and decisions (docs/design/authorization.md §3, §5, §8).
// Shared by the authorizer (read-only: cached routes and role grants, the
// caller's user record) and the admin function (writes with audit).
//
// Table layout (AuthzTable, pk/sk):
//   PERM#<name>      META          description, createdAt, createdBy, uses (number of grants and
//                                  route requirements, moved in the same transaction as each)
//   ROLE#<group>     META          deleting (ISO time; set while the role is being deleted)
//   ROLE#<group>     PERM#<name>   grantedAt, grantedBy
//   ROLE#<group>     EXCL#<name>   createdAt, createdBy (members never hold <name>)
//   DEFAULTS         PERM#<name>   grantedAt (every signed-in user holds <name>; who set it is in the audit log)
//   USER#<sub>       META          tokensValidAfter
//   USER#<sub>       PERM#<name>   grantedAt, grantedBy
//   ROUTE#<routeKey> META          permissions (string set), updatedAt, updatedBy
//   FLAG#<name>      META          state (off|roles|everyone), roles (string set), updatedAt, updatedBy
//   CONFIG           VERSION       version
//   AUDIT#<yyyy-mm>  <iso>#<id>    actorSub, action, target, targetSub?, before?, after?,
//                                  status? (pending -> done|failed: written before an irreversible change)
// createdBy/grantedBy/updatedBy are pseudonymized on account erasure (erasure.ts).
// GSI by-perm (sk -> pk, projects `permissions`); sparse GSIs audit-by-actor
// and audit-by-target (actorSub/targetSub -> sk).
import { randomUUID } from 'node:crypto';
import {
  type DynamoDBDocumentClient,
  GetCommand,
  QueryCommand,
  type QueryCommandInput,
  TransactWriteCommand,
  type TransactWriteCommandInput,
} from '@aws-sdk/lib-dynamodb';
import { type FlagStates, type FlagState, parseFlagState } from './flags.ts';

export type DocClient = Pick<DynamoDBDocumentClient, 'send'>;

// ------------------------------------------------------------ names

export const ADMIN = 'admin';
export const AUTHENTICATED = 'authenticated';

const PERMISSION_NAME = /^[a-z][a-z0-9-]*(:[a-z][a-z0-9-]*)?$/;
export const MAX_PERMISSION_LENGTH = 64;

export function isValidPermissionName(name: unknown): name is string {
  return typeof name === 'string' && name.length <= MAX_PERMISSION_LENGTH && PERMISSION_NAME.test(name);
}

export function isReservedPermission(name: string): boolean {
  return name === ADMIN || name === AUTHENTICATED;
}

export class AuthzError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

/** The partition of the default grants (docs/design/equipment.md §2). */
export const DEFAULTS = 'DEFAULTS';

/**
 * What a permission name is being used for:
 * - `create` / `delete`: the permission itself. Neither reserved name may be
 *   created or deleted (`admin` always exists; `authenticated` is implicit).
 * - `grant`: to a role or a user. `authenticated` cannot be granted.
 * - `require`: as a route requirement. Both reserved names are allowed.
 * - `default` / `exclude`: a default grant to everyone signed in, or a role's
 *   exclusion. Neither reserved name may be used (making everyone an admin, or
 *   excluding `admin` or `authenticated`, is never right).
 */
export type PermissionUse = 'create' | 'delete' | 'grant' | 'require' | 'default' | 'exclude';

/** Throws AuthzError if `name` is not a valid permission name for `use`. */
export function checkPermissionName(name: unknown, use: PermissionUse): string {
  if (!isValidPermissionName(name)) {
    throw new AuthzError(
      'invalid_permission',
      `Permission names are lowercase "resource:action" or a single word, at most ${MAX_PERMISSION_LENGTH} characters.`,
    );
  }
  if (use === 'create' || use === 'delete') {
    if (isReservedPermission(name)) throw new AuthzError('reserved_permission', `"${name}" is reserved and cannot be ${use}d.`);
  } else if (use === 'default' || use === 'exclude') {
    if (isReservedPermission(name)) {
      throw new AuthzError(
        'reserved_permission',
        use === 'default' ? `"${name}" is reserved and cannot be granted to everyone.` : `"${name}" is reserved and cannot be excluded.`,
      );
    }
  } else if (use === 'grant' && name === AUTHENTICATED) {
    throw new AuthzError('reserved_permission', `"${AUTHENTICATED}" is held by every signed-in user and cannot be granted.`);
  }
  return name;
}

// ------------------------------------------------------------ evaluation

export type RoleGrants = ReadonlyMap<string, ReadonlySet<string>>;

/** Default grants and role exclusions (docs/design/equipment.md §2). */
export interface PermissionRules {
  /** Granted to every signed-in user (DEFAULTS/PERM#<name>). */
  defaults?: Iterable<string>;
  /** Role -> permissions its members never hold (ROLE#<role>/EXCL#<name>). */
  exclusions?: RoleGrants;
}

/** Where a held permission comes from. */
export type PermissionSource =
  | { kind: 'implicit' }
  | { kind: 'default' }
  | { kind: 'direct' }
  | { kind: 'role'; role: string };

/** One permission a user would hold, why, and the roles that exclude it (empty if it is held). */
export interface PermissionExplanation {
  name: string;
  sources: PermissionSource[];
  excludedBy: string[];
}

/**
 * Every permission the caller would hold, with its sources, and the roles
 * (among `groups`) that exclude it. Reserved names are never default-granted
 * nor excluded, whatever the data says (the admin API refuses both; this keeps
 * a stray item from making everyone an admin or locking admins out).
 */
export function explainPermissions(
  direct: Iterable<string>,
  groups: Iterable<string>,
  roleGrants: RoleGrants,
  rules: PermissionRules = {},
): PermissionExplanation[] {
  const sources = new Map<string, PermissionSource[]>([[AUTHENTICATED, [{ kind: 'implicit' }]]]);
  const add = (name: string, source: PermissionSource) => {
    const list = sources.get(name);
    if (list) list.push(source);
    else sources.set(name, [source]);
  };
  for (const p of rules.defaults ?? []) if (!isReservedPermission(p)) add(p, { kind: 'default' });
  for (const p of direct) add(p, { kind: 'direct' });
  const roles = [...new Set(groups)].sort();
  for (const g of roles) for (const p of roleGrants.get(g) ?? []) add(p, { kind: 'role', role: g });
  const excludedBy = new Map<string, string[]>();
  for (const g of roles) {
    for (const p of rules.exclusions?.get(g) ?? []) {
      if (isReservedPermission(p)) continue;
      const list = excludedBy.get(p);
      if (list) list.push(g);
      else excludedBy.set(p, [g]);
    }
  }
  return [...sources]
    .map(([name, from]) => ({ name, sources: from, excludedBy: excludedBy.get(name) ?? [] }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * ({`authenticated`} ∪ defaults ∪ direct grants ∪ the grants of every role (Cognito
 * group) the caller is in) − the exclusions of those roles. An exclusion beats
 * every grant, direct grants included.
 */
export function effectivePermissions(
  direct: Iterable<string>,
  groups: Iterable<string>,
  roleGrants: RoleGrants,
  rules: PermissionRules = {},
): Set<string> {
  return new Set(
    explainPermissions(direct, groups, roleGrants, rules)
      .filter((p) => p.excludedBy.length === 0)
      .map((p) => p.name),
  );
}

/** True for every route under /api/admin (route keys look like "GET /api/admin/users/{sub}"). */
export function isAdminRoute(routeKey: string): boolean {
  const path = routeKey.slice(routeKey.indexOf(' ') + 1);
  return path === '/api/admin' || path.startsWith('/api/admin/');
}

/**
 * Whether a caller with `effective` permissions may call `routeKey`.
 * - Fail closed: no requirement (unmapped route) denies everyone.
 * - Every listed permission is required.
 * - Admin floor: /api/admin/* also requires `admin`, whatever the mapping says.
 */
export function isAllowed(routeKey: string, required: readonly string[] | undefined, effective: ReadonlySet<string>): boolean {
  if (!required || required.length === 0) return false;
  const needed = new Set(required);
  if (isAdminRoute(routeKey)) needed.add(ADMIN);
  for (const p of needed) if (!effective.has(p)) return false;
  return true;
}

// ------------------------------------------------------------ cached reads

export interface AuthzSnapshot {
  version: number;
  /** Route key -> required permissions. */
  routes: ReadonlyMap<string, readonly string[]>;
  /** Role (Cognito group) -> granted permissions. */
  roleGrants: RoleGrants;
  /** Permissions granted to every signed-in user. */
  defaults: ReadonlySet<string>;
  /** Role (Cognito group) -> permissions its members never hold. */
  exclusions: RoleGrants;
  /** Stored states of the flags the store was asked to read (FLAG#<name>); absent means off. */
  flags: FlagStates;
}

export interface AuthzUser {
  /** Direct grants. */
  permissions: string[];
  /** Epoch seconds; tokens issued before this are rejected. */
  tokensValidAfter?: number;
}

export interface AuditEntry {
  /** Who made the change: a Cognito sub, never an email or name. */
  actorSub: string;
  /** e.g. "role.permissions.set". */
  action: string;
  /** What changed, e.g. "ROLE#observers" or "ROUTE#GET /api/profile". */
  target: string;
  /** Set when the target is a user: their sub (indexed for erasure). */
  targetSub?: string;
  before?: unknown;
  after?: unknown;
  /**
   * Written before a change that cannot be undone (a global sign-out): the
   * entry is stored with status "pending" and completed by completeAudit
   * (docs/design/authorization.md §12).
   */
  pending?: boolean;
}

/** The key of an audit entry, as writeWithAudit returns it. */
export interface AuditKey {
  pk: string;
  sk: string;
}

export type TransactItem = NonNullable<TransactWriteCommandInput['TransactItems']>[number];

export interface AuthzStoreOptions {
  db: DocClient;
  table: string;
  /** Milliseconds; defaults to Date.now. */
  clock?: () => number;
  /** How often the cached version is checked. Default 10 s. */
  checkIntervalMs?: number;
  /** Error log; must not log tokens or profile data. Defaults to console.error. */
  logError?: (message: string, err: unknown) => void;
  /**
   * Flags whose FLAG# states the snapshot carries: the declared ones (FLAG_NAMES).
   * Read by key, so a stale state of an undeclared flag is never loaded. Default none.
   */
  flagNames?: readonly string[];
  /**
   * `flags` loads only CONFIG/VERSION and the flag states (routes and role grants
   * stay empty): for functions with flagged public routes, whose IAM allows nothing more.
   */
  load?: 'all' | 'flags';
}

// DynamoDB allows 100 items in one transaction; two go to the audit entry and the version bump.
const MAX_TRANSACT_ITEMS = 100;

/**
 * The Put of one audit entry (AUDIT#<yyyy-mm> / <iso>#<id>), for a transaction
 * of the caller's. writeWithAudit adds it next to the authorization change and
 * the version bump; a function whose changes are not authorization data (the
 * Inbox) puts it next to its own items, without touching CONFIG/VERSION.
 */
export function auditPut(table: string, entry: AuditEntry, nowMs: number): TransactItem {
  if (!entry.actorSub) throw new AuthzError('invalid_audit', 'An audit entry needs the actor sub.');
  if (!entry.action || !entry.target) throw new AuthzError('invalid_audit', 'An audit entry needs an action and a target.');
  const at = new Date(nowMs).toISOString();
  const audit: Record<string, unknown> = {
    pk: `AUDIT#${at.slice(0, 7)}`,
    sk: `${at}#${randomUUID()}`,
    at,
    actorSub: entry.actorSub,
    action: entry.action,
    target: entry.target,
  };
  // Omit absent fields: targetSub feeds a sparse index, and the document
  // client rejects undefined values.
  if (entry.targetSub) audit.targetSub = entry.targetSub;
  if (entry.before !== undefined) audit.before = entry.before;
  if (entry.after !== undefined) audit.after = entry.after;
  if (entry.pending) audit.status = 'pending';
  return { Put: { TableName: table, Item: audit, ConditionExpression: 'attribute_not_exists(pk)' } };
}

export class AuthzStore {
  readonly #db: DocClient;
  readonly #table: string;
  readonly #clock: () => number;
  readonly #interval: number;
  readonly #logError: (message: string, err: unknown) => void;
  readonly #flagNames: readonly string[];
  readonly #flagsOnly: boolean;
  #snapshot: AuthzSnapshot | undefined;
  #checkedAt = -Infinity;
  // GSI reads are eventually consistent, so the reload right after a version
  // change may miss part of that change. One more reload at the next check
  // picks it up.
  #confirm = false;
  #inflight: Promise<void> | undefined;

  constructor(opts: AuthzStoreOptions) {
    this.#db = opts.db;
    this.#table = opts.table;
    this.#clock = opts.clock ?? Date.now;
    this.#interval = opts.checkIntervalMs ?? 10_000;
    this.#logError = opts.logError ?? ((message, err) => console.error(message, err));
    this.#flagNames = [...(opts.flagNames ?? [])];
    this.#flagsOnly = opts.load === 'flags';
  }

  /**
   * Route requirements and role grants. Checks CONFIG/VERSION at most once per
   * interval and reloads only when it changed. A failed check or reload keeps
   * the last good data; undefined means nothing has loaded yet (deny).
   */
  async snapshot(): Promise<AuthzSnapshot | undefined> {
    // Until something has loaded, every call tries again.
    if (this.#snapshot && this.#clock() - this.#checkedAt < this.#interval) return this.#snapshot;
    this.#inflight ??= this.#refresh().finally(() => {
      this.#inflight = undefined;
    });
    await this.#inflight;
    return this.#snapshot;
  }

  /** The decision for one request, from the cached data. */
  async authorize(routeKey: string, direct: Iterable<string>, groups: Iterable<string>): Promise<boolean> {
    const snap = await this.snapshot();
    if (!snap) return false;
    return isAllowed(routeKey, snap.routes.get(routeKey), effectivePermissions(direct, groups, snap.roleGrants, snap));
  }

  async #refresh(): Promise<void> {
    this.#checkedAt = this.#clock();
    try {
      const version = await this.#readVersion();
      if (this.#snapshot && version === this.#snapshot.version && !this.#confirm) return;
      const changed = this.#snapshot !== undefined && version !== this.#snapshot.version;
      const empty = { roleGrants: new Map<string, Set<string>>(), exclusions: new Map<string, Set<string>>() };
      const [routes, { roleGrants, exclusions }, defaults, flags] = await Promise.all([
        this.#flagsOnly ? new Map<string, readonly string[]>() : this.#loadRoutes(),
        this.#flagsOnly ? empty : this.#loadRoleRules(),
        this.#flagsOnly ? new Set<string>() : this.#loadDefaults(),
        this.#loadFlags(),
      ]);
      this.#snapshot = { version, routes, roleGrants, defaults, exclusions, flags };
      this.#confirm = changed;
    } catch (err) {
      this.#logError(
        this.#snapshot ? 'authz: reload failed; keeping the last loaded data' : 'authz: load failed; denying until it succeeds',
        err,
      );
    }
  }

  async #readVersion(): Promise<number> {
    const { Item } = await this.#db.send(
      new GetCommand({ TableName: this.#table, Key: { pk: 'CONFIG', sk: 'VERSION' }, ConsistentRead: true }),
    );
    const v = Item?.version;
    return typeof v === 'number' ? v : 0;
  }

  // One consistent GetItem per declared flag (there are few): the GSI does not
  // project `state`, and reading by key skips stale states of undeclared flags.
  async #loadFlags(): Promise<Map<string, FlagState>> {
    const flags = new Map<string, FlagState>();
    const items = await Promise.all(
      this.#flagNames.map((name) =>
        this.#db
          .send(new GetCommand({ TableName: this.#table, Key: { pk: `FLAG#${name}`, sk: 'META' }, ConsistentRead: true }))
          .then(({ Item }) => ({ name, Item })),
      ),
    );
    for (const { name, Item } of items) if (Item) flags.set(name, parseFlagState(Item));
    return flags;
  }

  async #queryAll(input: Omit<QueryCommandInput, 'TableName' | 'ExclusiveStartKey'>): Promise<Record<string, unknown>[]> {
    const items: Record<string, unknown>[] = [];
    let start: Record<string, unknown> | undefined;
    do {
      const page = await this.#db.send(new QueryCommand({ ...input, TableName: this.#table, ExclusiveStartKey: start }));
      items.push(...(page.Items ?? []));
      start = page.LastEvaluatedKey;
    } while (start);
    return items;
  }

  // META items in by-perm whose pk starts with `prefix` (ROUTE# or PERM#).
  #metaItems(prefix: string) {
    return this.#queryAll({
      IndexName: 'by-perm',
      KeyConditionExpression: 'sk = :meta AND begins_with(pk, :prefix)',
      ExpressionAttributeValues: { ':meta': 'META', ':prefix': prefix },
    });
  }

  async #loadRoutes(): Promise<Map<string, readonly string[]>> {
    const routes = new Map<string, readonly string[]>();
    for (const item of await this.#metaItems('ROUTE#')) {
      const perms = item.permissions;
      // The document client returns string sets as Set; tolerate lists.
      const list = perms instanceof Set ? [...perms] : Array.isArray(perms) ? perms : [];
      routes.set(String(item.pk).slice('ROUTE#'.length), list.filter((p): p is string => typeof p === 'string').sort());
    }
    return routes;
  }

  // Role grants and exclusions live in one partition per role; the by-perm
  // index lists them per permission, so this is two queries per existing
  // permission. A grant of a permission with no PERM# item is not seen, which
  // can only deny; neither is an exclusion of one, but retiring a permission is
  // refused while it is excluded anywhere (exclusions count in `uses`).
  async #loadRoleRules(): Promise<{ roleGrants: Map<string, Set<string>>; exclusions: Map<string, Set<string>> }> {
    const names = (await this.#metaItems('PERM#')).map((i) => String(i.pk).slice('PERM#'.length));
    const byRole = async (prefix: 'PERM#' | 'EXCL#') => {
      const map = new Map<string, Set<string>>();
      const perPerm = await Promise.all(
        names.map((name) =>
          this.#queryAll({
            IndexName: 'by-perm',
            KeyConditionExpression: 'sk = :perm AND begins_with(pk, :role)',
            ExpressionAttributeValues: { ':perm': `${prefix}${name}`, ':role': 'ROLE#' },
          }).then((items) => ({ name, items })),
        ),
      );
      for (const { name, items } of perPerm) {
        for (const item of items) {
          const role = String(item.pk).slice('ROLE#'.length);
          let set = map.get(role);
          if (!set) map.set(role, (set = new Set()));
          set.add(name);
        }
      }
      return map;
    };
    const [roleGrants, exclusions] = await Promise.all([byRole('PERM#'), byRole('EXCL#')]);
    return { roleGrants, exclusions };
  }

  /** The default grants: one strongly consistent Query of the DEFAULTS partition. */
  async #loadDefaults(): Promise<Set<string>> {
    const items = await this.#queryAll({
      KeyConditionExpression: 'pk = :pk AND begins_with(sk, :perm)',
      ExpressionAttributeValues: { ':pk': DEFAULTS, ':perm': 'PERM#' },
      ConsistentRead: true,
    });
    return new Set(items.map((i) => String(i.sk).slice('PERM#'.length)));
  }

  /** A user's direct grants and tokensValidAfter, in one Query of USER#<sub>. */
  async loadUser(sub: string): Promise<AuthzUser> {
    if (!sub) throw new AuthzError('invalid_sub', 'A user sub is required.');
    const items = await this.#queryAll({
      KeyConditionExpression: 'pk = :pk',
      ExpressionAttributeValues: { ':pk': `USER#${sub}` },
      ConsistentRead: true,
    });
    const user: AuthzUser = { permissions: [] };
    for (const item of items) {
      const sk = String(item.sk);
      if (sk === 'META') {
        if (typeof item.tokensValidAfter === 'number') user.tokensValidAfter = item.tokensValidAfter;
      } else if (sk.startsWith('PERM#')) {
        user.permissions.push(sk.slice('PERM#'.length));
      }
    }
    return user;
  }

  /**
   * Applies `items`, writes the audit entry, and increments CONFIG/VERSION, all
   * in one TransactWriteItems: no change goes unrecorded or unnoticed by the
   * authorizer's cache. Returns the entry's key.
   */
  async writeWithAudit(items: readonly TransactItem[], entry: AuditEntry): Promise<AuditKey> {
    if (!entry.actorSub) throw new AuthzError('invalid_audit', 'An audit entry needs the actor sub.');
    if (!entry.action || !entry.target) throw new AuthzError('invalid_audit', 'An audit entry needs an action and a target.');
    if (items.length + 2 > MAX_TRANSACT_ITEMS) {
      throw new AuthzError('too_many_changes', `At most ${MAX_TRANSACT_ITEMS - 2} changes fit in one audited write.`);
    }
    const put = auditPut(this.#table, entry, this.#clock());
    await this.#db.send(new TransactWriteCommand({ TransactItems: [...items, put, this.#versionBump()] }));
    const audit = put.Put!.Item as Record<string, unknown>;
    return { pk: String(audit.pk), sk: String(audit.sk) };
  }

  /**
   * Completes a pending audit entry: sets its status to `done` (or `failed` when
   * the change it announced did not happen) together with `items`, in one
   * transaction. Conditional on the entry still being pending, so an entry is
   * completed once. CONFIG/VERSION is bumped only when `items` change data.
   */
  async completeAudit(key: AuditKey, outcome: 'done' | 'failed', items: readonly TransactItem[] = []): Promise<void> {
    if (items.length + 2 > MAX_TRANSACT_ITEMS) {
      throw new AuthzError('too_many_changes', `At most ${MAX_TRANSACT_ITEMS - 2} changes fit in one audited write.`);
    }
    await this.#db.send(
      new TransactWriteCommand({
        TransactItems: [
          ...items,
          {
            Update: {
              TableName: this.#table,
              Key: { pk: key.pk, sk: key.sk },
              UpdateExpression: 'SET #s = :outcome, completedAt = :at',
              ConditionExpression: '#s = :pending',
              ExpressionAttributeNames: { '#s': 'status' },
              ExpressionAttributeValues: { ':outcome': outcome, ':at': new Date(this.#clock()).toISOString(), ':pending': 'pending' },
            },
          },
          ...(items.length ? [this.#versionBump()] : []),
        ],
      }),
    );
  }

  #versionBump(): TransactItem {
    return {
      Update: {
        TableName: this.#table,
        Key: { pk: 'CONFIG', sk: 'VERSION' },
        UpdateExpression: 'ADD #v :one',
        ExpressionAttributeNames: { '#v': 'version' },
        ExpressionAttributeValues: { ':one': 1 },
      },
    };
  }
}
