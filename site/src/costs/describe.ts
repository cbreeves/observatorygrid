// SPDX-License-Identifier: Apache-2.0
// Plain one-line descriptions of AWS services (docs/design/platform-costs.md §5). Static: a service
// not listed here gets the generic line.
const DESCRIPTIONS: Record<string, string> = {
  'AWS Lambda': 'runs the API',
  'Amazon API Gateway': 'receives requests to the API',
  'Amazon DynamoDB': 'stores the site’s data',
  'Amazon Cognito': 'handles sign-in and accounts',
  'Amazon CloudFront': 'delivers the site to browsers',
  'Amazon Simple Storage Service': 'stores the site’s files',
  'Amazon Route 53': 'the domain name and DNS',
  'AWS Key Management Service': 'keeps encryption keys',
  'Amazon CloudWatch': 'logs and metrics',
  'AmazonCloudWatch': 'logs and metrics',
  'AWS Secrets Manager': 'keeps secrets',
  'Amazon Simple Email Service': 'sends email',
  'Amazon EventBridge': 'runs scheduled jobs',
  'Amazon Elastic Container Registry (ECR)': 'stores container images',
  'AWS Cost Explorer': 'reads this cost data',
  'AWS WAF': 'blocks abusive requests',
  'Tax': 'tax on the bill',
};

export const GENERIC_DESCRIPTION = 'an AWS service used by the platform';
export const OTHER_DESCRIPTION = 'services each under 1 % of the month’s usage';

export function describeService(name: string, count?: number): string {
  if (name === 'Other') return count ? `${count} ${OTHER_DESCRIPTION}` : OTHER_DESCRIPTION;
  return DESCRIPTIONS[name] ?? GENERIC_DESCRIPTION;
}
