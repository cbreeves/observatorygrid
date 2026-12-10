// GET /api/costs (docs/design/platform-costs.md §4, §5): the latest costs snapshot, shaped for
// the page. Served by its own function whose role may only read CostsTable: it has no Cost
// Explorer permission (only CostsFetchFunction does).
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand } from '@aws-sdk/lib-dynamodb';
import { config } from '../lib/config.ts';
import { costsView, LATEST_SK, parseSnapshot, SNAPSHOT_PK } from '../lib/costs.ts';
import { json } from '../lib/http.ts';
import { api, type ApiOptions, type Routes } from '../lib/middleware.ts';

export interface CostsDeps {
  /** The LATEST snapshot item, or undefined before the first fetch. */
  latest: () => Promise<Record<string, unknown> | undefined>;
}

let doc: DynamoDBDocumentClient | undefined;

const defaultDeps: CostsDeps = {
  async latest() {
    doc ??= DynamoDBDocumentClient.from(new DynamoDBClient({}));
    const out = await doc.send(new GetCommand({ TableName: config.costsTable, Key: { pk: SNAPSHOT_PK, sk: LATEST_SK } }));
    return out.Item;
  },
};

export function costsRoutes(deps: () => CostsDeps): Routes {
  return {
    'GET /api/costs': {
      auth: 'authenticated',
      flag: 'costs',
      async handle() {
        const snapshot = parseSnapshot(await deps().latest());
        if (!snapshot) {
          return json(503, { error: 'not_yet_available', message: 'Platform costs are not available yet. Please try again later.' });
        }
        return json(200, costsView(snapshot));
      },
    },
  };
}

export const routes = costsRoutes(() => defaultDeps);

/** The handler; `deps` and `flags` replace the CostsTable and AuthzTable readers (tests). */
export function createHandler(deps: () => CostsDeps = () => defaultDeps, flags?: ApiOptions['flags']) {
  return api(costsRoutes(deps), { flags });
}

export const handler = createHandler();
