import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles/index.css';
import { startLiquidSheen } from './liquid';
import { AdminApp } from './AdminApp';
import { ErrorBoundary } from './components/ErrorBoundary';
import { DialogHost } from './components/Dialog';
import { ConnectionNotice } from './components/ConnectionNotice';
import { applyAdminView, getStoredAdminView } from './admin-view';

// Before the first paint, so a saved view does not flash the default one.
applyAdminView(getStoredAdminView());

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error('Root element #root not found');
}

createRoot(rootElement).render(
  <StrictMode>
    <ErrorBoundary>
      <AdminApp />
    </ErrorBoundary>
    <ConnectionNotice />
    <DialogHost />
  </StrictMode>
);

startLiquidSheen();
