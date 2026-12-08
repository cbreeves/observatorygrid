# ObservatoryGrid infrastructure

CloudFormation templates for ObservatoryGrid:

| Template | Region | Contents |
| --- | --- | --- |
| `certificate.yaml` | `us-east-1` | ACM certificate for `observatorygrid.space` and `www.observatorygrid.space`, DNS-validated in the existing hosted zone. CloudFront requires its certificate in `us-east-1`. |
| `hosting.yaml` | `us-east-2` | Private, KMS-encrypted, versioned S3 bucket; CloudFront distribution with Origin Access Control, a CSP response-headers policy, and a viewer-request function (www → apex redirect, SPA routing); Route 53 A/AAAA aliases. Routes `/api/*` to the API once `ApiOriginDomainName` is set. |
| `email.yaml` | `us-east-2` | SES domain identity (Easy DKIM, `mail.` MAIL FROM), TLS-only configuration set with bounce/complaint suppression, and an opt-in-only contact list for updates. |
| `identity.yaml` | `us-east-2` | Cognito user pool (email sign-in, mail through SES), optional Google/Facebook/Apple federation, and a confidential app client whose secret is kept in Secrets Manager. |
| `artifacts.yaml` | `us-east-2` | Private bucket for packaged Lambda code. |
| `api.yaml` | `us-east-2` | HTTP API, auth/profile/authorizer Lambdas, KMS keys (RSA for JWE, symmetric for data), and DynamoDB tables for profiles and sessions. |

Commands below use the `ObservatoryGrid-AdminAccess` profile. Credentials stay in
your local AWS configuration. Run them from the repository root.

## Deploy

```sh
export AWS_PROFILE=ObservatoryGrid-AdminAccess
ZONE_ID=$(aws route53 list-hosted-zones-by-name --dns-name observatorygrid.space \
  --query 'HostedZones[?Name==`observatorygrid.space.` && Config.PrivateZone==`false`].Id | [0]' --output text | cut -d/ -f3)
echo "Hosted zone: $ZONE_ID"   # must start with Z; stop here if it is empty or None

aws cloudformation deploy --region us-east-1 \
  --stack-name observatorygrid-certificate \
  --template-file infrastructure/certificate.yaml \
  --parameter-overrides HostedZoneId="$ZONE_ID" \
  --tags Project=ObservatoryGrid ManagedBy=CloudFormation

CERT_ARN=$(aws cloudformation describe-stacks --region us-east-1 \
  --stack-name observatorygrid-certificate \
  --query "Stacks[0].Outputs[?OutputKey=='CertificateArn'].OutputValue" --output text)

aws cloudformation deploy --region us-east-2 \
  --stack-name observatorygrid-hosting \
  --template-file infrastructure/hosting.yaml \
  --parameter-overrides HostedZoneId="$ZONE_ID" CertificateArn="$CERT_ARN" \
  --tags Project=ObservatoryGrid ManagedBy=CloudFormation
```

Add `--no-execute-changeset` to review a change set before applying it. Validate
locally with `cfn-lint infrastructure/*.yaml`.

## Publish the site

```sh
output() {
  aws cloudformation describe-stacks --region us-east-2 --stack-name observatorygrid-hosting \
    --query "Stacks[0].Outputs[?OutputKey=='$1'].OutputValue" --output text
}

npm --prefix site ci
npm --prefix site run build
aws s3 sync site/dist/ "s3://$(output SiteBucketName)/" --delete
aws cloudfront create-invalidation --distribution-id "$(output CloudFrontDistributionId)" --paths '/*'
```

The site is a React single-page app. CloudFront answers any path without a
matching object (S3 returns 403 to OAC requests for missing keys) with
`/index.html` and status 200, and the app's router renders the page or its
own not-found view.

## Application stacks

The application adds registration and sign-in (email/password on the site's
own pages, or Google, Facebook, or Apple), a profile page, and an email opt-in.
Deploy in this order. Each step builds on the exports of the one before.

### 1. Email (SES)

```sh
aws cloudformation deploy --region us-east-2 \
  --stack-name observatorygrid-email \
  --template-file infrastructure/email.yaml \
  --parameter-overrides HostedZoneId="$ZONE_ID" \
  --tags Project=ObservatoryGrid ManagedBy=CloudFormation

# Wait for DKIM to verify (usually minutes) before deploying identity.yaml.
aws sesv2 get-email-identity --region us-east-2 --email-identity observatorygrid.space \
  --query '{verified:VerifiedForSendingStatus,dkim:DkimAttributes.Status,mailFrom:MailFromAttributes.MailFromDomainStatus}'
```

The account's SES is in the **sandbox** in `us-east-2`: it can only send to
verified addresses, 200 a day. Until production access is granted, only
verified recipients receive verification codes, so registration works only for
them. Request production access in the SES console (Account dashboard →
Request production access) before opening registration.

The apex MX and SPF records belong to Google Workspace and are not changed. The
existing SPF already includes `amazonses.com`. A DMARC record is not created;
add `_dmarc` when you are ready, since it affects Google-sent mail too.

### 2. Social providers (optional, any subset)

Create each provider's app first. Use this redirect URI for all of them (it is
also the identity stack's `SocialRedirectUri` output):
`https://observatorygrid.auth.us-east-2.amazoncognito.com/oauth2/idpresponse`.

| Provider | Console setup | Secret to store in `us-east-2` |
| --- | --- | --- |
| Google | Google Cloud → APIs & Services → Credentials → OAuth client ID (Web). Authorized JavaScript origin: `https://observatorygrid.auth.us-east-2.amazoncognito.com`. | `observatorygrid/idp/google` with key `client_secret` |
| Facebook | Meta for Developers → app with Facebook Login. Valid OAuth redirect URI as above; App domain `amazoncognito.com`. | `observatorygrid/idp/facebook` with key `client_secret` (the app secret) |
| Apple | Apple Developer → Identifiers → Services ID with Sign in with Apple; return URL as above, domain `observatorygrid.auth.us-east-2.amazoncognito.com`. Create a Sign in with Apple key (.p8). Requires a paid developer account. | `observatorygrid/idp/apple` with key `private_key` (the .p8 contents) |

```sh
aws secretsmanager create-secret --region us-east-2 --name observatorygrid/idp/google \
  --secret-string '{"client_secret":"<from Google>"}'
```

### 3. Identity (Cognito)

```sh
aws cloudformation deploy --region us-east-2 \
  --stack-name observatorygrid-identity \
  --template-file infrastructure/identity.yaml \
  --parameter-overrides EnableGoogle=false EnableFacebook=false EnableApple=false \
  --tags Project=ObservatoryGrid ManagedBy=CloudFormation
```

To turn a provider on, redeploy with, for example,
`EnableGoogle=true GoogleClientId=<id>`, or
`EnableApple=true AppleServicesId=<id> AppleTeamId=<team> AppleKeyId=<key>`.
`CognitoDomainPrefix` (default `observatorygrid`) must be globally unused. If
it is taken, the redirect URIs above change with it.

The user pool has deletion protection and `DeletionPolicy: Retain`. Changing
`UsernameAttributes` or the schema replaces the pool and every account in it.

### 4. Artifacts bucket

```sh
aws cloudformation deploy --region us-east-2 \
  --stack-name observatorygrid-artifacts \
  --template-file infrastructure/artifacts.yaml \
  --tags Project=ObservatoryGrid ManagedBy=CloudFormation
```

### 5. API

```sh
npm --prefix api ci
npm --prefix api test
npm --prefix api run build

ARTIFACTS=$(aws cloudformation describe-stacks --region us-east-2 --stack-name observatorygrid-artifacts \
  --query "Stacks[0].Outputs[?OutputKey=='ArtifactsBucketName'].OutputValue" --output text)

aws cloudformation package --region us-east-2 \
  --template-file infrastructure/api.yaml \
  --s3-bucket "$ARTIFACTS" --s3-prefix api \
  --output-template-file api/dist/api.packaged.yaml

aws cloudformation deploy --region us-east-2 \
  --stack-name observatorygrid-api \
  --template-file api/dist/api.packaged.yaml \
  --capabilities CAPABILITY_IAM \
  --tags Project=ObservatoryGrid ManagedBy=CloudFormation
```

### 6. Route `/api/*` through CloudFront

Redeploy the hosting stack with the API's origin domain, then publish the site:

```sh
API_ORIGIN=$(aws cloudformation describe-stacks --region us-east-2 --stack-name observatorygrid-api \
  --query "Stacks[0].Outputs[?OutputKey=='ApiOriginDomainName'].OutputValue" --output text)

aws cloudformation deploy --region us-east-2 \
  --stack-name observatorygrid-hosting \
  --template-file infrastructure/hosting.yaml \
  --parameter-overrides HostedZoneId="$ZONE_ID" CertificateArn="$CERT_ARN" ApiOriginDomainName="$API_ORIGIN" \
  --tags Project=ObservatoryGrid ManagedBy=CloudFormation
```

### How sign-in and the encrypted tokens work

- The browser never holds a Cognito token. The auth Lambda signs users in as a
  confidential client: `AdminInitiateAuth` for email/password, and the OAuth
  code exchange (with PKCE and a browser-bound `state`) for social sign-in.
- The Cognito refresh token stays server-side in the auth table, encrypted
  under the data key with an encryption context bound to its session record.
  The browser gets only a random session ID in a `__Host-og_session` cookie
  (`HttpOnly`, `Secure`, `SameSite=Lax`); the table stores its SHA-256.
- For API calls the browser gets a nested JWE: the Cognito access token,
  encrypted with `RSA-OAEP-256` + `A256GCM` under the public half of a KMS RSA
  key. It is held in page memory only and refreshed a minute before its inner
  token's 15-minute expiry.
- The API Gateway Lambda authorizer decrypts the content key with KMS (the
  private key never leaves KMS), then verifies the inner token's signature,
  issuer, client, `token_use`, and expiry with `aws-jwt-verify`. The authorizer
  result is not cached by default (`AuthorizerCacheSeconds=0`).
- State-changing auth routes require an `x-og-request` header and a matching
  `Origin`, on top of `SameSite=Lax`.
- Profiles (names, provider, email-consent history) live in the profile table,
  keyed by Cognito `sub`. Opting in also writes the address to the SES contact
  list's `updates` topic, which defaults to opted out.
- Signing out revokes the refresh token and deletes the session. An
  already-issued JWE remains valid until its inner token expires (at most 15
  minutes); disabling a user takes effect at the next refresh.

## Design notes

- The bucket is never public. CloudFront reads it through Origin Access Control,
  granted by a bucket policy scoped to this distribution. The policy also denies
  any non-TLS request.
- S3 uses a customer-managed KMS key (`alias/observatorygrid-site`) with
  automatic rotation and S3 Bucket Keys. The key policy grants decrypt only to
  this distribution and enables account IAM permissions for administrators and
  uploaders. Upload identities need `kms:GenerateDataKey` (and `kms:Decrypt` for
  multipart uploads) in addition to S3 permissions.
- The bucket and key have `DeletionPolicy: Retain`, so deleting the stack
  leaves them in place.
- The CloudFront origin domain is built from the bucket's deterministic name
  rather than a reference to the bucket. The key policy references the
  distribution and the bucket references the key, so a direct reference would
  be circular.
- The viewer-request function serves `index.html` for paths without a file
  extension (outside `/api/`), replacing distribution-wide custom error
  responses that would also have rewritten API errors into 200s. It also
  redirects `www` to the apex so the host-only session cookie has one home.
- Access logging, WAF, and paid Shield Advanced are not configured. The API's
  sign-up, sign-in, and email-sending routes have tighter stage throttling.

## Migrating from Terraform

The live site was originally deployed with Terraform, whose local state is in
`infrastructure/terraform.tfstate` (ignored by Git). The CloudFormation stacks
create resources with the same names (bucket, KMS alias, OAC, CloudFront
aliases, DNS records, certificate validation records), so the Terraform
resources must be destroyed first. Expect the site to be unavailable from the
destroy until the hosting stack finishes deploying, typically 15–30 minutes.

1. Check out the last Terraform revision (`ce75fbc`, the parent of the commit
   that removed Terraform) alongside this one and copy the state into it. Use
   the commit rather than a branch name: a local `main` that hasn't been pulled
   may predate the Terraform configuration.

   ```sh
   git worktree add --detach ../observatorygrid-terraform b9fa1f4^
   cp infrastructure/terraform.tfstate ../observatorygrid-terraform/infrastructure/
   terraform -chdir=../observatorygrid-terraform/infrastructure init
   ```

2. Empty the bucket, including all object versions and delete markers. The
   Terraform bucket has no `force_destroy`, so destroy fails on a non-empty
   bucket. Use the S3 console's **Empty** action, or delete versions with the CLI.

3. Run `terraform -chdir=../observatorygrid-terraform/infrastructure destroy`
   and review the plan before confirming. The old KMS key enters its 30-day
   pending-deletion window; its alias is released immediately.

4. Deploy both stacks and publish the site as described above.

5. Remove the worktree (`git worktree remove ../observatorygrid-terraform`) and
   delete `infrastructure/terraform.tfstate` and `infrastructure/.terraform/`.
