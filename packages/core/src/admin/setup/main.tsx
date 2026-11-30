import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '../styles/index.css';
import { startLiquidSheen } from '../liquid';
import { SetupWizard } from './SetupWizard';

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error('Root element #root not found');
}

createRoot(rootElement).render(
  <StrictMode>
    <SetupWizard />
  </StrictMode>
);

startLiquidSheen();
