import { lazy, Suspense, type ReactNode } from 'react';
import { Navigate, Route, Routes } from 'react-router';
import { useAuth } from './auth/AuthContext';
import BlogNav from './components/BlogNav';
import { Gate } from './features/access';
import { ContactGate } from './features/contact';
import { HelpGate } from './features/help';
import { LeftNav } from './features/NavRenderers';
import { HelpArticlePage, HelpCenter } from './help/HelpCenter';
import { HelpProvider } from './help/HelpContext';
import { HelpPanel } from './help/HelpPanel';
import { RouteFocus, SkipLink } from './components/RouteFocus';
import Footer from './components/Footer';
import Header from './components/Header';
import NotFound from './components/NotFound';
import PostPage from './components/PostPage';
import Privacy from './legal/Privacy';
import ResearcherPrivacy from './legal/ResearcherPrivacy';
import Terms from './legal/Terms';
import ObservationLicensePage from './legal/ObservationLicensePage';
import ContactPage from './pages/Contact';
import Landing from './pages/Landing';
import Profile from './pages/Profile';
import Register from './pages/Register';
import SignIn from './pages/SignIn';
import EquipmentPage from './equipment/EquipmentPage';
import CommitmentsPage from './requests/CommitmentsPage';
import MyRequestsPage from './requests/MyRequestsPage';
import RequestCommitmentsPage from './requests/RequestCommitmentsPage';
import RequestDetailPage from './requests/RequestDetailPage';
import RequestResponsesPage from './responses/RequestResponsesPage';
import RequestWizard from './requests/RequestWizard';
import RequestsPage from './requests/RequestsPage';
import MyResponsesPage from './responses/MyResponsesPage';
import ResponseRouter from './responses/ResponseRouter';
import ResearcherPage from './researcher/ResearcherPage';
import { posts } from './posts';
import { Main } from './ui';
import { useUsageBeacon } from './usage/beacon';

// The admin code is a separate chunk that other visitors never download.
const AdminPage = lazy(() => import('./admin/AdminPage'));
// The costs page carries uPlot, so it is a chunk of its own.
const CostsPage = lazy(() => import('./costs/CostsPage'));
// The UI gallery (/dev/ui) exists in development builds only; production builds drop this import.
const UiGallery = import.meta.env.DEV ? lazy(() => import('./dev/UiGallery')) : null;

/** /admin: shown when any admin tab is; everyone else gets the not-found page. The server enforces access anyway. */
function AdminRoute() {
  const { ready } = useAuth();
  if (!ready) return <Main className="content app-content"><p className="muted">Loading…</p></Main>;
  return (
    <Gate item="admin" fallback={<AppPage><NotFound /></AppPage>}>
      <Main className="content app-content">
        <Suspense fallback={<p className="muted">Loading…</p>}>
          <AdminPage />
        </Suspense>
      </Main>
    </Gate>
  );
}

/** /researcher: the same access as its left-nav entry (feature on, signed in); otherwise the not-found page. */
function ResearcherRoute() {
  const { ready } = useAuth();
  if (!ready) return <AppPage><p className="muted">Loading…</p></AppPage>;
  return (
    <Gate item="researcher" fallback={<AppPage><NotFound /></AppPage>}>
      <AppPage><ResearcherPage /></AppPage>
    </Gate>
  );
}

/** /equipment: the same access as its left-nav entry (observers flag, observer permission); otherwise the not-found page. */
function EquipmentRoute() {
  const { ready } = useAuth();
  if (!ready) return <AppPage><p className="muted">Loading…</p></AppPage>;
  return (
    <Gate item="equipment" fallback={<AppPage><NotFound /></AppPage>}>
      <AppPage><EquipmentPage /></AppPage>
    </Gate>
  );
}

/** /requests/* and /responses/*: the same access as the left-nav entries (`item` is the nav id: researchers' My requests, observers' Find requests / My commitments / My responses); otherwise the not-found page. */
function RequestsRoute({ item, children }: { item: string; children: ReactNode }) {
  const { ready } = useAuth();
  if (!ready) return <AppPage><p className="muted">Loading…</p></AppPage>;
  return (
    <Gate item={item} fallback={<AppPage><NotFound /></AppPage>}>
      <AppPage>{children}</AppPage>
    </Gate>
  );
}

/** /responses/:id: the observer's page (My responses) or the researcher's (Responses to my requests); each has its own nav entry. */
function ResponseRoute() {
  const { ready } = useAuth();
  if (!ready) return <AppPage><p className="muted">Loading…</p></AppPage>;
  const page = <AppPage><ResponseRouter /></AppPage>;
  return (
    <Gate item="my-responses" fallback={<Gate item="request-responses" fallback={<AppPage><NotFound /></AppPage>}>{page}</Gate>}>
      {page}
    </Gate>
  );
}

/** /costs: the same access as its left-nav entry (costs flag, signed in); otherwise the not-found page. */
function CostsRoute() {
  const { ready } = useAuth();
  if (!ready) return <AppPage><p className="muted">Loading…</p></AppPage>;
  return (
    <Gate item="platform-costs" fallback={<AppPage><NotFound /></AppPage>}>
      <AppPage><Suspense fallback={<p className="muted">Loading…</p>}><CostsPage /></Suspense></AppPage>
    </Gate>
  );
}

/** /contact: the same access as its footer link (the contact flag); otherwise the not-found page. */
function ContactRoute() {
  const { ready } = useAuth();
  if (!ready) return <AppPage><p className="muted">Loading…</p></AppPage>;
  return (
    <ContactGate fallback={<AppPage><NotFound /></AppPage>}>
      <AppPage><ContactPage /></AppPage>
    </ContactGate>
  );
}

/** /help and /help/:id: the same access as the nav item (the help flag); otherwise the not-found page. */
function HelpRoute({ children }: { children: ReactNode }) {
  const { ready } = useAuth();
  if (!ready) return <AppPage><p className="muted">Loading…</p></AppPage>;
  return (
    <HelpGate fallback={<AppPage><NotFound /></AppPage>}>
      <AppPage>{children}</AppPage>
    </HelpGate>
  );
}

function BlogLayout({ children }: { children: ReactNode }) {
  return (
    <div className="layout">
      <BlogNav />
      <Main className="content">{children}</Main>
    </div>
  );
}

function AppPage({ children }: { children: ReactNode }) {
  return (
    <div className="app-layout">
      <LeftNav />
      <Main className="content app-content">{children}</Main>
    </div>
  );
}

export default function App() {
  useUsageBeacon();
  return (
    <HelpProvider>
      <SkipLink />
      <RouteFocus />
      <Header />
      <Routes>
        <Route path="/" element={<AppPage><Landing /></AppPage>} />
        <Route path="/register" element={<AppPage><Register /></AppPage>} />
        <Route path="/signin" element={<AppPage><SignIn /></AppPage>} />
        <Route path="/profile" element={<AppPage><Profile /></AppPage>} />
        <Route path="/researcher" element={<ResearcherRoute />} />
        <Route path="/equipment" element={<EquipmentRoute />} />
        <Route path="/requests" element={<RequestsRoute item="find-requests"><RequestsPage /></RequestsRoute>} />
        <Route path="/requests/committed" element={<RequestsRoute item="my-commitments"><CommitmentsPage /></RequestsRoute>} />
        <Route path="/requests/mine" element={<RequestsRoute item="requests.mine"><MyRequestsPage /></RequestsRoute>} />
        <Route path="/requests/new" element={<RequestsRoute item="requests.mine"><RequestWizard /></RequestsRoute>} />
        <Route path="/requests/:id/edit" element={<RequestsRoute item="requests.mine"><RequestWizard /></RequestsRoute>} />
        <Route path="/requests/:id/commitments" element={<RequestsRoute item="requests.mine"><RequestCommitmentsPage /></RequestsRoute>} />
        <Route path="/requests/:id/responses" element={<RequestsRoute item="request-responses"><RequestResponsesPage /></RequestsRoute>} />
        <Route path="/requests/:id" element={<RequestsRoute item="find-requests"><RequestDetailPage /></RequestsRoute>} />
        <Route path="/responses" element={<RequestsRoute item="my-responses"><MyResponsesPage /></RequestsRoute>} />
        <Route path="/responses/:id" element={<ResponseRoute />} />
        <Route path="/costs" element={<CostsRoute />} />
        <Route path="/admin" element={<AdminRoute />} />
        {import.meta.env.DEV && UiGallery && (
          <Route
            path="/dev/ui"
            element={<Main className="content app-content"><Suspense fallback={null}><UiGallery /></Suspense></Main>}
          />
        )}
        <Route path="/contact" element={<ContactRoute />} />
        <Route path="/help" element={<HelpRoute><HelpCenter /></HelpRoute>} />
        <Route path="/help/:id" element={<HelpRoute><HelpArticlePage /></HelpRoute>} />
        <Route path="/terms" element={<AppPage><Terms /></AppPage>} />
        <Route path="/legal/observation-license" element={<AppPage><ObservationLicensePage /></AppPage>} />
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
      <HelpPanel />
      <Footer />
    </HelpProvider>
  );
}
