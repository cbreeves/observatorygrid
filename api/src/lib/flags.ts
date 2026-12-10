// Feature flags (docs/design/feature-flags.md). The registry is the only place a
// flag is declared; the site's copy of the names (site/src/features/flags.ts) is
// generated from it by api/scripts/gen-flag-names.mjs.
//
// States live in AuthzTable as FLAG#<name> / META (`state`, `roles`) and are read
// through AuthzStore's versioned cache (lib/authz.ts); this module has no I/O, so
// the generator can import it without the AWS SDK.

/** Checks a flag may require before it is turned on for everyone (§3). */
export const PRECONDITIONS = {
  /** The Researcher Privacy Notice is in effect: its version is set and not a `-draft`. */
  researcherNoticeInEffect: (env: Readonly<Record<string, string | undefined>> = process.env): boolean => {
    const version = env.RESEARCHER_NOTICE_VERSION;
    return typeof version === 'string' && version !== '' && !version.endsWith('-draft');
  },
} as const;

export type PreconditionName = keyof typeof PRECONDITIONS;

export interface FlagDeclaration {
  description: string;
  /** The ticket that deletes this flag once the feature is fully released. */
  removeWith: string;
  /** A check that must pass before the flag can be set to `everyone`. */
  everyoneRequires?: PreconditionName;
}

export const FLAGS = {
  'usage-counting': {
    description: 'Page-view beacon and the public usage collector',
    removeWith: 'T-016',
  },
  researchers: {
    description: 'Researcher applications: /researcher, review routes and tab',
    removeWith: 'T-024',
    everyoneRequires: 'researcherNoticeInEffect',
  },
  help: {
    description: 'In-app help: Help links, the help panel and /help (tips ship ungated)',
    removeWith: 'T-092',
  },
  contact: {
    description: 'Contact form and admin Inbox: /api/contact, the Inbox routes, /contact and the Inbox tab',
    removeWith: 'T-114',
  },
  observers: {
    description: 'Observers and equipment: /api/equipment and /equipment',
    removeWith: 'T-061',
  },
  requests: {
    description: 'Science requests: /api/requests, /api/admin/requests and the requests pages',
    removeWith: 'T-068',
  },
  costs: {
    description: 'Platform costs: GET /api/costs and the /costs page',
    removeWith: 'T-118',
  },
  responses: {
    description: 'Responses to science requests: /api/responses, the responses routes of /api/requests and the responses pages',
    removeWith: 'T-078',
  },
} as const satisfies Record<string, FlagDeclaration>;

export type FlagName = keyof typeof FLAGS;

/** Declared flag names, sorted. */
export const FLAG_NAMES: readonly FlagName[] = (Object.keys(FLAGS) as FlagName[]).sort();

export function isDeclaredFlag(name: unknown): name is FlagName {
  return typeof name === 'string' && Object.hasOwn(FLAGS, name);
}

/** Whether the flag's `everyone` precondition passes (true when it has none). */
export function everyonePreconditionPasses(flag: FlagName, env?: Readonly<Record<string, string | undefined>>): boolean {
  const decl: FlagDeclaration = FLAGS[flag];
  return decl.everyoneRequires === undefined || PRECONDITIONS[decl.everyoneRequires](env);
}

// ------------------------------------------------------------ states

export type FlagStateName = 'off' | 'roles' | 'everyone';

export interface FlagState {
  state: FlagStateName;
  /** Cognito groups; meaningful only when `state` is `roles`. */
  roles: readonly string[];
}

/** Flag name -> stored state. A declared flag with no entry is off. */
export type FlagStates = ReadonlyMap<string, FlagState>;

const OFF: FlagState = { state: 'off', roles: [] };

/** A FLAG# item as stored; anything malformed reads as off (fail closed). */
export function parseFlagState(item: Record<string, unknown> | undefined): FlagState {
  if (!item) return OFF;
  const state = item.state;
  if (state === 'everyone') return { state, roles: [] };
  if (state === 'roles') {
    const raw = item.roles;
    // The document client returns string sets as Set; tolerate lists.
    const list = raw instanceof Set ? [...raw] : Array.isArray(raw) ? raw : [];
    return { state, roles: list.filter((r): r is string => typeof r === 'string' && r !== '').sort() };
  }
  return OFF;
}

// ------------------------------------------------------------ evaluation

/** Who is asking: a signed-in caller's Cognito groups, or undefined for an anonymous visitor. */
export interface FlagCaller {
  groups: readonly string[];
}

/**
 * Whether `flag` is enabled for `caller` (§4): `off` → no; `everyone` → yes;
 * `roles` → the caller is signed in and in at least one listed group. A name
 * that is not declared (e.g. a stale stored state) is never enabled.
 */
export function isEnabled(flag: string, caller: FlagCaller | undefined, states: FlagStates | undefined): boolean {
  if (!isDeclaredFlag(flag)) return false;
  const { state, roles } = states?.get(flag) ?? OFF;
  if (state === 'everyone') return true;
  if (state === 'roles') return caller !== undefined && caller.groups.some((g) => roles.includes(g));
  return false;
}

/** The declared flags enabled for `caller`, sorted. */
export function enabledFlags(caller: FlagCaller | undefined, states: FlagStates | undefined): FlagName[] {
  return FLAG_NAMES.filter((f) => isEnabled(f, caller, states));
}
