import foundation from './establishing-the-static-foundation.html?raw';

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
