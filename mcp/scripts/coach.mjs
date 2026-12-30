// Copies COACH.md into a module, so that the bundle carries the text and never reads a file at run time.
import { readFile, writeFile } from 'node:fs/promises';

const text = await readFile(new URL('../../COACH.md', import.meta.url), 'utf8');
await writeFile(
  new URL('../src/coachProtocol.ts', import.meta.url),
  `// Generated from COACH.md by scripts/coach.mjs. Edit COACH.md, then run \`npm run coach -w @spark/mcp\`.
export const COACH_PROTOCOL = ${JSON.stringify(text)};
`,
);
