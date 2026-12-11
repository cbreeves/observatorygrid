// SPDX-License-Identifier: Apache-2.0
// Inspection on arrival (docs/design/request-responses.md §6): the observations bucket's S3 event for each object
// created under responses/ runs lib/inspection.ts on every record and logs the response id and the outcome only.
import { S3Client } from '@aws-sdk/client-s3';
import { config } from '../lib/config.ts';
import { inspect, type InspectDeps, type InspectResult, type S3EventLike } from '../lib/inspection.ts';
import { ddb } from '../lib/sessions.ts';

export * from '../lib/inspection.ts';

// ------------------------------------------------------------ wiring

let production: InspectDeps | undefined;

function productionDeps(): InspectDeps {
  production ??= {
    db: ddb,
    s3: new S3Client({ requestChecksumCalculation: 'WHEN_REQUIRED', responseChecksumValidation: 'WHEN_REQUIRED' }),
    tables: { responses: config.responsesTable, requests: config.requestsTable },
    bucket: config.observationsBucket,
    clock: Date.now,
  };
  return production;
}

export async function handler(event: S3EventLike): Promise<InspectResult> {
  return inspect(productionDeps(), event);
}
