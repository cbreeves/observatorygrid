import apiSecurityArchitectures from './api-security-architectures.html?raw';
import apiSecurityFoundations from './api-security-foundations.html?raw';
import apiSecurityObservatoryGrid from './api-security-observatorygrid.html?raw';
import federatingCognito from './federating-cognito-with-social-providers.html?raw';
// import foundation from './establishing-the-static-foundation.html?raw';
import foundationCloudFormation from './establishing-the-foundation-with-cloudformation.html?raw';

export interface Post {
  slug: string;
  title: string;
  description: string;
  /** ISO 8601 publication date. */
  published: string;
  html: string;
}

// Newest first. Each post body is a trusted HTML fragment authored in this repository.
export const posts: Post[] = [
  {
    slug: 'federating-cognito-with-social-providers',
    title: 'Federating Cognito with Google, Facebook, and Apple',
    description:
      'What Google, Facebook, and Apple each require before Cognito can federate with them, the console settings that matter, and the CloudFormation side.',
    published: '2026-12-08',
    html: federatingCognito,
  },
  {
    slug: 'api-security-observatorygrid',
    title: 'API Security on AWS: The ObservatoryGrid Architecture',
    description:
      'The requirements, pattern selections, AWS design, and CloudFormation infrastructure behind ObservatoryGrid registration, sign-in, and profiles: server-side Cognito exchange, KMS-backed encrypted JWTs, and opt-in email.',
    published: '2026-12-08',
    html: apiSecurityObservatoryGrid,
  },
  {
    slug: 'api-security-architectures',
    title: 'API Security on AWS: Beyond Stateless Authorization',
    description:
      'Six architectures for securing APIs on AWS beyond native Cognito JWT validation: encrypted tokens, revocation stores, opaque tokens, Backend for Frontend, and dynamic resource authorization.',
    published: '2026-12-03',
    html: apiSecurityArchitectures,
  },
  {
    slug: 'api-security-foundations',
    title: 'API Security on AWS: Understanding JWTs, OAuth 2.0, and Cognito',
    description:
      'How signed and encrypted JWTs, OAuth 2.0, and OpenID Connect work, what Cognito and API Gateway provide natively, and the limits of stateless token validation.',
    published: '2026-12-03',
    html: apiSecurityFoundations,
  },
  {
    slug: 'establishing-the-foundation-with-cloudformation',
    title: 'Establishing the ObservatoryGrid Foundation with CloudFormation',
    description:
      'Building the initial ObservatoryGrid AWS foundation with delegated DNS, CloudFront, private S3, ACM, KMS, and CloudFormation.',
    published: '2026-10-11',
    html: foundationCloudFormation,
  },
  // {
  //   slug: 'establishing-the-static-foundation',
  //   title: 'Establishing the ObservatoryGrid Foundation',
  //   description:
  //     'Building the initial ObservatoryGrid AWS foundation with delegated DNS, CloudFront, private S3, ACM, KMS, and Terraform.',
  //   published: '2026-10-11',
  //   html: foundation,
  // },
];

export function findPost(slug: string | undefined): Post | undefined {
  return posts.find((post) => post.slug === slug);
}
