import { lazy, Suspense, type ReactNode } from 'react';
import { Navigate, Route, Routes } from 'react-router';
import { useAuth } from './auth/AuthContext';
import BlogNav from './components/BlogNav';
import Footer from './components/Footer';
import Header from './components/Header';
import NotFound from './components/NotFound';
import PostPage from './components/PostPage';
import Privacy from './legal/Privacy';
import ResearcherPrivacy from './legal/ResearcherPrivacy';
import Terms from './legal/Terms';
import Landing from './pages/Landing';
import Profile from './pages/Profile';
import Register from './pages/Register';
import SignIn from './pages/SignIn';
import ResearcherPage from './researcher/ResearcherPage';
import { posts } from './posts';
import { useUsageBeacon } from './usage/beacon';

// The admin code is a separate chunk that other visitors never download.
const AdminPage = lazy(() => import('./admin/AdminPage'));

/** /admin: for admin and usage:read holders; everyone else gets the not-found page. The server enforces access anyway. */
function AdminRoute() {
  const { status, permissions, has } = useAuth();
  if (status === 'loading' || (status === 'signedIn' && permissions.length === 0)) {
    return <main className="content app-content"><p className="muted">Loading…</p></main>;
  }
  if (!has('admin') && !has('usage:read')) return <AppPage><NotFound /></AppPage>;
  return (
    <main className="content app-content">
      <Suspense fallback={<p className="muted">Loading…</p>}>
        <AdminPage />
      </Suspense>
    </main>
  );
}

function BlogLayout({ children }: { children: ReactNode }) {
  return (
    <div className="layout">
      <BlogNav />
      <main className="content">{children}</main>
    </div>
  );
}

function AppPage({ children }: { children: ReactNode }) {
  return <main className="content app-content">{children}</main>;
}

export default function App() {
  useUsageBeacon();
  return (
    <>
      <Header />
      <Routes>
        <Route path="/" element={<AppPage><Landing /></AppPage>} />
        <Route path="/register" element={<AppPage><Register /></AppPage>} />
        <Route path="/signin" element={<AppPage><SignIn /></AppPage>} />
        <Route path="/profile" element={<AppPage><Profile /></AppPage>} />
        <Route path="/researcher" element={<AppPage><ResearcherPage /></AppPage>} />
        <Route path="/admin" element={<AdminRoute />} />
        <Route path="/terms" element={<AppPage><Terms /></AppPage>} />
        <Route path="/privacy" element={<AppPage><Privacy /></AppPage>} />
        <Route path="/privacy/researchers" element={<AppPage><ResearcherPrivacy /></AppPage>} />
        <Route path="/blog" element={<Navigate to={`/blog/${posts[0].slug}`} replace />} />
        <Route path="/blog/:slug" element={<BlogLayout><PostPage /></BlogLayout>} />
        {/* Preserve the article's original Starlight URL. */}
        <Route
          path="/guides/establishing-the-static-foundation"
          element={<Navigate to="/blog/establishing-the-static-foundation" replace />}
        />
        <Route path="*" element={<AppPage><NotFound /></AppPage>} />
      </Routes>
      <Footer />
    </>
  );
}
