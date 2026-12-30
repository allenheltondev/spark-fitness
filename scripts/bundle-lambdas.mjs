// Bundles each src/handlers/<name>.ts in the current workspace to dist/<name>/index.mjs.
import { readdir, rm } from 'node:fs/promises';
import { build } from 'esbuild';

const handlers = (await readdir('src/handlers', { withFileTypes: true }))
  .filter((entry) => entry.isFile() && entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts'))
  .map((entry) => entry.name.slice(0, -'.ts'.length));

if (handlers.length === 0) throw new Error('No Lambda handlers found in src/handlers');

await rm('dist', { recursive: true, force: true });
await build({
  entryPoints: handlers.map((name) => ({ in: `src/handlers/${name}.ts`, out: `${name}/index` })),
  outdir: 'dist',
  outExtension: { '.js': '.mjs' },
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  mainFields: ['module', 'main'],
  minify: true,
  sourcemap: true,
  logLevel: 'info',
  // CommonJS dependencies may call require() at runtime, which ESM does not define.
  banner: {
    js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);",
  },
});
