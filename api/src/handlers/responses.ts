// SPDX-License-Identifier: Apache-2.0
// Responses to science requests (docs/design/request-responses.md §10). Placeholder until T-072:
// the function, its role and the observations bucket exist (T-071), but it serves no route yet, so
// every request it could receive is answered 404 by the middleware. Routes arrive behind the
// `responses` flag with T-072.
import type { Routes } from '../lib/middleware.ts';
import { api } from '../lib/middleware.ts';

export const routes: Routes = {};
export const handler = api(routes);
