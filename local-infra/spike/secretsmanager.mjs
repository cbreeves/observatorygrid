// SPDX-License-Identifier: Apache-2.0
// Secrets Manager: getClientSecret() in api/src/lib/cognito.ts (SecretId is the ARN).
import { RUN_ID, assert, check, client, sdk, summary } from './lib.mjs';

const { SecretsManagerClient, CreateSecretCommand, GetSecretValueCommand } = sdk('@aws-sdk/client-secrets-manager');
const sm = client(SecretsManagerClient);

let arn;
await check('CreateSecret', 'seed: the app client secret', async () => {
  const out = await sm.send(new CreateSecretCommand({ Name: `spike/client-secret-${RUN_ID}`, SecretString: 'not-a-real-secret' }));
  arn = out.ARN;
  assert(arn?.startsWith('arn:aws:secretsmanager:us-east-1:'), `ARN: ${arn}`);
});
await check('GetSecretValue', 'SecretId = ARN, SecretString', async () => {
  const out = await sm.send(new GetSecretValueCommand({ SecretId: arn }));
  assert(out.SecretString === 'not-a-real-secret', 'mismatch');
});
await check('GetSecretValue', 'unknown secret → ResourceNotFoundException', async () => {
  try {
    await sm.send(new GetSecretValueCommand({ SecretId: `spike/missing-${RUN_ID}` }));
  } catch (err) {
    assert(err.name === 'ResourceNotFoundException', err.name);
    return;
  }
  throw new Error('no error');
});
summary();
