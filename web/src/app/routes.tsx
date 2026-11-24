import { Suspense, lazy } from 'react';
import type { ReactNode } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router';
import { useT } from '../i18n/i18n';
import { Capture } from './pages/Capture';
import { ClassPage } from './pages/ClassPage';
import { Demo } from './pages/Demo';
import { Home } from './pages/Home';
import { NewClass } from './pages/NewClass';
import { Settings } from './pages/Settings';
import { SignIn } from './pages/SignIn';
import { TicketEdit } from './pages/TicketEdit';
import { TicketNew } from './pages/TicketNew';
import { TicketPrint } from './pages/TicketPrint';
import { PageBoundary } from './PageBoundary';
import { RequireUser } from './RequireUser';
import { TicketLayout } from './TicketLayout';

// Read, Review, Results and Act load when opened: with them inside, the main chunk went over the 500 kB of Vite's
// warning.
const Read = lazy(() => import('./pages/Read').then((m) => ({ default: m.Read })));
const Review = lazy(() => import('./pages/Review').then((m) => ({ default: m.Review })));
const Results = lazy(() => import('./pages/Results').then((m) => ({ default: m.Results })));
const Act = lazy(() => import('./pages/Act').then((m) => ({ default: m.Act })));

/**
 * A page that loads when opened: while its code arrives, "Loading…". If the code does not arrive (a new version of the
 * app deleted this tab's) or the page fails to draw, PageBoundary puts a notice with Reload in its place and the rest
 * of the app goes on.
 */
function OnDemand({ children }: { children: ReactNode }) {
  const t = useT();
  const { pathname } = useLocation();
  return (
    <PageBoundary key={pathname}>
      <Suspense fallback={<p className="tz-muted">{t('common.loading')}</p>}>{children}</Suspense>
    </PageBoundary>
  );
}

/**
 * The product's routes (Global Constraints). Apart from /signin and /demo (the judges' entry, which signs in with the
 * anonymous account on its own), all require a user. /lab/* does not go through here in development: main.tsx serves
 * it, without sign-in; the production build does not include it, and there /lab is just another unknown route.
 * `review?manual=1` is manual entry. An unknown route goes back to the home.
 */
export function AppRoutes() {
  return (
    <Routes>
      <Route path="/signin" element={<SignIn />} />
      <Route path="/demo" element={<Demo />} />
      <Route element={<RequireUser />}>
        <Route path="/" element={<Home />} />
        <Route path="/settings" element={<Settings />} />
        <Route path="/class/new" element={<NewClass />} />
        <Route path="/class/:classId" element={<ClassPage />} />
        <Route path="/ticket/new" element={<TicketNew />} />
        <Route path="/ticket/:ticketId" element={<TicketLayout />}>
          <Route index element={<Navigate to="edit" replace />} />
          <Route path="edit" element={<TicketEdit />} />
          <Route path="print" element={<TicketPrint />} />
          <Route path="capture" element={<Capture />} />
          <Route
            path="read"
            element={
              <OnDemand>
                <Read />
              </OnDemand>
            }
          />
          <Route
            path="review"
            element={
              <OnDemand>
                <Review />
              </OnDemand>
            }
          />
          <Route
            path="results"
            element={
              <OnDemand>
                <Results />
              </OnDemand>
            }
          />
          <Route
            path="act"
            element={
              <OnDemand>
                <Act />
              </OnDemand>
            }
          />
        </Route>
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
