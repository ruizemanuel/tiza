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

// Leer, Revisar, Resultados y Actuar se cargan al abrirlas: con ellas adentro, el chunk principal pasaba los 500 kB del
// aviso de Vite.
const Read = lazy(() => import('./pages/Read').then((m) => ({ default: m.Read })));
const Review = lazy(() => import('./pages/Review').then((m) => ({ default: m.Review })));
const Results = lazy(() => import('./pages/Results').then((m) => ({ default: m.Results })));
const Act = lazy(() => import('./pages/Act').then((m) => ({ default: m.Act })));

/**
 * Una página que se carga al abrirla: mientras llega su código, "Cargando…". Si el código no llega (una versión nueva
 * de la app borró el de esta pestaña) o la página falla al dibujarse, PageBoundary pone un aviso con Recargar en su
 * lugar y el resto de la app sigue.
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
 * Las rutas del producto (Global Constraints). Fuera de /signin y /demo (la entrada de los jueces, que ingresa con la
 * cuenta anónima por su cuenta), todas piden un usuario. /lab/* no pasa por acá en desarrollo: la atiende main.tsx, sin
 * ingreso; el build de producción no la incluye, y ahí /lab es una ruta desconocida más. `review?manual=1` es la carga a
 * mano. Una ruta desconocida vuelve al inicio.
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
