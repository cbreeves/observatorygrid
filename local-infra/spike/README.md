# Emulator compatibility spike (T-031)

Kept as the record behind `docs/design/local-infra.md` §2.1. Each script runs the
AWS SDK commands our API uses, with the arguments copied from `api/src`, against
each candidate emulator in Docker, and prints one JSON line per check.

```
npm --prefix api ci              # the spike uses the API's own SDK versions
local-infra/spike/run.sh         # all services; or e.g. `run.sh cognito kms`
```

`run.sh` starts the pinned images (ports bound to 127.0.0.1 only), runs every
script against every candidate, prints the matrix, and removes the containers.
Output goes to `build/spike/`: `matrix.md`, `results.jsonl`, and each emulator's log.
It takes about 20 seconds once the images (about 1.7 GB) are pulled.

| File | Tests |
| --- | --- |
| `cognito.mjs` | every Cognito command, sign-in with `SECRET_HASH`, refresh, TOTP MFA, `cognito:groups`, token verification with `aws-jwt-verify` (and its failure paths) |
| `kms.mjs` | RSA-2048 `GetPublicKey` and `Decrypt` (`RSAES_OAEP_SHA_256`) of a CEK wrapped by `api/src/lib/jwe.ts`; symmetric `Encrypt`/`Decrypt` with encryption context; aliases |
| `dynamodb.mjs` | the five tables' keys and GSIs from `infrastructure/api.yaml`; conditional writes, `ADD`, transactions, sparse and `INCLUDE` GSIs, paging |
| `sesv2.mjs` | `SendEmail` with a configuration set, contact list calls, reading captured mail back |
| `cloudwatch.mjs` | `GetMetricData` as the Usage tab builds it (Sum, Average, p50, Maximum) over `PutMetricData`-seeded `AWS/Lambda` data |
| `apigatewayv2.mjs` | `GetRoutes` with paging |
| `secretsmanager.mjs` | `GetSecretValue` by ARN |
| `moto_gap_shim.py` | prototype of the proposed fallback: a proxy in front of Moto that fills Moto's three gaps (see its docstring) |

Safety: clients are created as the API creates them (`new XClient({})`), so the
SDK must find the emulator through `AWS_ENDPOINT_URL_<SERVICE>`. `lib.mjs` adds
a middleware that refuses any request not addressed to localhost, and `run.sh`
uses dummy credentials and hides `~/.aws`. Nothing here talks to AWS.

The spike is not part of `tools/ci.sh` (it needs Docker).
