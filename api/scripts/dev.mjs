// Bundles and runs the local dev server. Node cannot run the workspace TypeScript directly because
// relative imports have no extension.
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const outdir = await mkdtemp(join(tmpdir(), 'spark-api-dev-'));
try {
  const outfile = join(outdir, 'server.mjs');
  await build({
    entryPoints: [fileURLToPath(new URL('../src/dev/server.ts', import.meta.url))],
    outfile,
    bundle: true,
    platform: 'node',
    target: 'node22',
    format: 'esm',
    mainFields: ['module', 'main'],
    sourcemap: 'inline',
    logLevel: 'warning',
    banner: {
      js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);",
    },
  });
  const { main } = await import(pathToFileURL(outfile).href);
  await main(process.argv.slice(2));
} finally {
  await rm(outdir, { recursive: true, force: true });
}
