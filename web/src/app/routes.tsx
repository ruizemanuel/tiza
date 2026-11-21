import { Suspense, lazy } from 'react';
import type { ReactNode } from 'react';
import { Navigate, Route, Routes } from 'react-router';
import { useT } from '../i18n/i18n';
import type { StringKey } from '../i18n/strings';
import { PageHeader } from './components/ui';
import { Capture } from './pages/Capture';
import { ClassPage } from './pages/ClassPage';
import { Home } from './pages/Home';
import { NewClass } from './pages/NewClass';
import { Settings } from './pages/Settings';
import { SignIn } from './pages/SignIn';
import { TicketEdit } from './pages/TicketEdit';
import { TicketNew } from './pages/TicketNew';
import { TicketPrint } from './pages/TicketPrint';
import { RequireUser } from './RequireUser';
import { TicketLayout } from './TicketLayout';

// Leer, Revisar y Resultados se cargan al abrirlas: con ellas adentro, el chunk principal pasaba los 500 kB del aviso
// de Vite.
const Read = lazy(() => import('./pages/Read').then((m) => ({ default: m.Read })));
const Review = lazy(() => import('./pages/Review').then((m) => ({ default: m.Review })));
const Results = lazy(() => import('./pages/Results').then((m) => ({ default: m.Results })));

/** Una página que se carga al abrirla: mientras llega su código, "Cargando…". */
function OnDemand({ children }: { children: ReactNode }) {
  const t = useT();
  return <Suspense fallback={<p className="tz-muted">{t('common.loading')}</p>}>{children}</Suspense>;
}

/** Una página que todavía no existe: solo su título. Cada tarea de página reemplaza su marcador en AppRoutes. */
function Placeholder({ title }: { title: StringKey }) {
  const t = useT();
  return <PageHeader title={t(title)} />;
}

/** Una página de ticket que todavía no existe, dentro de TicketLayout (que ya lleva el título del ticket). */
function TicketPlaceholder({ title }: { title: StringKey }) {
  const t = useT();
  return <h2 className="tz-section-title">{t(title)}</h2>;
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
      <Route path="/demo" element={<Placeholder title="page.demo" />} />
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
          <Route path="act" element={<TicketPlaceholder title="ticket.page.act" />} />
        </Route>
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
