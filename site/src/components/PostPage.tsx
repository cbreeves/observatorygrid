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
      <p className="published">
        Published <time dateTime={post.published}>{dateFormat.format(new Date(post.published))}</time>.
        <br />
        Charles Reeves
        <br />
        <a href="mailto:charles.reeves@clearscale.com">charles.reeves@clearscale.com</a>
      </p>
      <h1>{post.title}</h1>
      <div dangerouslySetInnerHTML={{ __html: post.html }} />
    </article>
  );
}
