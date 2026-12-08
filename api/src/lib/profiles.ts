// User profiles: the source of truth for display names and communication
// preferences. Cognito owns credentials and the verified email address.
import { DeleteCommand, GetCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { config } from './config.ts';
import { ddb } from './sessions.ts';

/** Bump when the opt-in wording on the profile page changes. */
export const CONSENT_VERSION = '2026-12-08';

export interface Profile {
  sub: string;
  email: string;
  emailVerified: boolean;
  givenName: string;
  familyName: string;
  provider: string;
  /** Mirrors Cognito's TOTP setting; refreshed at every sign-in and on change. */
  mfaEnabled?: boolean;
  commsOptIn: boolean;
  commsUpdatedAt?: string;
  commsConsentVersion?: string;
  createdAt: string;
  updatedAt: string;
}

export interface IdentityClaims {
  sub: string;
  email: string;
  emailVerified: boolean;
  givenName: string;
  familyName: string;
  provider: string;
  mfaEnabled: boolean;
}

/**
 * Called on every sign-in. Creates the profile on first sign-in (names from the
 * sign-up form or the social provider) and keeps the email in step with Cognito
 * afterwards, without overwriting names the user has since edited.
 */
export async function upsertProfileFromSignIn(c: IdentityClaims): Promise<void> {
  const at = new Date().toISOString();
  await ddb.send(
    new UpdateCommand({
      TableName: config.profileTable,
      Key: { sub: c.sub },
      UpdateExpression:
        'SET email = :email, emailVerified = :verified, provider = :provider, mfaEnabled = :mfa, ' +
        'givenName = if_not_exists(givenName, :given), familyName = if_not_exists(familyName, :family), ' +
        'commsOptIn = if_not_exists(commsOptIn, :false), createdAt = if_not_exists(createdAt, :at), ' +
        'lastSignInAt = :at, updatedAt = if_not_exists(updatedAt, :at)',
      ExpressionAttributeValues: {
        ':email': c.email,
        ':verified': c.emailVerified,
        ':provider': c.provider,
        ':mfa': c.mfaEnabled,
        ':given': c.givenName,
        ':family': c.familyName,
        ':false': false,
        ':at': at,
      },
    }),
  );
}

export async function getProfile(sub: string): Promise<Profile | undefined> {
  const { Item } = await ddb.send(new GetCommand({ TableName: config.profileTable, Key: { sub } }));
  return Item as Profile | undefined;
}

export async function setMfaEnabled(sub: string, enabled: boolean): Promise<void> {
  await ddb.send(
    new UpdateCommand({
      TableName: config.profileTable,
      Key: { sub },
      UpdateExpression: 'SET mfaEnabled = :mfa, mfaUpdatedAt = :at, updatedAt = :at',
      ConditionExpression: 'attribute_exists(#sub)',
      ExpressionAttributeNames: { '#sub': 'sub' },
      ExpressionAttributeValues: { ':mfa': enabled, ':at': new Date().toISOString() },
    }),
  );
}

export interface ProfileChanges {
  givenName?: string;
  familyName?: string;
  commsOptIn?: boolean;
}

export async function updateProfile(sub: string, changes: ProfileChanges): Promise<Profile> {
  const at = new Date().toISOString();
  const sets = ['updatedAt = :at'];
  const values: Record<string, unknown> = { ':at': at };
  if (changes.givenName !== undefined) {
    sets.push('givenName = :given');
    values[':given'] = changes.givenName;
  }
  if (changes.familyName !== undefined) {
    sets.push('familyName = :family');
    values[':family'] = changes.familyName;
  }
  if (changes.commsOptIn !== undefined) {
    // Keep a record of when and under which wording consent was given or withdrawn.
    sets.push('commsOptIn = :optIn', 'commsUpdatedAt = :at', 'commsConsentVersion = :version');
    values[':optIn'] = changes.commsOptIn;
    values[':version'] = CONSENT_VERSION;
  }
  const { Attributes } = await ddb.send(
    new UpdateCommand({
      TableName: config.profileTable,
      Key: { sub },
      UpdateExpression: 'SET ' + sets.join(', '),
      ConditionExpression: 'attribute_exists(#sub)',
      ExpressionAttributeNames: { '#sub': 'sub' },
      ExpressionAttributeValues: values,
      ReturnValues: 'ALL_NEW',
    }),
  );
  return Attributes as Profile;
}

/** Removes the profile. Point-in-time recovery copies age out within 30 days (api.yaml). */
export async function deleteProfile(sub: string): Promise<void> {
  await ddb.send(new DeleteCommand({ TableName: config.profileTable, Key: { sub } }));
}
