import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Route, Routes } from 'react-router';
import { LabHome } from './lab/LabHome';
import { PrintLab } from './lab/PrintLab';
import { SlipLab } from './lab/SlipLab';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <Routes>
        <Route path="/lab" element={<LabHome />} />
        <Route path="/lab/print" element={<PrintLab />} />
        <Route path="/lab/slip" element={<SlipLab />} />
      </Routes>
    </BrowserRouter>
  </StrictMode>,
);
