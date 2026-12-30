import '@spark/ui/styles.css';
import './app.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { ApiProvider } from './api';
import { App } from './App';
import { AuthProvider, createAuthClient, type AuthEnv } from './auth';

const root = document.getElementById('root');
if (!root) throw new Error('Missing #root element');

const env = import.meta.env as AuthEnv;
const client = createAuthClient(env);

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
