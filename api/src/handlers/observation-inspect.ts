// SPDX-License-Identifier: Apache-2.0
// Inspection on arrival (docs/design/request-responses.md §6), started by the observations
// bucket's S3 event for each object created under responses/. Placeholder until T-074: it only
// counts the records. Object keys hold observers' file names, so neither keys nor any other event
// field is logged.

/** The part of an S3 event notification this placeholder reads. */
export interface S3EventLike {
  Records?: unknown[];
}

export interface InspectResult {
  received: number;
}

export async function handler(event: S3EventLike): Promise<InspectResult> {
  const received = Array.isArray(event?.Records) ? event.Records.length : 0;
  console.log(JSON.stringify({ event: 'observation-inspect', received, inspected: 0 }));
  return { received };
}
