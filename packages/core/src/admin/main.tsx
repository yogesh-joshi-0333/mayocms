import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles/index.css';
import { startLiquidSheen } from './liquid';
import { AdminApp } from './AdminApp';
import { DialogHost } from './components/Dialog';

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error('Root element #root not found');
}

createRoot(rootElement).render(
  <StrictMode>
    <AdminApp />
    <DialogHost />
  </StrictMode>
);

startLiquidSheen();
