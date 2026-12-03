import { useEffect } from 'react';
import { useParams } from 'react-router';
import { findPost } from '../posts';
import NotFound from './NotFound';

const dateFormat = new Intl.DateTimeFormat('en-US', { dateStyle: 'long', timeZone: 'UTC' });

export default function PostPage() {
  const post = findPost(useParams().slug);

  useEffect(() => {
    if (post) document.title = `${post.title} | ObservatoryGrid`;
  }, [post]);

  if (!post) return <NotFound />;

  return (
    <article className="post">
      <h1>{post.title}</h1>
      <p className="published">
        Published <time dateTime={post.published}>{dateFormat.format(new Date(post.published))}</time>.
      </p>
      <div dangerouslySetInnerHTML={{ __html: post.html }} />
    </article>
  );
}
