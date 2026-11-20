import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Route, Routes } from 'react-router';
import { App } from './app/App';
import { LabHome } from './lab/LabHome';
import { PrintLab } from './lab/PrintLab';
import { SetALab } from './lab/SetALab';
import { SlipLab } from './lab/SlipLab';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <Routes>
        <Route path="/lab" element={<LabHome />} />
        <Route path="/lab/print" element={<PrintLab />} />
        <Route path="/lab/slip" element={<SlipLab />} />
        <Route path="/lab/set-a" element={<SetALab />} />
        <Route path="*" element={<App />} />
      </Routes>
    </BrowserRouter>
  </StrictMode>,
);
