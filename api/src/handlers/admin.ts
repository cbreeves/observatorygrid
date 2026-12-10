// Admin API (docs/design/authorization.md §3, §5, §9): permissions, roles
// (Cognito groups) and their permissions, route requirements, and the audit
// log, users (search, detail, role membership, direct grants, revoke, sign
// out everywhere), default grants and role exclusions (docs/design/equipment.md §2),
// and feature flag states (docs/design/feature-flags.md §6).
// Every route requires `admin` in code, on top of the
// authorizer, and every change goes through writeWithAudit (the change, its
// audit entry and the CONFIG/VERSION bump in one transaction). A change made in
// Cognito first is audited or undone (lib/audit-guard.ts, authorization.md §12).
import type { APIGatewayProxyEventV2 } from 'aws-lambda';
import { ApiGatewayV2Client, GetRoutesCommand } from '@aws-sdk/client-apigatewayv2';
import {
  AdminAddUserToGroupCommand,
  AdminGetUserCommand,
  AdminListGroupsForUserCommand,
  AdminRemoveUserFromGroupCommand,
  AdminUserGlobalSignOutCommand,
  CognitoIdentityProviderClient,
  CreateGroupCommand,
  DeleteGroupCommand,
  GetGroupCommand,
  ListGroupsCommand,
  ListUsersCommand,
  ListUsersInGroupCommand,
  UpdateGroupCommand,
} from '@aws-sdk/client-cognito-identity-provider';
import { DeleteCommand, GetCommand, QueryCommand, type QueryCommandInput, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import {
  ADMIN,
  type AuditKey,
  AUTHENTICATED,
  AuthzError,
  AuthzStore,
  checkPermissionName,
  DEFAULTS,
  type DocClient,
  effectivePermissions,
  explainPermissions,
  isAdminRoute,
  isReservedPermission,
  type TransactItem,
} from '../lib/authz.ts';
import { auditOrUndo, retried, type Sleep, sleep, undoAll, UndoFailed } from '../lib/audit-guard.ts';
import { config } from '../lib/config.ts';
import {
  FLAG_NAMES,
  FLAGS,
  type FlagDeclaration,
  type FlagName,
  type FlagStateName,
  isDeclaredFlag,
  parseFlagState,
  PRECONDITIONS,
  type PreconditionName,
} from '../lib/flags.ts';
import { HttpError, json, type Result } from '../lib/http.ts';
import { api, type Principal, type Routes } from '../lib/middleware.ts';
import { ddb, deleteAllSessions } from '../lib/sessions.ts';

/** Anything with the SDK's `send`; stubbed in tests. */
export interface Sender {
  send(command: unknown): Promise<unknown>;
}

export interface AdminDeps {
  db: DocClient;
  table: string;
  store: Pick<AuthzStore, 'writeWithAudit' | 'completeAudit'>;
  cognito: Sender;
  userPoolId: string;
  apigw: Sender;
  apiId: string;
  /** Deletes every server-side session of a user (auth table); deleteAllSessions in production. */
  deleteSessions: (sub: string) => Promise<void>;
  /** Milliseconds; Date.now in production. */
  clock: () => number;
  /** Environment for flag preconditions (`everyoneRequires`); process.env in production. */
  env: Readonly<Record<string, string | undefined>>;
  /** Waits between retries of an audited write; setTimeout in production. */
  wait: Sleep;
}

type Item = Record<string, unknown>;

/** Where a permission is used (listed through the eventually consistent by-perm index). */
interface Uses {
  roles: string[];
  users: string[];
  routes: string[];
  /** Granted to everyone signed in (DEFAULTS). */
  everyone: boolean;
  /** Roles that exclude it. */
  excludedBy: string[];
}

const usesListed = (u: Uses) => u.roles.length + u.users.length + u.routes.length + u.excludedBy.length + (u.everyone ? 1 : 0);

const MAX_DESCRIPTION = 500;
const MAX_PERMISSIONS = 50;
const ROLE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
// "$default", or METHOD and a path ("ANY /api/{proxy+}").
const ROUTE_KEY = /^(\$default|(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|ANY) \/[\x21-\x7e]{0,255})$/;
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const AUDIT_PAGE_DEFAULT = 50;
const AUDIT_PAGE_MAX = 100;
const MAX_ROLES = 50;
const SEARCH_LIMIT = 20;
// Cognito subs are UUIDs; anything else is refused before it reaches a ListUsers filter.
const SUB = /^[0-9A-Za-z-]{1,64}$/;
// An email prefix for a ListUsers filter: no quotes, backslashes or control characters.
const EMAIL_PREFIX = /^[^"\\\x00-\x1f\x7f]{1,100}$/;
// Flag names as declared in lib/flags.ts (lowercase words joined by "-").
const FLAG_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;
const FLAG_STATES: readonly FlagStateName[] = ['off', 'roles', 'everyone'];
/**
 * A role deletion marker older than this is left over from a deletion that
 * crashed: the next deletion may take it over, and adds proceed
 * (docs/design/authorization.md §5). A deletion takes seconds (Lambda timeout 15 s).
 */
export const ROLE_DELETING_STALE_MS = 5 * 60_000;

// ------------------------------------------------------------ helpers

function bad(code: string, message: string): never {
  throw new HttpError(400, code, message);
}

function description(body: Record<string, unknown>): string {
  const value = body.description;
  if (typeof value !== 'string' || !value.trim() || value.length > MAX_DESCRIPTION) {
    bad('invalid_description', `A description of 1 to ${MAX_DESCRIPTION} characters is required.`);
  }
  return value.trim();
}

function pathParam(event: APIGatewayProxyEventV2, name: string): string {
  const raw = event.pathParameters?.[name];
  if (!raw) bad('invalid_' + name, `A ${name} is required.`);
  // API Gateway may hand over the segment still percent-encoded (route keys
  // contain a space and slashes). Names never contain "%", so decoding twice
  // is harmless.
  try {
    return decodeURIComponent(raw);
  } catch {
    bad('invalid_' + name, `The ${name} is not correctly encoded.`);
  }
}

function roleName(event: APIGatewayProxyEventV2): string {
  const name = pathParam(event, 'role');
  if (!ROLE_NAME.test(name)) bad('invalid_role', 'Role names are 1 to 128 letters, digits, ".", "_" or "-".');
  return name;
}

/** A list of distinct permission names, each valid for `use`. */
function permissionList(body: Record<string, unknown>, use: 'grant' | 'require' | 'default' | 'exclude'): string[] {
  const value = body.permissions;
  if (!Array.isArray(value)) bad('invalid_permissions', 'permissions must be a list of permission names.');
  if (value.length > MAX_PERMISSIONS) bad('invalid_permissions', `At most ${MAX_PERMISSIONS} permissions.`);
  const names = new Set<string>();
  for (const p of value) names.add(checkPermissionName(p, use));
  return [...names].sort();
}

const asList = (value: unknown): string[] =>
  (value instanceof Set ? [...value] : Array.isArray(value) ? value : []).filter((p): p is string => typeof p === 'string').sort();

const errName = (err: unknown) => (err instanceof Error ? err.name : '');

/** Validation errors of the audited write are not worth retrying. */
const retryable = (err: unknown) => !(err instanceof AuthzError);

/** Turns library and AWS errors into HTTP errors; everything else stays a 500. */
export function mapError(err: unknown): unknown {
  if (err instanceof AuthzError) return new HttpError(400, err.code, err.message);
  switch (errName(err)) {
    case 'TransactionCanceledException':
    case 'ConditionalCheckFailedException':
      return new HttpError(409, 'conflict', 'The data changed while saving. Reload and try again.');
    case 'ResourceNotFoundException':
    case 'UserNotFoundException':
      return new HttpError(404, 'not_found', 'Not found.');
    case 'GroupExistsException':
      return new HttpError(409, 'exists', 'A role with that name already exists.');
    default:
      return err;
  }
}

// ------------------------------------------------------------ data access

class Admin {
  readonly #d: AdminDeps;
  constructor(deps: AdminDeps) {
    this.#d = deps;
  }

  get deps() {
    return this.#d;
  }

  async queryAll(input: Omit<QueryCommandInput, 'TableName' | 'ExclusiveStartKey'>): Promise<Item[]> {
    const items: Item[] = [];
    let start: Item | undefined;
    do {
      const page = (await this.#d.db.send(
        new QueryCommand({ ...input, TableName: this.#d.table, ExclusiveStartKey: start }),
      )) as { Items?: Item[]; LastEvaluatedKey?: Item };
      items.push(...(page.Items ?? []));
      start = page.LastEvaluatedKey;
    } while (start);
    return items;
  }

  async get(pk: string, sk: string): Promise<Item | undefined> {
    const out = (await this.#d.db.send(
      new GetCommand({ TableName: this.#d.table, Key: { pk, sk }, ConsistentRead: true }),
    )) as { Item?: Item };
    return out.Item;
  }

  /** Every permission's name (PERM# META items, through by-perm). */
  async permissionNames(): Promise<string[]> {
    const items = await this.queryAll({
      IndexName: 'by-perm',
      KeyConditionExpression: 'sk = :meta AND begins_with(pk, :prefix)',
      ExpressionAttributeValues: { ':meta': 'META', ':prefix': 'PERM#' },
    });
    return items.map((i) => String(i.pk).slice('PERM#'.length)).sort();
  }

  /** Route key -> required permissions, for every stored requirement. */
  async requirements(): Promise<Map<string, string[]>> {
    const items = await this.queryAll({
      IndexName: 'by-perm',
      KeyConditionExpression: 'sk = :meta AND begins_with(pk, :prefix)',
      ExpressionAttributeValues: { ':meta': 'META', ':prefix': 'ROUTE#' },
    });
    return new Map(items.map((i) => [String(i.pk).slice('ROUTE#'.length), asList(i.permissions)]));
  }

  /**
   * Where a permission is used: granted to roles and users and to everyone (by-perm),
   * excluded by roles (by-perm), and required by routes.
   */
  async uses(name: string, requirements?: Map<string, string[]>): Promise<Uses> {
    const [grants, exclusions, reqs] = await Promise.all([
      this.queryAll({ IndexName: 'by-perm', KeyConditionExpression: 'sk = :perm', ExpressionAttributeValues: { ':perm': `PERM#${name}` } }),
      this.queryAll({
        IndexName: 'by-perm',
        KeyConditionExpression: 'sk = :excl AND begins_with(pk, :role)',
        ExpressionAttributeValues: { ':excl': `EXCL#${name}`, ':role': 'ROLE#' },
      }),
      requirements ?? this.requirements(),
    ]);
    const uses: Uses = { roles: [], users: [], routes: [], everyone: false, excludedBy: [] };
    for (const g of grants) {
      const pk = String(g.pk);
      if (pk.startsWith('ROLE#')) uses.roles.push(pk.slice('ROLE#'.length));
      else if (pk.startsWith('USER#')) uses.users.push(pk.slice('USER#'.length));
      else if (pk === DEFAULTS) uses.everyone = true;
    }
    for (const e of exclusions) uses.excludedBy.push(String(e.pk).slice('ROLE#'.length));
    for (const [route, perms] of reqs) if (perms.includes(name)) uses.routes.push(route);
    uses.roles.sort();
    uses.users.sort();
    uses.routes.sort();
    uses.excludedBy.sort();
    return uses;
  }

  /** The default grants (DEFAULTS partition), read strongly consistently. */
  async defaults(): Promise<string[]> {
    const items = await this.queryAll({
      KeyConditionExpression: 'pk = :pk AND begins_with(sk, :perm)',
      ExpressionAttributeValues: { ':pk': DEFAULTS, ':perm': 'PERM#' },
      ConsistentRead: true,
    });
    return items.map((i) => String(i.sk).slice('PERM#'.length)).sort();
  }

  /** The permissions a role excludes (its EXCL# items). */
  async roleExclusions(role: string): Promise<string[]> {
    const items = await this.queryAll({
      KeyConditionExpression: 'pk = :pk AND begins_with(sk, :excl)',
      ExpressionAttributeValues: { ':pk': `ROLE#${role}`, ':excl': 'EXCL#' },
      ConsistentRead: true,
    });
    return items.map((i) => String(i.sk).slice('EXCL#'.length)).sort();
  }

  /** A role's granted permissions (its ROLE# partition). */
  async roleGrants(role: string): Promise<string[]> {
    const items = await this.queryAll({
      KeyConditionExpression: 'pk = :pk AND begins_with(sk, :perm)',
      ExpressionAttributeValues: { ':pk': `ROLE#${role}`, ':perm': 'PERM#' },
      ConsistentRead: true,
    });
    return items.map((i) => String(i.sk).slice('PERM#'.length)).sort();
  }

  /** Throws 400 unless every named permission exists (`authenticated` always does). */
  async assertPermissionsExist(names: readonly string[]): Promise<void> {
    const missing: string[] = [];
    await Promise.all(
      names.map(async (n) => {
        if (n !== AUTHENTICATED && !(await this.get(`PERM#${n}`, 'META'))) missing.push(n);
      }),
    );
    if (missing.length) {
      throw new HttpError(400, 'unknown_permission', `These permissions do not exist: ${missing.sort().join(', ')}.`);
    }
  }

  /**
   * Transaction items that keep each permission's use count (PERM#<name>/META
   * `uses`, docs/design/authorization.md §5) in step with a change: +1 per added
   * use, -1 per removed one. Each is conditional on the permission existing, so
   * a permission retired meanwhile cancels the transaction (this replaces a
   * plain ConditionCheck). A removed use of a permission that no longer exists
   * (a grant left behind before counting began) moves no count.
   */
  async useCounts(added: readonly string[], removed: readonly string[]): Promise<TransactItem[]> {
    const counted = (names: readonly string[]) => names.filter((n) => n !== AUTHENTICATED);
    const stillExisting = await Promise.all(
      counted(removed).map(async (n) => ((await this.get(`PERM#${n}`, 'META')) ? n : undefined)),
    );
    const update = (name: string, delta: 1 | -1): TransactItem => ({
      Update: {
        TableName: this.#d.table,
        Key: { pk: `PERM#${name}`, sk: 'META' },
        UpdateExpression: 'ADD #uses :delta',
        ConditionExpression: 'attribute_exists(pk)',
        ExpressionAttributeNames: { '#uses': 'uses' },
        ExpressionAttributeValues: { ':delta': delta },
      },
    });
    return [
      ...counted(added).map((n) => update(n, 1)),
      ...stillExisting.filter((n): n is string => n !== undefined).map((n) => update(n, -1)),
    ];
  }

  /** The time before which a role deletion marker is stale (ISO, like the marker). */
  staleBefore(): string {
    return new Date(this.#d.clock() - ROLE_DELETING_STALE_MS).toISOString();
  }

  /** True if the role is being deleted: a fresh marker on ROLE#<role>/META, read strongly consistently. */
  async roleDeleting(role: string): Promise<boolean> {
    const marker = (await this.get(`ROLE#${role}`, 'META'))?.deleting;
    return typeof marker === 'string' && marker >= this.staleBefore();
  }

  async group(role: string): Promise<{ name: string; description: string } | undefined> {
    try {
      const out = (await this.#d.cognito.send(new GetGroupCommand({ UserPoolId: this.#d.userPoolId, GroupName: role }))) as {
        Group?: { GroupName?: string; Description?: string };
      };
      return { name: out.Group?.GroupName ?? role, description: out.Group?.Description ?? '' };
    } catch (err) {
      if (errName(err) === 'ResourceNotFoundException') return undefined;
      throw err;
    }
  }

  async requireGroup(role: string) {
    const g = await this.group(role);
    if (!g) throw new HttpError(404, 'not_found', `There is no role "${role}".`);
    return g;
  }

  async groups(): Promise<{ name: string; description: string }[]> {
    const groups: { name: string; description: string }[] = [];
    let token: string | undefined;
    do {
      const out = (await this.#d.cognito.send(
        new ListGroupsCommand({ UserPoolId: this.#d.userPoolId, Limit: 60, NextToken: token }),
      )) as { Groups?: { GroupName?: string; Description?: string }[]; NextToken?: string };
      for (const g of out.Groups ?? []) if (g.GroupName) groups.push({ name: g.GroupName, description: g.Description ?? '' });
      token = out.NextToken;
    } while (token);
    return groups.sort((a, b) => a.name.localeCompare(b.name));
  }

  async hasMembers(role: string): Promise<boolean> {
    const out = (await this.#d.cognito.send(
      new ListUsersInGroupCommand({ UserPoolId: this.#d.userPoolId, GroupName: role, Limit: 1 }),
    )) as { Users?: unknown[] };
    return (out.Users?.length ?? 0) > 0;
  }

  /** How many users hold the role (all pages of ListUsersInGroup). */
  async memberCount(role: string): Promise<number> {
    let count = 0;
    let token: string | undefined;
    do {
      const out = (await this.#d.cognito.send(
        new ListUsersInGroupCommand({ UserPoolId: this.#d.userPoolId, GroupName: role, Limit: 60, NextToken: token }),
      )) as { Users?: unknown[]; NextToken?: string };
      count += out.Users?.length ?? 0;
      token = out.NextToken;
    } while (token);
    return count;
  }

  /** Every user in the role (all pages of ListUsersInGroup). */
  async members(role: string): Promise<CognitoUser[]> {
    const users: CognitoUser[] = [];
    let token: string | undefined;
    do {
      const out = (await this.#d.cognito.send(
        new ListUsersInGroupCommand({ UserPoolId: this.#d.userPoolId, GroupName: role, Limit: 60, NextToken: token }),
      )) as { Users?: CognitoUser[]; NextToken?: string };
      users.push(...(out.Users ?? []));
      token = out.NextToken;
    } while (token);
    return users;
  }

  /** The API's deployed routes, from API Gateway. */
  async apiRoutes(): Promise<{ routeKey: string; authorizer: boolean }[]> {
    const routes: { routeKey: string; authorizer: boolean }[] = [];
    let token: string | undefined;
    do {
      const out = (await this.#d.apigw.send(new GetRoutesCommand({ ApiId: this.#d.apiId, MaxResults: '100', NextToken: token }))) as {
        Items?: { RouteKey?: string; AuthorizationType?: string; AuthorizerId?: string }[];
        NextToken?: string;
      };
      for (const r of out.Items ?? []) {
        if (r.RouteKey) routes.push({ routeKey: r.RouteKey, authorizer: r.AuthorizationType === 'CUSTOM' && !!r.AuthorizerId });
      }
      token = out.NextToken;
    } while (token);
    return routes.sort((a, b) => a.routeKey.localeCompare(b.routeKey));
  }

  now(): string {
    return new Date(this.#d.clock()).toISOString();
  }
}

// ------------------------------------------------------------ permissions

async function listPermissions(a: Admin): Promise<Result> {
  const [names, reqs] = await Promise.all([a.permissionNames(), a.requirements()]);
  const permissions = await Promise.all(
    names.map(async (name) => {
      const [item, uses] = await Promise.all([a.get(`PERM#${name}`, 'META'), a.uses(name, reqs)]);
      return {
        name,
        description: typeof item?.description === 'string' ? item.description : '',
        createdAt: item?.createdAt ?? null,
        reserved: isReservedPermission(name),
        usage: {
          roles: uses.roles.length,
          users: uses.users.length,
          routes: uses.routes.length,
          everyone: uses.everyone,
          exclusions: uses.excludedBy.length,
        },
      };
    }),
  );
  // `authenticated` is implicit (no item); listed so routes can be mapped to it.
  const authRoutes = [...reqs.values()].filter((p) => p.includes(AUTHENTICATED)).length;
  permissions.push({
    name: AUTHENTICATED,
    description: 'Held by every signed-in user.',
    createdAt: null,
    reserved: true,
    usage: { roles: 0, users: 0, routes: authRoutes, everyone: false, exclusions: 0 },
  });
  permissions.sort((x, y) => x.name.localeCompare(y.name));
  return json(200, { permissions });
}

async function createPermission(a: Admin, principal: Principal, body: Record<string, unknown>): Promise<Result> {
  const name = checkPermissionName(body.name, 'create');
  const desc = description(body);
  const { table, store } = a.deps;
  const item = { pk: `PERM#${name}`, sk: 'META', description: desc, createdAt: a.now(), createdBy: principal.sub, uses: 0 };
  if (await a.get(item.pk, 'META')) throw new HttpError(409, 'exists', `The permission "${name}" already exists.`);
  await store.writeWithAudit(
    [{ Put: { TableName: table, Item: item, ConditionExpression: 'attribute_not_exists(pk)' } }],
    { actorSub: principal.sub, action: 'permission.create', target: item.pk, after: { description: desc } },
  );
  return json(201, { name, description: desc });
}

async function describePermission(a: Admin, principal: Principal, event: APIGatewayProxyEventV2, body: Record<string, unknown>): Promise<Result> {
  const name = pathParam(event, 'name');
  if (name === AUTHENTICATED) throw new HttpError(400, 'reserved_permission', `"${AUTHENTICATED}" is implicit and has no description to edit.`);
  checkPermissionName(name, 'grant');
  const desc = description(body);
  const current = await a.get(`PERM#${name}`, 'META');
  if (!current) throw new HttpError(404, 'not_found', `There is no permission "${name}".`);
  const { table, store } = a.deps;
  await store.writeWithAudit(
    [
      {
        Update: {
          TableName: table,
          Key: { pk: `PERM#${name}`, sk: 'META' },
          UpdateExpression: 'SET #d = :d, updatedAt = :at, updatedBy = :by',
          ConditionExpression: 'attribute_exists(pk)',
          ExpressionAttributeNames: { '#d': 'description' },
          ExpressionAttributeValues: { ':d': desc, ':at': a.now(), ':by': principal.sub },
        },
      },
    ],
    { actorSub: principal.sub, action: 'permission.describe', target: `PERM#${name}`, before: { description: current.description }, after: { description: desc } },
  );
  return json(200, { name, description: desc });
}

/** The count of a permission's uses, if it has one (not before the back-fill, §5). */
const useCount = (item: Item | undefined): number | undefined => (typeof item?.uses === 'number' ? item.uses : undefined);

async function retirePermission(a: Admin, principal: Principal, event: APIGatewayProxyEventV2): Promise<Result> {
  const name = checkPermissionName(pathParam(event, 'name'), 'delete');
  const current = await a.get(`PERM#${name}`, 'META');
  if (!current) throw new HttpError(404, 'not_found', `There is no permission "${name}".`);
  // Decided by the consistent `uses` count; the by-perm index (eventually
  // consistent) only lists the uses for the message. A permission counted
  // before the back-fill has no count and falls back to the index.
  const inUse = async (count: number | undefined) => {
    const uses = await a.uses(name);
    const listed = usesListed(uses);
    if (count === undefined ? listed === 0 : count === 0) return undefined;
    const message = listed
      ? `"${name}" is still in use. Remove these uses first.`
      : `"${name}" is still in use, by a change that is not listed yet. Reload and try again.`;
    return json(409, { error: 'in_use', message, uses, ...(count !== undefined ? { count } : {}) });
  };
  const refused = await inUse(useCount(current));
  if (refused) return refused;
  const { table, store } = a.deps;
  try {
    await store.writeWithAudit(
      [
        {
          Delete: {
            TableName: table,
            Key: { pk: `PERM#${name}`, sk: 'META' },
            // A use added since the read above cancels the retirement.
            ConditionExpression: 'attribute_exists(pk) AND (attribute_not_exists(#uses) OR #uses = :zero)',
            ExpressionAttributeNames: { '#uses': 'uses' },
            ExpressionAttributeValues: { ':zero': 0 },
          },
        },
      ],
      { actorSub: principal.sub, action: 'permission.retire', target: `PERM#${name}`, before: { description: current.description } },
    );
  } catch (err) {
    if (errName(err) !== 'TransactionCanceledException') throw err;
    const now = await a.get(`PERM#${name}`, 'META');
    const count = useCount(now);
    if (now && count !== undefined && count !== 0) return (await inUse(count))!;
    throw err;
  }
  return json(200, { name, retired: true });
}

// ------------------------------------------------------------ roles

/**
 * Cognito puts every federated user in a group named `<user pool id>_<Provider>`.
 * Those are not roles: never listed, edited or removed here. Returns the provider
 * name, or undefined for an ordinary role.
 */
export function providerOf(poolId: string, group: string): string | undefined {
  const prefix = `${poolId}_`;
  return group.startsWith(prefix) && group.length > prefix.length ? group.slice(prefix.length) : undefined;
}

function refuseProviderGroup(a: Admin, name: string): void {
  if (providerOf(a.deps.userPoolId, name) !== undefined) {
    throw new HttpError(400, 'provider_group', `"${name}" is a sign-in provider group managed by Cognito, not a role.`);
  }
}

async function listRoles(a: Admin): Promise<Result> {
  const groups = (await a.groups()).filter((g) => providerOf(a.deps.userPoolId, g.name) === undefined);
  const [roles, defaults] = await Promise.all([
    Promise.all(
      groups.map(async (g) => ({
        ...g,
        permissions: await a.roleGrants(g.name),
        exclusions: await a.roleExclusions(g.name),
        protected: g.name === ADMIN,
        memberCount: await a.memberCount(g.name),
      })),
    ),
    a.defaults(),
  ]);
  // Not a Cognito group: the default grants every signed-in user holds.
  return json(200, { roles, everyone: { permissions: defaults } });
}

async function createRole(a: Admin, principal: Principal, body: Record<string, unknown>): Promise<Result> {
  const name = body.name;
  if (typeof name !== 'string' || !ROLE_NAME.test(name)) bad('invalid_name', 'Role names are 1 to 128 letters, digits, ".", "_" or "-".');
  refuseProviderGroup(a, name);
  const desc = description(body);
  const { cognito, userPoolId, store } = a.deps;
  // Cognito holds the role; the audit entry records it once it exists, or the group is deleted again.
  await cognito.send(new CreateGroupCommand({ UserPoolId: userPoolId, GroupName: name, Description: desc }));
  await auditOrUndo({
    write: () => store.writeWithAudit([], { actorSub: principal.sub, action: 'role.create', target: `ROLE#${name}`, after: { description: desc } }),
    undo: () => undoAll([{ label: `delete role ${name}`, run: () => cognito.send(new DeleteGroupCommand({ UserPoolId: userPoolId, GroupName: name })) }]),
    wait: a.deps.wait,
    retryable,
    context: { action: 'role.create', role: name },
    manualFix: `The role "${name}" exists without an audit entry: delete it, then create it again.`,
  });
  return json(201, { name, description: desc, permissions: [] });
}

async function describeRole(a: Admin, principal: Principal, event: APIGatewayProxyEventV2, body: Record<string, unknown>): Promise<Result> {
  const role = roleName(event);
  refuseProviderGroup(a, role);
  const desc = description(body);
  const current = await a.requireGroup(role);
  const { cognito, userPoolId, store } = a.deps;
  await cognito.send(new UpdateGroupCommand({ UserPoolId: userPoolId, GroupName: role, Description: desc }));
  await auditOrUndo({
    write: () =>
      store.writeWithAudit([], {
        actorSub: principal.sub,
        action: 'role.describe',
        target: `ROLE#${role}`,
        before: { description: current.description },
        after: { description: desc },
      }),
    undo: () =>
      undoAll([
        {
          label: `restore the description of role ${role}`,
          run: () => cognito.send(new UpdateGroupCommand({ UserPoolId: userPoolId, GroupName: role, Description: current.description })),
        },
      ]),
    wait: a.deps.wait,
    retryable,
    context: { action: 'role.describe', role },
    manualFix: `Set the description of the role "${role}" back to: ${JSON.stringify(current.description)}.`,
  });
  return json(200, { name: role, description: desc });
}

async function deleteRole(a: Admin, principal: Principal, event: APIGatewayProxyEventV2): Promise<Result> {
  const role = roleName(event);
  refuseProviderGroup(a, role);
  if (role === ADMIN) throw new HttpError(409, 'protected', `The "${ADMIN}" role cannot be deleted.`);
  const current = await a.requireGroup(role);
  const hasMembers = () => new HttpError(409, 'has_members', `"${role}" still has members. Remove them from the role first.`);
  if (await a.hasMembers(role)) throw hasMembers();

  // The deletion marker (authorization.md §5): set before members are checked
  // again, so a member added meanwhile is either seen here (has_members) or
  // sees the marker after its own add and undoes it (setUserRoles). A stale
  // marker, left by a deletion that crashed, is taken over.
  const { db, table, store, cognito, userPoolId } = a.deps;
  const marker = { pk: `ROLE#${role}`, sk: 'META' };
  const at = a.now();
  try {
    await db.send(
      new UpdateCommand({
        TableName: table,
        Key: marker,
        UpdateExpression: 'SET #deleting = :at',
        ConditionExpression: 'attribute_not_exists(#deleting) OR #deleting < :stale',
        ExpressionAttributeNames: { '#deleting': 'deleting' },
        ExpressionAttributeValues: { ':at': at, ':stale': a.staleBefore() },
      }),
    );
  } catch (err) {
    if (errName(err) !== 'ConditionalCheckFailedException') throw err;
    throw new HttpError(409, 'role_deleting', `"${role}" is already being deleted. Reload in a moment.`);
  }
  // Removes our own marker only (not one that took over a stale one).
  const clearMarker = () =>
    db
      .send(
        new DeleteCommand({
          TableName: table,
          Key: marker,
          ConditionExpression: '#deleting = :at',
          ExpressionAttributeNames: { '#deleting': 'deleting' },
          ExpressionAttributeValues: { ':at': at },
        }),
      )
      .catch((err: unknown) => console.error('admin: role deletion marker not cleared; it goes stale', { role, error: errName(err) || 'Error' }));

  try {
    if (await a.hasMembers(role)) throw hasMembers();
    const [grants, exclusions] = await Promise.all([a.roleGrants(role), a.roleExclusions(role)]);
    // Grants and the audit entry go first: if deleting the group then fails, the
    // role is left with no permissions (fail closed), never a future group of the
    // same name inheriting old grants, and the group is never deleted unaudited.
    await store.writeWithAudit(
      [
        ...grants.map((p) => ({ Delete: { TableName: table, Key: { pk: `ROLE#${role}`, sk: `PERM#${p}` }, ConditionExpression: 'attribute_exists(pk)' } })),
        // Exclusions go too: a future group of the same name inherits nothing.
        ...exclusions.map((p) => ({ Delete: { TableName: table, Key: { pk: `ROLE#${role}`, sk: `EXCL#${p}` }, ConditionExpression: 'attribute_exists(pk)' } })),
        ...(await a.useCounts([], [...grants, ...exclusions])),
        // Still our marker: not taken over by another deletion.
        {
          ConditionCheck: {
            TableName: table,
            Key: marker,
            ConditionExpression: '#deleting = :at',
            ExpressionAttributeNames: { '#deleting': 'deleting' },
            ExpressionAttributeValues: { ':at': at },
          },
        },
      ],
      {
        actorSub: principal.sub,
        action: 'role.delete',
        target: `ROLE#${role}`,
        before: { description: current.description, permissions: grants, ...(exclusions.length ? { exclusions } : {}) },
      },
    );
    await cognito.send(new DeleteGroupCommand({ UserPoolId: userPoolId, GroupName: role }));
  } finally {
    await clearMarker();
  }
  return json(200, { name: role, deleted: true });
}

/** Cognito reports accounts that only sign in through a provider (no password, so no TOTP) as EXTERNAL_PROVIDER. */
const isSocialOnly = (status: string | null | undefined) => status === 'EXTERNAL_PROVIDER';

/** "Google" from the pool's `<pool>_Google` group, else from a `google_…` username. */
function providerLabel(poolId: string, username: string, groups: string[]): string {
  const fromGroup = groups.map((g) => providerOf(poolId, g)).find((p) => p !== undefined);
  if (fromGroup) return fromGroup;
  const prefix = /^([A-Za-z]+)_/.exec(username)?.[1];
  return prefix ? prefix.charAt(0).toUpperCase() + prefix.slice(1) : 'a social provider';
}

function socialOnlyAdmin(email: string | null, provider: string): HttpError {
  return new HttpError(
    409,
    'social_only_admin',
    `${email ?? 'This user'} signs in with ${provider} only and can't set up two-factor authentication, which admin requires.`,
  );
}

async function setRolePermissions(a: Admin, principal: Principal, event: APIGatewayProxyEventV2, body: Record<string, unknown>): Promise<Result> {
  const role = roleName(event);
  refuseProviderGroup(a, role);
  const wanted = permissionList(body, 'grant');
  if (role === ADMIN && !wanted.includes(ADMIN)) {
    throw new HttpError(409, 'admin_floor', `The "${ADMIN}" role must keep the "${ADMIN}" permission.`);
  }
  await a.requireGroup(role);
  const current = await a.roleGrants(role);
  const added = wanted.filter((p) => !current.includes(p));
  const removed = current.filter((p) => !wanted.includes(p));
  if (added.length === 0 && removed.length === 0) return json(200, { name: role, permissions: current });
  refuseGrantAndExclude(role, added, await a.roleExclusions(role), 'excluded');
  await a.assertPermissionsExist(added);
  if (added.includes(ADMIN)) {
    const social = (await a.members(role)).map(userRef).filter((u): u is UserRef => !!u && isSocialOnly(u.status));
    if (social.length) {
      const list = social.map((u) => u.email ?? u.sub).join(', ');
      throw new HttpError(
        409,
        'social_only_admin',
        `"${role}" has members who sign in with a social provider only and can't set up two-factor authentication, which admin requires: ${list}. Remove them from the role first.`,
      );
    }
  }

  const { table, store } = a.deps;
  const at = a.now();
  await store.writeWithAudit(
    [
      ...added.map((p) => ({
        Put: {
          TableName: table,
          Item: { pk: `ROLE#${role}`, sk: `PERM#${p}`, grantedAt: at, grantedBy: principal.sub },
          // Exactly one use per grant: a concurrent identical change cancels.
          ConditionExpression: 'attribute_not_exists(pk)',
        },
      })),
      ...removed.map((p) => ({ Delete: { TableName: table, Key: { pk: `ROLE#${role}`, sk: `PERM#${p}` }, ConditionExpression: 'attribute_exists(pk)' } })),
      // An exclusion of the same permission added meanwhile cancels the grant.
      ...added.map((p) => absent(table, `ROLE#${role}`, `EXCL#${p}`)),
      ...(await a.useCounts(added, removed)),
    ],
    { actorSub: principal.sub, action: 'role.permissions.set', target: `ROLE#${role}`, before: { permissions: current }, after: { permissions: wanted } },
  );
  return json(200, { name: role, permissions: wanted });
}

/** A ConditionCheck that the item does not exist. */
function absent(table: string, pk: string, sk: string): TransactItem {
  return { ConditionCheck: { TableName: table, Key: { pk, sk }, ConditionExpression: 'attribute_not_exists(pk)' } };
}

/** 409 if a role would both grant and exclude a permission (docs/design/equipment.md §2). */
function refuseGrantAndExclude(role: string, adding: readonly string[], other: readonly string[], otherIs: 'granted' | 'excluded'): void {
  const both = adding.filter((p) => other.includes(p));
  if (both.length === 0) return;
  throw new HttpError(
    409,
    'grant_exclude_conflict',
    `"${role}" cannot both grant and exclude the same permission: it already ${otherIs === 'granted' ? 'grants' : 'excludes'} ${both
      .map((p) => `"${p}"`)
      .join(', ')}. Remove ${both.length === 1 ? 'it' : 'them'} there first.`,
  );
}

async function setRoleExclusions(a: Admin, principal: Principal, event: APIGatewayProxyEventV2, body: Record<string, unknown>): Promise<Result> {
  const role = roleName(event);
  refuseProviderGroup(a, role);
  const wanted = permissionList(body, 'exclude');
  await a.requireGroup(role);
  const current = await a.roleExclusions(role);
  const added = wanted.filter((p) => !current.includes(p));
  const removed = current.filter((p) => !wanted.includes(p));
  if (added.length === 0 && removed.length === 0) return json(200, { name: role, exclusions: current });
  refuseGrantAndExclude(role, added, await a.roleGrants(role), 'granted');
  await a.assertPermissionsExist(added);

  const { table, store } = a.deps;
  const at = a.now();
  // Read live by the authorizer, like role grants: no tokensValidAfter needed.
  await store.writeWithAudit(
    [
      ...added.map((p) => ({
        Put: {
          TableName: table,
          Item: { pk: `ROLE#${role}`, sk: `EXCL#${p}`, createdAt: at, createdBy: principal.sub },
          // Exactly one use per exclusion: a concurrent identical change cancels.
          ConditionExpression: 'attribute_not_exists(pk)',
        },
      })),
      ...removed.map((p) => ({ Delete: { TableName: table, Key: { pk: `ROLE#${role}`, sk: `EXCL#${p}` }, ConditionExpression: 'attribute_exists(pk)' } })),
      // A grant of the same permission added meanwhile cancels the exclusion.
      ...added.map((p) => absent(table, `ROLE#${role}`, `PERM#${p}`)),
      ...(await a.useCounts(added, removed)),
    ],
    { actorSub: principal.sub, action: 'role.exclusions.set', target: `ROLE#${role}`, before: { exclusions: current }, after: { exclusions: wanted } },
  );
  return json(200, { name: role, exclusions: wanted });
}

// ------------------------------------------------------------ default grants

async function setDefaults(a: Admin, principal: Principal, body: Record<string, unknown>): Promise<Result> {
  const wanted = permissionList(body, 'default');
  const current = await a.defaults();
  const added = wanted.filter((p) => !current.includes(p));
  const removed = current.filter((p) => !wanted.includes(p));
  if (added.length === 0 && removed.length === 0) return json(200, { permissions: current });
  await a.assertPermissionsExist(added);

  const { table, store } = a.deps;
  const at = a.now();
  // No grantedBy: the audit entry records who. DEFAULTS is not a partition
  // account erasure rewrites (authorization.md §5.1), so it holds no sub.
  await store.writeWithAudit(
    [
      ...added.map((p) => ({
        Put: { TableName: table, Item: { pk: DEFAULTS, sk: `PERM#${p}`, grantedAt: at }, ConditionExpression: 'attribute_not_exists(pk)' },
      })),
      ...removed.map((p) => ({ Delete: { TableName: table, Key: { pk: DEFAULTS, sk: `PERM#${p}` }, ConditionExpression: 'attribute_exists(pk)' } })),
      ...(await a.useCounts(added, removed)),
    ],
    { actorSub: principal.sub, action: 'defaults.set', target: DEFAULTS, before: { permissions: current }, after: { permissions: wanted } },
  );
  return json(200, { permissions: wanted });
}

// ------------------------------------------------------------ routes

async function listRoutes(a: Admin): Promise<Result> {
  const [deployed, reqs] = await Promise.all([a.apiRoutes(), a.requirements()]);
  const routes = deployed.map((r) => {
    const permissions = reqs.get(r.routeKey);
    return {
      routeKey: r.routeKey,
      authorizer: r.authorizer,
      permissions: permissions ?? [],
      // Fail closed: the authorizer denies these to everyone.
      unmapped: r.authorizer && (!permissions || permissions.length === 0),
      adminFloor: isAdminRoute(r.routeKey),
    };
  });
  const live = new Set(deployed.map((r) => r.routeKey));
  const stale = [...reqs]
    .filter(([key]) => !live.has(key))
    .map(([routeKey, permissions]) => ({ routeKey, permissions }))
    .sort((x, y) => x.routeKey.localeCompare(y.routeKey));
  return json(200, { routes, stale });
}

async function setRoutePermissions(a: Admin, principal: Principal, event: APIGatewayProxyEventV2, body: Record<string, unknown>): Promise<Result> {
  const routeKey = pathParam(event, 'routeKey');
  if (!ROUTE_KEY.test(routeKey)) bad('invalid_routeKey', 'A route key is a method and a path, like "GET /api/profile".');
  const wanted = permissionList(body, 'require');

  if (isAdminRoute(routeKey) && !wanted.includes(ADMIN)) {
    // Clearing a stale requirement (its route is gone) is the one exception.
    const gone = wanted.length === 0 && !(await a.apiRoutes()).some((r) => r.routeKey === routeKey);
    if (!gone) throw new HttpError(409, 'admin_floor', `Routes under /api/admin must keep the "${ADMIN}" permission.`);
  }

  const pk = `ROUTE#${routeKey}`;
  const currentItem = await a.get(pk, 'META');
  const current = currentItem ? asList(currentItem.permissions) : [];
  if (currentItem && current.join(' ') === wanted.join(' ')) return json(200, { routeKey, permissions: current });
  if (!currentItem && wanted.length === 0) return json(200, { routeKey, permissions: [] });
  await a.assertPermissionsExist(wanted);

  const { table, store } = a.deps;
  // The requirement must be as read, so the use counts move by exactly what changed.
  const unchanged = !currentItem
    ? { ConditionExpression: 'attribute_not_exists(pk)' }
    : current.length === 0
      ? { ConditionExpression: 'attribute_not_exists(#p)', ExpressionAttributeNames: { '#p': 'permissions' } }
      : { ConditionExpression: '#p = :current', ExpressionAttributeNames: { '#p': 'permissions' }, ExpressionAttributeValues: { ':current': new Set(current) } };
  const change: TransactItem =
    wanted.length === 0
      ? { Delete: { TableName: table, Key: { pk, sk: 'META' }, ...unchanged } }
      : { Put: { TableName: table, Item: { pk, sk: 'META', permissions: new Set(wanted), updatedAt: a.now(), updatedBy: principal.sub }, ...unchanged } };
  const counts = await a.useCounts(
    wanted.filter((p) => !current.includes(p)),
    current.filter((p) => !wanted.includes(p)),
  );
  await store.writeWithAudit([change, ...counts], {
    actorSub: principal.sub,
    action: 'route.permissions.set',
    target: pk,
    before: { permissions: current },
    after: { permissions: wanted },
  });
  return json(200, { routeKey, permissions: wanted });
}

// ------------------------------------------------------------ audit

function encodeCursor(key: Item): string {
  return Buffer.from(JSON.stringify({ pk: key.pk, sk: key.sk })).toString('base64url');
}

function decodeCursor(cursor: string, pk: string): Item {
  try {
    const key = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (key && key.pk === pk && typeof key.sk === 'string' && key.sk.length <= 100) return { pk, sk: key.sk };
  } catch {
    // fall through
  }
  bad('invalid_cursor', 'The cursor is not valid for this month.');
}

/**
 * name and email for every distinct actor and target of a page, or null when the account is unknown or deleted.
 * `deleted-user-…` pseudonyms (api/src/lib/erasure.ts) have no account: they are left out and never looked up.
 */
async function auditPeople(
  a: Admin,
  entries: { actorSub?: unknown; targetSub?: unknown }[],
): Promise<Record<string, { name: string | null; email: string | null } | null>> {
  const subs = new Set<string>();
  for (const e of entries) {
    for (const s of [e.actorSub, e.targetSub]) if (typeof s === 'string' && !s.startsWith('deleted-user-')) subs.add(s);
  }
  const users = new Users(a);
  const people: Record<string, { name: string | null; email: string | null } | null> = {};
  await Promise.all(
    [...subs].map(async (sub) => {
      // A value that is no sub (it would be put in a Cognito filter) is unknown, not looked up.
      const user = SUB.test(sub) ? await users.find(sub) : undefined;
      people[sub] = user ? { name: user.name, email: user.email } : null;
    }),
  );
  return people;
}

async function listAudit(a: Admin, event: APIGatewayProxyEventV2): Promise<Result> {
  const q = event.queryStringParameters ?? {};
  const month = q.month ?? a.now().slice(0, 7);
  if (!MONTH.test(month)) bad('invalid_month', 'month must look like 2026-12.');
  let limit = AUDIT_PAGE_DEFAULT;
  if (q.limit !== undefined) {
    limit = Number(q.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > AUDIT_PAGE_MAX) bad('invalid_limit', `limit must be 1 to ${AUDIT_PAGE_MAX}.`);
  }
  const pk = `AUDIT#${month}`;
  const { db, table } = a.deps;
  const out = (await db.send(
    new QueryCommand({
      TableName: table,
      KeyConditionExpression: 'pk = :pk',
      ExpressionAttributeValues: { ':pk': pk },
      ScanIndexForward: false,
      Limit: limit,
      ExclusiveStartKey: q.cursor ? decodeCursor(q.cursor, pk) : undefined,
    }),
  )) as { Items?: Item[]; LastEvaluatedKey?: Item };
  const entries = (out.Items ?? []).map((i) => ({
    id: i.sk,
    at: i.at,
    actorSub: i.actorSub,
    action: i.action,
    target: i.target,
    ...(i.targetSub !== undefined ? { targetSub: i.targetSub } : {}),
    ...(i.before !== undefined ? { before: i.before } : {}),
    ...(i.after !== undefined ? { after: i.after } : {}),
    ...(typeof i.status === 'string' ? { status: i.status } : {}),
  }));
  const people = await auditPeople(a, entries);
  return json(200, { month, entries, people, next: out.LastEvaluatedKey ? encodeCursor(out.LastEvaluatedKey) : null });
}

// ------------------------------------------------------------ users

interface CognitoUser {
  Username?: string;
  UserStatus?: string;
  Enabled?: boolean;
  Attributes?: { Name?: string; Value?: string }[];
}

interface UserRef {
  sub: string;
  /** Cognito username (a UUID for email sign-up, "google_…" for social sign-in). */
  username: string;
  email: string | null;
  name: string | null;
  status: string | null;
  enabled: boolean;
}

function userRef(u: CognitoUser): UserRef | undefined {
  const attr = (n: string) => u.Attributes?.find((a) => a.Name === n)?.Value ?? null;
  const sub = attr('sub');
  if (!sub || !u.Username) return undefined;
  return { sub, username: u.Username, email: attr('email'), name: attr('name'), status: u.UserStatus ?? null, enabled: u.Enabled !== false };
}

/** What the API shows of a user; the Cognito username stays server-side. */
const publicUser = ({ username: _username, ...rest }: UserRef) => rest;

function subParam(event: APIGatewayProxyEventV2): string {
  const sub = pathParam(event, 'sub');
  if (!SUB.test(sub)) bad('invalid_sub', 'That is not a user id.');
  return sub;
}

/** Distinct, valid role names from body.roles. */
function roleList(body: Record<string, unknown>): string[] {
  const value = body.roles;
  if (!Array.isArray(value)) bad('invalid_roles', 'roles must be a list of role names.');
  if (value.length > MAX_ROLES) bad('invalid_roles', `At most ${MAX_ROLES} roles.`);
  const names = new Set<string>();
  for (const r of value) {
    if (typeof r !== 'string' || !ROLE_NAME.test(r)) bad('invalid_roles', 'Role names are 1 to 128 letters, digits, ".", "_" or "-".');
    names.add(r);
  }
  return [...names].sort();
}

/** A user's Cognito groups split into roles and provider groups. */
function splitGroups(poolId: string, groups: string[]): { roles: string[]; providerGroups: string[] } {
  return {
    roles: groups.filter((g) => providerOf(poolId, g) === undefined),
    providerGroups: groups.filter((g) => providerOf(poolId, g) !== undefined),
  };
}

class Users {
  readonly #a: Admin;
  constructor(a: Admin) {
    this.#a = a;
  }

  get #d() {
    return this.#a.deps;
  }

  async search(prefix: string): Promise<UserRef[]> {
    const out = (await this.#d.cognito.send(
      new ListUsersCommand({ UserPoolId: this.#d.userPoolId, Filter: `email ^= "${prefix}"`, Limit: SEARCH_LIMIT }),
    )) as { Users?: CognitoUser[] };
    return (out.Users ?? []).map(userRef).filter((u): u is UserRef => !!u);
  }

  /** The user with this sub, or undefined. */
  async find(sub: string): Promise<UserRef | undefined> {
    const out = (await this.#d.cognito.send(
      new ListUsersCommand({ UserPoolId: this.#d.userPoolId, Filter: `sub = "${sub}"`, Limit: 1 }),
    )) as { Users?: CognitoUser[] };
    return (out.Users ?? []).map(userRef).find((u) => u?.sub === sub);
  }

  /** The user with this sub, or 404. AdminGetUser and friends need the username, which only ListUsers maps from a sub. */
  async require(sub: string): Promise<UserRef> {
    const user = await this.find(sub);
    if (!user) throw new HttpError(404, 'not_found', 'There is no such user.');
    return user;
  }

  async groups(username: string): Promise<string[]> {
    const groups: string[] = [];
    let token: string | undefined;
    do {
      const out = (await this.#d.cognito.send(
        new AdminListGroupsForUserCommand({ UserPoolId: this.#d.userPoolId, Username: username, Limit: 60, NextToken: token }),
      )) as { Groups?: { GroupName?: string }[]; NextToken?: string };
      for (const g of out.Groups ?? []) if (g.GroupName) groups.push(g.GroupName);
      token = out.NextToken;
    } while (token);
    return groups.sort();
  }

  async mfa(username: string): Promise<{ enabled: boolean; methods: string[]; preferred: string | null }> {
    const out = (await this.#d.cognito.send(new AdminGetUserCommand({ UserPoolId: this.#d.userPoolId, Username: username }))) as {
      UserMFASettingList?: string[];
      PreferredMfaSetting?: string;
    };
    const methods = [...(out.UserMFASettingList ?? [])].sort();
    return { enabled: methods.length > 0, methods, preferred: out.PreferredMfaSetting ?? null };
  }

  async directGrants(sub: string): Promise<string[]> {
    const items = await this.#a.queryAll({
      KeyConditionExpression: 'pk = :pk AND begins_with(sk, :perm)',
      ExpressionAttributeValues: { ':pk': `USER#${sub}`, ':perm': 'PERM#' },
      ConsistentRead: true,
    });
    return items.map((i) => String(i.sk).slice('PERM#'.length)).sort();
  }

  /** True if `admin` has a member other than `sub` (at most two members are listed). */
  async otherAdminMember(sub: string): Promise<boolean> {
    const out = (await this.#d.cognito.send(
      new ListUsersInGroupCommand({ UserPoolId: this.#d.userPoolId, GroupName: ADMIN, Limit: 2 }),
    )) as { Users?: CognitoUser[] };
    return (out.Users ?? []).some((u) => userRef(u)?.sub !== sub);
  }

  /**
   * Sets tokensValidAfter: tokens issued before now are rejected by the
   * authorizer, so the user's next call re-tokens (§4.1). Epoch seconds, like
   * the token's `iat`; a token issued earlier in this same second still passes.
   */
  tokensValidAfter(sub: string): TransactItem {
    return {
      Update: {
        TableName: this.#d.table,
        Key: { pk: `USER#${sub}`, sk: 'META' },
        UpdateExpression: 'SET tokensValidAfter = :t',
        ExpressionAttributeValues: { ':t': Math.floor(this.#d.clock() / 1000) },
      },
    };
  }
}

async function searchUsers(a: Admin, event: APIGatewayProxyEventV2): Promise<Result> {
  const q = (event.queryStringParameters?.q ?? '').trim();
  if (!EMAIL_PREFIX.test(q)) bad('invalid_q', 'q must be the start of an email address: 1 to 100 characters, no quotes or backslashes.');
  const users = await new Users(a).search(q.toLowerCase());
  return json(200, { users: users.map(publicUser) });
}

async function userDetail(a: Admin, event: APIGatewayProxyEventV2): Promise<Result> {
  const u = new Users(a);
  const user = await u.require(subParam(event));
  const [groups, direct, mfa] = await Promise.all([u.groups(user.username), u.directGrants(user.sub), u.mfa(user.username)]);
  const { roles, providerGroups } = splitGroups(a.deps.userPoolId, groups);
  const [roleGrants, exclusions, defaults] = await Promise.all([
    Promise.all(roles.map(async (r) => [r, new Set(await a.roleGrants(r))] as const)).then((e) => new Map(e)),
    Promise.all(roles.map(async (r) => [r, new Set(await a.roleExclusions(r))] as const)).then((e) => new Map(e)),
    a.defaults(),
  ]);
  const rules = { defaults, exclusions };
  return json(200, {
    ...publicUser(user),
    roles,
    providerGroups,
    directPermissions: direct,
    effectivePermissions: [...effectivePermissions(direct, roles, roleGrants, rules)].sort(),
    // Why each permission is held (implicit, default, direct, role) and, if excluded, by which roles.
    permissions: explainPermissions(direct, roles, roleGrants, rules),
    mfa,
  });
}

async function setUserRoles(a: Admin, principal: Principal, event: APIGatewayProxyEventV2, body: Record<string, unknown>): Promise<Result> {
  const sub = subParam(event);
  const requested = roleList(body);
  const u = new Users(a);
  const user = await u.require(sub);
  const { roles: current, providerGroups } = splitGroups(a.deps.userPoolId, await u.groups(user.username));
  // Provider groups in the request are ignored when the user already has them
  // (a client sending back what it read); adding one is refused. They are never removed.
  const wanted = requested.filter((r) => providerOf(a.deps.userPoolId, r) === undefined);
  for (const r of requested) {
    if (providerOf(a.deps.userPoolId, r) !== undefined && !providerGroups.includes(r)) refuseProviderGroup(a, r);
  }
  const added = wanted.filter((r) => !current.includes(r));
  const removed = current.filter((r) => !wanted.includes(r));
  if (added.length === 0 && removed.length === 0) return json(200, { sub, roles: current });

  if (removed.includes(ADMIN)) {
    if (sub === principal.sub) throw new HttpError(409, 'self_lockout', `You cannot remove your own "${ADMIN}" role.`);
    if (!(await u.otherAdminMember(sub))) {
      throw new HttpError(409, 'last_admin', `This user is the last member of "${ADMIN}"; add someone else first.`);
    }
  }
  for (const r of added) await a.requireGroup(r);
  // A role being deleted takes no new members (authorization.md §5): checked
  // before the add, and again after it (below).
  const deletingRole = (role: string) =>
    new HttpError(409, 'role_deleting', `"${role}" is being deleted, so nobody can be added to it. Nothing changed.`);
  for (const r of added) if (await a.roleDeleting(r)) throw deletingRole(r);
  if (isSocialOnly(user.status)) {
    for (const r of added) {
      if (r === ADMIN || (await a.roleGrants(r)).includes(ADMIN)) {
        throw socialOnlyAdmin(user.email, providerLabel(a.deps.userPoolId, user.username, providerGroups));
      }
    }
  }

  // Removals first: if Cognito fails partway, the user is left with less access, never more.
  const { cognito, userPoolId, store } = a.deps;
  const applied = { added: [] as string[], removed: [] as string[] };
  let failed: { role: string; change: 'add' | 'remove'; error: string } | undefined;
  const steps = [...removed.map((role) => ({ role, change: 'remove' as const })), ...added.map((role) => ({ role, change: 'add' as const }))];
  for (const { role, change } of steps) {
    try {
      const input = { UserPoolId: userPoolId, Username: user.username, GroupName: role };
      await cognito.send(change === 'add' ? new AdminAddUserToGroupCommand(input) : new AdminRemoveUserFromGroupCommand(input));
      (change === 'add' ? applied.added : applied.removed).push(role);
    } catch (err) {
      if (applied.added.length === 0 && applied.removed.length === 0) throw err;
      // The error's name only: Cognito messages may quote the username.
      failed = { role, change, error: errName(err) || 'Error' };
      console.error('admin: role change stopped partway', { sub, role, change, error: failed.error });
      break;
    }
  }

  const roles = [...current.filter((r) => !applied.removed.includes(r)), ...applied.added].sort();
  // The audit entry records what Cognito actually applied; if it cannot be
  // written, what was applied is undone (added roles first: less access, never more).
  const membership = (change: 'add' | 'remove', role: string) => {
    const input = { UserPoolId: userPoolId, Username: user.username, GroupName: role };
    return () => cognito.send(change === 'add' ? new AdminAddUserToGroupCommand(input) : new AdminRemoveUserFromGroupCommand(input));
  };
  const undo = () =>
    undoAll([
      ...applied.added.map((role) => ({ label: `remove from ${role}`, run: membership('remove', role) })),
      ...applied.removed.map((role) => ({ label: `add back to ${role}`, run: membership('add', role) })),
    ]);
  const manualFix = `Set the roles of user ${sub} back to: ${current.length ? current.join(', ') : '(none)'}.`;

  // The second check: a deletion that set its marker after our first check
  // may not have seen this member, so the change is undone rather than the
  // member being dropped silently with the role.
  let deleting: string | undefined;
  for (const r of applied.added) {
    if (await a.roleDeleting(r)) {
      deleting = r;
      break;
    }
  }
  if (deleting) {
    try {
      await undo();
    } catch (undoError) {
      console.error('admin: role being deleted; change not undone; fix by hand', {
        action: 'user.roles.set',
        sub,
        role: deleting,
        undoError: undoError instanceof UndoFailed ? undoError.steps : errName(undoError) || 'Error',
      });
      throw new HttpError(500, 'partially_applied', `"${deleting}" is being deleted, and undoing this change failed. ${manualFix}`);
    }
    throw deletingRole(deleting);
  }
  await auditOrUndo({
    write: () =>
      store.writeWithAudit([u.tokensValidAfter(sub)], {
        actorSub: principal.sub,
        action: 'user.roles.set',
        target: `USER#${sub}`,
        targetSub: sub,
        before: { roles: current },
        after: { roles, ...(failed ? { incomplete: true } : {}) },
      }),
    undo,
    wait: a.deps.wait,
    retryable,
    context: { action: 'user.roles.set', sub },
    manualFix,
  });
  if (failed) {
    return json(502, {
      error: 'partial_failure',
      message: `Only part of the change was applied: ${failed.change === 'add' ? 'adding' : 'removing'} "${failed.role}" failed and the rest was not tried.`,
      sub,
      roles,
      applied,
      failed,
    });
  }
  return json(200, { sub, roles });
}

async function setUserPermissions(a: Admin, principal: Principal, event: APIGatewayProxyEventV2, body: Record<string, unknown>): Promise<Result> {
  const sub = subParam(event);
  const wanted = permissionList(body, 'grant');
  const u = new Users(a);
  const user = await u.require(sub);
  const current = await u.directGrants(sub);
  const added = wanted.filter((p) => !current.includes(p));
  const removed = current.filter((p) => !wanted.includes(p));
  if (added.length === 0 && removed.length === 0) return json(200, { sub, permissions: current });
  if (sub === principal.sub && removed.includes(ADMIN)) {
    throw new HttpError(409, 'self_lockout', `You cannot remove your own "${ADMIN}" permission.`);
  }
  if (added.includes(ADMIN) && isSocialOnly(user.status)) {
    const { providerGroups } = splitGroups(a.deps.userPoolId, await u.groups(user.username));
    throw socialOnlyAdmin(user.email, providerLabel(a.deps.userPoolId, user.username, providerGroups));
  }
  await a.assertPermissionsExist(added);

  const { table, store } = a.deps;
  const at = a.now();
  // Direct grants are read live by the authorizer: no tokensValidAfter needed.
  await store.writeWithAudit(
    [
      ...added.map((p) => ({
        Put: {
          TableName: table,
          Item: { pk: `USER#${sub}`, sk: `PERM#${p}`, grantedAt: at, grantedBy: principal.sub },
          ConditionExpression: 'attribute_not_exists(pk)',
        },
      })),
      ...removed.map((p) => ({ Delete: { TableName: table, Key: { pk: `USER#${sub}`, sk: `PERM#${p}` }, ConditionExpression: 'attribute_exists(pk)' } })),
      ...(await a.useCounts(added, removed)),
    ],
    { actorSub: principal.sub, action: 'user.permissions.set', target: `USER#${sub}`, targetSub: sub, before: { permissions: current }, after: { permissions: wanted } },
  );
  return json(200, { sub, permissions: wanted });
}

async function revokeUser(a: Admin, principal: Principal, event: APIGatewayProxyEventV2): Promise<Result> {
  const sub = subParam(event);
  const u = new Users(a);
  await u.require(sub);
  await a.deps.store.writeWithAudit([u.tokensValidAfter(sub)], {
    actorSub: principal.sub,
    action: 'user.revoke',
    target: `USER#${sub}`,
    targetSub: sub,
  });
  return json(200, { sub, revoked: true });
}

async function signOutUser(a: Admin, principal: Principal, event: APIGatewayProxyEventV2): Promise<Result> {
  const sub = subParam(event);
  if (sub === principal.sub) {
    throw new HttpError(409, 'self_signout', 'Use "Sign out everywhere" in your own account settings to sign yourself out.');
  }
  const u = new Users(a);
  const user = await u.require(sub);
  const { cognito, userPoolId, deleteSessions, store, wait } = a.deps;
  // A global sign-out cannot be undone, so it is audited first (status
  // "pending") and the entry completed afterwards (authorization.md §12).
  let entry: AuditKey;
  try {
    entry = await retried(
      () => store.writeWithAudit([], { actorSub: principal.sub, action: 'user.signout', target: `USER#${sub}`, targetSub: sub, pending: true }),
      wait,
      retryable,
    );
  } catch (err) {
    console.error('admin: sign-out not started; its audit entry could not be written', { sub, error: errName(err) || 'Error' });
    throw new HttpError(500, 'not_applied', 'The sign-out could not be recorded in the audit log, so it was not started. Nothing changed; try again.');
  }
  // Refresh tokens (Cognito), then our sessions.
  try {
    await cognito.send(new AdminUserGlobalSignOutCommand({ UserPoolId: userPoolId, Username: user.username }));
  } catch (err) {
    // Nothing happened: the entry says so.
    await retried(() => store.completeAudit(entry, 'failed'), wait).catch((e: unknown) =>
      console.error('admin: sign-out failed and its audit entry is still pending', { sub, error: errName(e) || 'Error' }),
    );
    throw err;
  }
  try {
    await deleteSessions(sub);
    // tokensValidAfter ends the access tokens still within their 15 minutes; last, so no token issued before the sign-out survives it.
    await retried(() => store.completeAudit(entry, 'done', [u.tokensValidAfter(sub)]), wait, retryable);
  } catch (err) {
    console.error('admin: signed out of Cognito, but not completed; audit entry still pending', { sub, error: errName(err) || 'Error' });
    throw new HttpError(
      500,
      'partially_applied',
      `The user was signed out of Cognito (recorded in the audit log, still marked pending), but their sessions or current access tokens may still work. Sign out user ${sub} again.`,
    );
  }
  return json(200, { sub, signedOut: true });
}

// ------------------------------------------------------------ feature flags

/** Why `everyone` is refused while a precondition fails; one per precondition (checked by the compiler). */
const PRECONDITION_REASONS: Record<PreconditionName, string> = {
  researcherNoticeInEffect:
    'The Researcher Privacy Notice is not in effect: RESEARCHER_NOTICE_VERSION is unset or ends in "-draft". Approve the notice and deploy its version first.',
};

/** Whether `flag` may be set to `everyone` now, and if not, why. */
function everyoneCheck(flag: FlagName, env: AdminDeps['env']): { requires: PreconditionName | null; passes: boolean; reason: string | null } {
  const requires = (FLAGS[flag] as FlagDeclaration).everyoneRequires ?? null;
  if (requires === null) return { requires, passes: true, reason: null };
  const passes = PRECONDITIONS[requires](env);
  return { requires, passes, reason: passes ? null : PRECONDITION_REASONS[requires] };
}

/** A FLAG# item as the API shows it: state, roles and last change. */
function flagState(item: Item | undefined) {
  const { state, roles } = parseFlagState(item);
  return {
    state,
    roles: [...roles],
    updatedAt: typeof item?.updatedAt === 'string' ? item.updatedAt : null,
    updatedBy: typeof item?.updatedBy === 'string' ? item.updatedBy : null,
  };
}

function flagParam(event: APIGatewayProxyEventV2): string {
  const name = pathParam(event, 'name');
  if (!FLAG_NAME.test(name)) bad('invalid_name', 'Flag names are lowercase letters, digits and "-".');
  return name;
}

async function listFeatures(a: Admin): Promise<Result> {
  const { env } = a.deps;
  const [declared, stored] = await Promise.all([
    Promise.all(FLAG_NAMES.map(async (name) => ({ name, item: await a.get(`FLAG#${name}`, 'META') }))),
    // Every stored state's name; by-perm projects only keys and `permissions`.
    a.queryAll({
      IndexName: 'by-perm',
      KeyConditionExpression: 'sk = :meta AND begins_with(pk, :prefix)',
      ExpressionAttributeValues: { ':meta': 'META', ':prefix': 'FLAG#' },
    }),
  ]);
  const flags = declared.map(({ name, item }) => {
    const decl: FlagDeclaration = FLAGS[name];
    const everyone = everyoneCheck(name, env);
    return {
      name,
      description: decl.description,
      removeWith: decl.removeWith,
      ...flagState(item),
      everyoneRequires: everyone.requires,
      everyoneAllowed: everyone.passes,
      everyoneBlockedReason: everyone.reason,
    };
  });
  const staleNames = stored
    .map((i) => String(i.pk).slice('FLAG#'.length))
    .filter((name) => !isDeclaredFlag(name))
    .sort();
  const stale = (
    await Promise.all(staleNames.map(async (name) => ({ name, item: await a.get(`FLAG#${name}`, 'META') })))
  )
    // Deleted between the index read and the get: nothing to list.
    .filter(({ item }) => item !== undefined)
    .map(({ name, item }) => ({ name, ...flagState(item), stale: true }));
  return json(200, { flags, stale });
}

async function setFeature(a: Admin, principal: Principal, event: APIGatewayProxyEventV2, body: Record<string, unknown>): Promise<Result> {
  const name = flagParam(event);
  if (!isDeclaredFlag(name)) throw new HttpError(404, 'not_found', `There is no declared flag "${name}".`);
  const state = body.state;
  if (typeof state !== 'string' || !(FLAG_STATES as readonly string[]).includes(state)) {
    bad('invalid_state', 'state must be "off", "roles" or "everyone".');
  }
  let roles: string[] = [];
  if (state === 'roles') {
    roles = roleList(body);
    if (roles.length === 0) bad('invalid_roles', 'Name at least one role, or set the flag off.');
  } else if (body.roles !== undefined && !(Array.isArray(body.roles) && body.roles.length === 0)) {
    bad('invalid_roles', `roles apply only to the "roles" state, not "${state}".`);
  }
  if (state === 'everyone') {
    const everyone = everyoneCheck(name, a.deps.env);
    if (!everyone.passes) {
      return json(409, {
        error: 'precondition_failed',
        message: `"${name}" cannot be turned on for everyone yet. ${everyone.reason}`,
        precondition: everyone.requires,
      });
    }
  }

  const pk = `FLAG#${name}`;
  const currentItem = await a.get(pk, 'META');
  const current = flagState(currentItem);
  if (currentItem && current.state === state && current.roles.join(' ') === roles.join(' ')) {
    return json(200, { name, ...current });
  }
  const missing: string[] = [];
  for (const r of roles) if (!(await a.group(r))) missing.push(r);
  if (missing.length) throw new HttpError(400, 'unknown_role', `These roles do not exist: ${missing.join(', ')}.`);

  const { table, store } = a.deps;
  const at = a.now();
  const item: Item = { pk, sk: 'META', state, updatedAt: at, updatedBy: principal.sub };
  // A string set cannot be empty, so `roles` is stored only for the roles state.
  if (state === 'roles') item.roles = new Set(roles);
  await store.writeWithAudit([{ Put: { TableName: table, Item: item } }], {
    actorSub: principal.sub,
    action: 'flag.set',
    target: pk,
    before: { state: current.state, roles: current.roles },
    after: { state, roles },
  });
  return json(200, { name, state, roles, updatedAt: at, updatedBy: principal.sub });
}

async function deleteFeature(a: Admin, principal: Principal, event: APIGatewayProxyEventV2): Promise<Result> {
  const name = flagParam(event);
  if (isDeclaredFlag(name)) {
    throw new HttpError(409, 'declared', `"${name}" is still declared; set it off instead. Only stale states can be deleted.`);
  }
  const pk = `FLAG#${name}`;
  const currentItem = await a.get(pk, 'META');
  if (!currentItem) throw new HttpError(404, 'not_found', `There is no stored state for "${name}".`);
  const current = flagState(currentItem);
  const { table, store } = a.deps;
  await store.writeWithAudit(
    [{ Delete: { TableName: table, Key: { pk, sk: 'META' }, ConditionExpression: 'attribute_exists(pk)' } }],
    { actorSub: principal.sub, action: 'flag.delete', target: pk, before: { state: current.state, roles: current.roles } },
  );
  return json(200, { name, deleted: true });
}

// ------------------------------------------------------------ routes table

/** The admin route table; `deps` is called per request so production clients are created lazily. */
export function adminRoutes(deps: () => AdminDeps): Routes {
  const admin = () => new Admin(deps());
  return {
    'GET /api/admin/permissions': { auth: ADMIN, handle: () => listPermissions(admin()) },
    'POST /api/admin/permissions': { auth: ADMIN, handle: ({ principal, body }) => createPermission(admin(), principal, body) },
    'PATCH /api/admin/permissions/{name}': {
      auth: ADMIN,
      handle: ({ principal, event, body }) => describePermission(admin(), principal, event, body),
    },
    'DELETE /api/admin/permissions/{name}': { auth: ADMIN, body: false, handle: ({ principal, event }) => retirePermission(admin(), principal, event) },

    'GET /api/admin/roles': { auth: ADMIN, handle: () => listRoles(admin()) },
    'POST /api/admin/roles': { auth: ADMIN, handle: ({ principal, body }) => createRole(admin(), principal, body) },
    'PATCH /api/admin/roles/{role}': { auth: ADMIN, handle: ({ principal, event, body }) => describeRole(admin(), principal, event, body) },
    'DELETE /api/admin/roles/{role}': { auth: ADMIN, body: false, handle: ({ principal, event }) => deleteRole(admin(), principal, event) },
    'PUT /api/admin/roles/{role}/permissions': {
      auth: ADMIN,
      handle: ({ principal, event, body }) => setRolePermissions(admin(), principal, event, body),
    },
    'PUT /api/admin/roles/{role}/exclusions': {
      auth: ADMIN,
      handle: ({ principal, event, body }) => setRoleExclusions(admin(), principal, event, body),
    },
    'PUT /api/admin/defaults': { auth: ADMIN, handle: ({ principal, body }) => setDefaults(admin(), principal, body) },

    'GET /api/admin/routes': { auth: ADMIN, handle: () => listRoutes(admin()) },
    'PUT /api/admin/routes/{routeKey}': {
      auth: ADMIN,
      handle: ({ principal, event, body }) => setRoutePermissions(admin(), principal, event, body),
    },

    'GET /api/admin/users': { auth: ADMIN, handle: ({ event }) => searchUsers(admin(), event) },
    'GET /api/admin/users/{sub}': { auth: ADMIN, handle: ({ event }) => userDetail(admin(), event) },
    'PUT /api/admin/users/{sub}/roles': { auth: ADMIN, handle: ({ principal, event, body }) => setUserRoles(admin(), principal, event, body) },
    'PUT /api/admin/users/{sub}/permissions': {
      auth: ADMIN,
      handle: ({ principal, event, body }) => setUserPermissions(admin(), principal, event, body),
    },
    'POST /api/admin/users/{sub}/revoke': { auth: ADMIN, body: false, handle: ({ principal, event }) => revokeUser(admin(), principal, event) },
    'POST /api/admin/users/{sub}/signout': { auth: ADMIN, body: false, handle: ({ principal, event }) => signOutUser(admin(), principal, event) },

    'GET /api/admin/audit': { auth: ADMIN, handle: ({ event }) => listAudit(admin(), event) },

    'GET /api/admin/features': { auth: ADMIN, handle: () => listFeatures(admin()) },
    'PUT /api/admin/features/{name}': { auth: ADMIN, handle: ({ principal, event, body }) => setFeature(admin(), principal, event, body) },
    'DELETE /api/admin/features/{name}': { auth: ADMIN, body: false, handle: ({ principal, event }) => deleteFeature(admin(), principal, event) },
  };
}

export function createHandler(deps: () => AdminDeps) {
  // Every route requires `admin` in code, whatever the authorizer's data says.
  return api(adminRoutes(deps), { require: ADMIN, mapError });
}

// ------------------------------------------------------------ wiring

let production: AdminDeps | undefined;

function productionDeps(): AdminDeps {
  production ??= {
    db: ddb,
    table: config.authzTable,
    store: new AuthzStore({ db: ddb, table: config.authzTable }),
    cognito: new CognitoIdentityProviderClient({}) as unknown as Sender,
    userPoolId: config.userPoolId,
    apigw: new ApiGatewayV2Client({}) as unknown as Sender,
    apiId: config.apiId,
    deleteSessions: deleteAllSessions,
    clock: Date.now,
    env: process.env,
    wait: sleep,
  };
  return production;
}

export const routes = adminRoutes(productionDeps);
export const handler = api(routes, { require: ADMIN, mapError });
