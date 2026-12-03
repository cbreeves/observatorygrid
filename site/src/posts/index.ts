import foundation from './establishing-the-static-foundation.html?raw';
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
    slug: 'establishing-the-foundation-with-cloudformation',
    title: 'Establishing the ObservatoryGrid Foundation with CloudFormation',
    description:
      'Building the initial ObservatoryGrid AWS foundation with delegated DNS, CloudFront, private S3, ACM, KMS, and CloudFormation.',
    published: '2026-12-03',
    html: foundationCloudFormation,
  },
  {
    slug: 'establishing-the-static-foundation',
    title: 'Establishing the ObservatoryGrid Foundation',
    description:
      'Building the initial ObservatoryGrid AWS foundation with delegated DNS, CloudFront, private S3, ACM, KMS, and Terraform.',
    published: '2026-10-11',
    html: foundation,
  },
];

export function findPost(slug: string | undefined): Post | undefined {
  return posts.find((post) => post.slug === slug);
}
