import '@spark/ui/styles.css';
import './app.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { ApiProvider } from './api';
import { App } from './App';
import { captureReturn } from './music/authorization';
import { AuthProvider, createAuthClient, type AuthEnv } from './auth';
import { registerServiceWorker } from './offline/registerServiceWorker';

const root = document.getElementById('root');
if (!root) throw new Error('Missing #root element');

// Before the router reads the address.
if (import.meta.env.VITE_SPOTIFY_CLIENT_ID) captureReturn();

const env = import.meta.env as AuthEnv;
const client = createAuthClient(env);

// Without it the app still works, but only with a connection.
if (import.meta.env.PROD && 'serviceWorker' in navigator) registerServiceWorker().catch(() => {});

createRoot(root).render(
  <StrictMode>
    <BrowserRouter>
      <AuthProvider client={client}>
        <ApiProvider baseUrl={env.VITE_API_URL}>
          <App />
        </ApiProvider>
      </AuthProvider>
    </BrowserRouter>
  </StrictMode>,
);
