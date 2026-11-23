import { StrictMode, Suspense, lazy } from 'react';
import type { ComponentType, ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Route, Routes } from 'react-router';
import { App } from './app/App';

/** Una página de /lab cargada aparte, la primera vez que se abre. */
function labPage(load: () => Promise<ComponentType>): ReactNode {
  const Page = lazy(async () => ({ default: await load() }));
  return (
    <Suspense fallback={null}>
      <Page />
    </Suspense>
  );
}

/**
 * /lab/* solo en desarrollo: sus herramientas llaman a la nube y gastarían la cuota compartida. Las importaciones
 * dinámicas quedan dentro del `if`, así que el build de producción no lleva ningún módulo de src/lab, y ahí /lab cae
 * en la ruta comodín del producto.
 */
let labRoutes: ReactNode = null;
if (import.meta.env.DEV) {
  labRoutes = (
    <>
      <Route path="/lab" element={labPage(async () => (await import('./lab/LabHome')).LabHome)} />
      <Route path="/lab/print" element={labPage(async () => (await import('./lab/PrintLab')).PrintLab)} />
      <Route path="/lab/slip" element={labPage(async () => (await import('./lab/SlipLab')).SlipLab)} />
      <Route path="/lab/set-a" element={labPage(async () => (await import('./lab/SetALab')).SetALab)} />
      <Route path="/lab/set-c" element={labPage(async () => (await import('./lab/SetCLab')).SetCLab)} />
    </>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <Routes>
        {labRoutes}
        <Route path="*" element={<App />} />
      </Routes>
    </BrowserRouter>
  </StrictMode>,
);
