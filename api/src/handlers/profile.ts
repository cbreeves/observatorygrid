// Profile API. Reached through the JWE authorizer, which supplies the caller's
// Cognito subject; the profile itself lives in DynamoDB. The one public route,
// GET /api/features, tells signed-out visitors which features are on for everyone.
import { CreateContactCommand, SESv2Client, UpdateContactCommand } from '@aws-sdk/client-sesv2';
import { config } from '../lib/config.ts';
import { publicFlagStates } from '../lib/flag-states.ts';
import { enabledFlags, type FlagStates } from '../lib/flags.ts';
import { HttpError, json, type Result } from '../lib/http.ts';
import { api, type Routes } from '../lib/middleware.ts';
import { count } from '../lib/usage.ts';
import { getProfile, updateProfile, type Profile, type ProfileChanges } from '../lib/profiles.ts';

const ses = new SESv2Client({});

type FlagSource = () => Promise<FlagStates | undefined>;
let flagSource: FlagSource = publicFlagStates;

/** Replaces where GET /api/features reads flag states; for tests. Pass undefined to restore the default. */
export function setFlagSource(fn: FlagSource | undefined): void {
  flagSource = fn ?? publicFlagStates;
}

/** GET /api/features: the flags on for everyone. Knows nothing about the visitor: no cookies, no context. */
async function features(): Promise<Result> {
  const loaded = await flagSource();
  return {
    statusCode: 200,
    // Shared caches may keep it: it is the same for every visitor. Not cached while nothing could be read.
    headers: { 'cache-control': loaded ? 'public, max-age=30' : 'no-store', 'content-type': 'application/json' },
    body: JSON.stringify({ features: enabledFlags(undefined, loaded) }),
  };
}

export const routes: Routes = {
  // Who the caller is, what they may do and which features are on for them,
  // straight from the authorizer's context (no table read).
  'GET /api/me': {
    auth: 'authenticated',
    handle: ({ principal }) =>
      json(200, { sub: principal.sub, permissions: [...principal.permissions].sort(), features: [...principal.features].sort() }),
  },
  'GET /api/features': { body: false, handle: () => features() },
  'GET /api/profile': { auth: 'authenticated', handle: async ({ principal }) => json(200, view(await requireProfile(principal.sub))) },
  'PATCH /api/profile': {
    auth: 'authenticated',
    handle: async ({ principal, body }) => json(200, view(await patch(principal.sub, body))),
  },
};

export const handler = api(routes);

async function requireProfile(sub: string): Promise<Profile> {
  const profile = await getProfile(sub);
  if (!profile) throw new HttpError(404, 'no_profile', 'No profile found. Sign out and sign in again.');
  return profile;
}

function name(body: Record<string, unknown>, key: string): string | undefined {
  if (!(key in body)) return undefined;
  const value = body[key];
  if (typeof value !== 'string' || !value.trim() || value.length > 100) {
    throw new HttpError(400, 'invalid_' + key, 'Names must be 1 to 100 characters.');
  }
  return value.trim();
}

async function patch(sub: string, body: Record<string, unknown>): Promise<Profile> {
  const changes: ProfileChanges = { givenName: name(body, 'givenName'), familyName: name(body, 'familyName') };
  if ('commsOptIn' in body) {
    if (typeof body.commsOptIn !== 'boolean') throw new HttpError(400, 'invalid_commsOptIn', 'commsOptIn must be true or false.');
    changes.commsOptIn = body.commsOptIn;
  }

  const current = await requireProfile(sub);
  if (changes.commsOptIn === true && !current.emailVerified) {
    throw new HttpError(409, 'email_unverified', 'Verify your email address before opting in to email.');
  }
  if (changes.commsOptIn !== undefined && changes.commsOptIn !== current.commsOptIn) {
    // Update the SES subscription first: if it fails, the stored preference is unchanged.
    await setSubscription(current.email, changes.commsOptIn);
  }
  const updated = await updateProfile(sub, changes);
  count('event', 'profile.updated');
  return updated;
}

/** Mirrors the preference into the SES contact list topic that update emails are sent to. */
async function setSubscription(email: string, optIn: boolean): Promise<void> {
  const TopicPreferences = [{ TopicName: config.contactTopic, SubscriptionStatus: optIn ? 'OPT_IN' : 'OPT_OUT' } as const];
  try {
    await ses.send(new UpdateContactCommand({ ContactListName: config.contactList, EmailAddress: email, TopicPreferences, UnsubscribeAll: false }));
  } catch (err) {
    if (!(err instanceof Error && err.name === 'NotFoundException')) throw err;
    if (!optIn) return; // Nothing to withdraw.
    await ses.send(new CreateContactCommand({ ContactListName: config.contactList, EmailAddress: email, TopicPreferences, UnsubscribeAll: false }));
  }
}

function initials(p: Profile): string {
  const letters = [p.givenName, p.familyName].map((n) => n?.trim()?.[0] ?? '').join('');
  return (letters || p.email?.[0] || '?').toUpperCase();
}

function view(p: Profile) {
  return {
    email: p.email,
    emailVerified: p.emailVerified,
    givenName: p.givenName,
    familyName: p.familyName,
    initials: initials(p),
    provider: p.provider,
    mfaEnabled: p.mfaEnabled === true,
    commsOptIn: p.commsOptIn,
    commsUpdatedAt: p.commsUpdatedAt ?? null,
    createdAt: p.createdAt,
  };
}
