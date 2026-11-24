import { StrictMode, Suspense, lazy } from 'react';
import type { ComponentType, ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Route, Routes } from 'react-router';
import { App } from './app/App';

/** A /lab page loaded separately, the first time it is opened. */
function labPage(load: () => Promise<ComponentType>): ReactNode {
  const Page = lazy(async () => ({ default: await load() }));
  return (
    <Suspense fallback={null}>
      <Page />
    </Suspense>
  );
}

/**
 * /lab/* in development only: its tools call the cloud and would spend the shared quota. The dynamic imports stay
 * inside the `if`, so the production build carries no src/lab module, and there /lab falls into the product's
 * wildcard route.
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
