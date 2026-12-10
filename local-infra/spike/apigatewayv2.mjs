// SPDX-License-Identifier: Apache-2.0
// API Gateway v2: the admin Routes tab (api/src/handlers/admin.ts, GetRoutes with paging).
import { RUN_ID, assert, check, client, sdk, summary } from './lib.mjs';

const { ApiGatewayV2Client, CreateApiCommand, CreateAuthorizerCommand, CreateRouteCommand, GetRoutesCommand } = sdk('@aws-sdk/client-apigatewayv2');
const apigw = client(ApiGatewayV2Client);

let apiId;
let authorizerId;
const routes = ['GET /api/me', 'POST /api/auth/login', 'GET /api/admin/routes', 'ANY /api/admin/{proxy+}'];
await check('CreateApi', 'seed: HTTP API', async () => {
  const out = await apigw.send(new CreateApiCommand({ Name: `spike-${RUN_ID}`, ProtocolType: 'HTTP' }));
  apiId = out.ApiId;
});
await check('CreateAuthorizer', 'seed: REQUEST, simple responses', async () => {
  const out = await apigw.send(new CreateAuthorizerCommand({
    ApiId: apiId, Name: 'session', AuthorizerType: 'REQUEST', AuthorizerPayloadFormatVersion: '2.0',
    EnableSimpleResponses: true, IdentitySource: ['$request.header.Authorization'],
    AuthorizerUri: 'arn:aws:apigateway:us-east-1:lambda:path/2015-03-31/functions/arn:aws:lambda:us-east-1:000000000000:function:authorizer/invocations',
  }));
  authorizerId = out.AuthorizerId;
});
await check('CreateRoute', 'seed: routes with and without the authorizer', async () => {
  for (const [i, key] of routes.entries()) {
    await apigw.send(new CreateRouteCommand({
      ApiId: apiId, RouteKey: key,
      ...(i % 2 === 0 ? { AuthorizationType: 'CUSTOM', AuthorizerId: authorizerId } : { AuthorizationType: 'NONE' }),
    }));
  }
});
await check('GetRoutes', "MaxResults '100', NextToken loop, RouteKey/AuthorizationType", async () => {
  const seen = [];
  let token;
  do {
    const out = await apigw.send(new GetRoutesCommand({ ApiId: apiId, MaxResults: '100', NextToken: token }));
    for (const r of out.Items ?? []) seen.push(r);
    token = out.NextToken;
  } while (token);
  assert(seen.length === routes.length, `${seen.length} routes`);
  const me = seen.find((r) => r.RouteKey === 'GET /api/me');
  assert(me?.AuthorizationType === 'CUSTOM' && me.AuthorizerId === authorizerId, `GET /api/me: ${JSON.stringify(me)}`);
});
summary();
