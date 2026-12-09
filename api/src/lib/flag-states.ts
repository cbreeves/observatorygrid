// Flag states for public routes (no authorizer): the same versioned AuthzStore
// cache the authorizer uses, loading only CONFIG/VERSION and the declared
// FLAG# items (docs/design/feature-flags.md §4). Created on first use, so a
// function without flagged public routes never reads AuthzTable.
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { AuthzStore } from './authz.ts';
import { config } from './config.ts';
import { FLAG_NAMES, type FlagStates } from './flags.ts';

let store: AuthzStore | undefined;

/** The cached flag states; undefined while nothing could be loaded (every flag reads as off). */
export async function publicFlagStates(): Promise<FlagStates | undefined> {
  store ??= new AuthzStore({
    db: DynamoDBDocumentClient.from(new DynamoDBClient({})),
    table: config.authzTable,
    flagNames: FLAG_NAMES,
    load: 'flags',
  });
  return (await store.snapshot())?.flags;
}
