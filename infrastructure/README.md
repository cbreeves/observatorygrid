# ObservatoryGrid infrastructure

CloudFormation templates for ObservatoryGrid, in two stacks:

| Template | Region | Contents |
| --- | --- | --- |
| `certificate.yaml` | `us-east-1` | ACM certificate for `observatorygrid.space` and `www.observatorygrid.space`, DNS-validated in the existing hosted zone. CloudFront requires its certificate in `us-east-1`. |
| `hosting.yaml` | `us-east-2` | Private, KMS-encrypted, versioned S3 bucket; CloudFront distribution with Origin Access Control; Route 53 A/AAAA aliases for both names. |

Commands below use the `ObservatoryGrid-AdminAccess` profile. Credentials stay in
your local AWS configuration. Run them from the repository root.

## Deploy

```sh
export AWS_PROFILE=ObservatoryGrid-AdminAccess
ZONE_ID=$(aws route53 list-hosted-zones-by-name --dns-name observatorygrid.space \
  --query 'HostedZones[?Name==`observatorygrid.space.` && !Config.PrivateZone].Id | [0]' --output text | cut -d/ -f3)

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
- Access logging, WAF, and paid Shield Advanced are not configured.

## Migrating from Terraform

The live site was originally deployed with Terraform, whose local state is in
`infrastructure/terraform.tfstate` (ignored by Git). The CloudFormation stacks
create resources with the same names (bucket, KMS alias, OAC, CloudFront
aliases, DNS records, certificate validation records), so the Terraform
resources must be destroyed first. Expect the site to be unavailable from the
destroy until the hosting stack finishes deploying, typically 15–30 minutes.

1. Check out the last Terraform revision alongside this one and copy the state
   into it:

   ```sh
   git worktree add ../observatorygrid-terraform main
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
