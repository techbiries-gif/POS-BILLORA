import React from 'react';
import ReactDOM from 'react-dom/client';
import '@pos-base/daylight/fonts.css';
import '@pos-base/daylight/tokens.css';
import '@pos-base/daylight/base.css';
import './ui/ui.css';
import App from './App';
import { startUpdates } from './pwa/update';

const root = document.getElementById('root');
if (!root) throw new Error('Root element not found');

ReactDOM.createRoot(root).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);

if (import.meta.env.PROD) void startUpdates().catch(() => undefined);
