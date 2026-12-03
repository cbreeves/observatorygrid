import { Navigate, Route, Routes } from 'react-router';
import BlogNav from './components/BlogNav';
import PostPage from './components/PostPage';
import NotFound from './components/NotFound';
import { posts } from './posts';

export default function App() {
  return (
    <div className="layout">
      <BlogNav />
      <main className="content">
        <Routes>
          <Route path="/" element={<Navigate to={`/blog/${posts[0].slug}`} replace />} />
          <Route path="/blog/:slug" element={<PostPage />} />
          {/* Preserve the article's original Starlight URL. */}
          <Route
            path="/guides/establishing-the-static-foundation"
            element={<Navigate to="/blog/establishing-the-static-foundation" replace />}
          />
          <Route path="*" element={<NotFound />} />
        </Routes>
      </main>
    </div>
  );
}
