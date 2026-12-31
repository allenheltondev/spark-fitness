import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv, type Plugin } from 'vite';

/**
 * Tells `public/sw.js` which files make up this build. Its version is a digest of their content, so
 * any new build is a new service worker with a cache of its own.
 */
function serviceWorker(): Plugin {
  let outDir = '';
  return {
    name: 'spark-service-worker',
    apply: 'build',
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir);
    },
    closeBundle() {
      const worker = resolve(outDir, 'sw.js');
      if (!existsSync(worker)) return;
      const list = (folder: string) => readdirSync(resolve(outDir, folder)).sort().map((name) => `/${folder}/${name}`);
      const shell = ['/index.html', '/manifest.webmanifest', ...list('icons'), ...list('assets')].filter((name) => !name.endsWith('.map'));
      const digest = createHash('sha256');
      for (const path of shell) digest.update(path).update(readFileSync(resolve(outDir, `.${path}`)));
      const source = readFileSync(worker, 'utf8')
        .replace('__VERSION__', digest.digest('hex').slice(0, 12))
        .replace("['__SHELL__']", JSON.stringify(shell));
      writeFileSync(worker, source);
    },
  };
}

export default defineConfig(({ mode }) => ({
  plugins: [react(), serviceWorker()],
  // Packages change less often than the app, so an update downloads less.
  build: { rolldownOptions: { output: { codeSplitting: { groups: [{ name: 'vendor', test: /node_modules/ }] } } } },
  // Only this process's own environment counts, never an .env file. See src/auth/createAuthClient.ts.
  define: {
    'import.meta.env.VITE_E2E_AUTH': JSON.stringify(process.env.VITE_E2E_AUTH ?? ''),
    // Written in even when empty, so that a build without it drops the Spotify prototype. See docs/spotify.md.
    'import.meta.env.VITE_SPOTIFY_CLIENT_ID': JSON.stringify(loadEnv(mode, import.meta.dirname, 'VITE_SPOTIFY').VITE_SPOTIFY_CLIENT_ID ?? ''),
  },
}));
