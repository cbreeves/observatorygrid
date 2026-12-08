// Profile API. Reached only through the JWE authorizer, which supplies the
// caller's Cognito subject; the profile itself lives in DynamoDB.
import type { APIGatewayProxyEventV2WithLambdaAuthorizer } from 'aws-lambda';
import { CreateContactCommand, SESv2Client, UpdateContactCommand } from '@aws-sdk/client-sesv2';
import { config } from '../lib/config.ts';
import { errorResult, HttpError, json, readJson, type Result } from '../lib/http.ts';
import { getProfile, updateProfile, type Profile, type ProfileChanges } from '../lib/profiles.ts';

type Event = APIGatewayProxyEventV2WithLambdaAuthorizer<{ sub: string; username: string }>;

const ses = new SESv2Client({});

export async function handler(event: Event): Promise<Result> {
  try {
    const sub = event.requestContext.authorizer.lambda.sub;
    switch (event.routeKey) {
      case 'GET /api/profile':
        return json(200, view(await requireProfile(sub)));
      case 'PATCH /api/profile':
        return json(200, view(await patch(sub, readJson(event))));
      default:
        return json(404, { error: 'not_found' });
    }
  } catch (err) {
    return errorResult(err);
  }
}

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
  return updateProfile(sub, changes);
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
