import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, expect, it } from 'vitest';

// The real scripts in a copy of their folder, with every outside command replaced. Nothing reaches AWS.
const scripts = fileURLToPath(new URL('../../scripts/deploy', import.meta.url));
let root: string;

const put = (path: string, content: string) => {
  mkdirSync(join(root, path, '..'), { recursive: true });
  writeFileSync(join(root, path), content);
};
const stub = (name: string, body: string) => {
  put(`bin/${name}`, `#!/usr/bin/env bash\n${body}\n`);
  chmodSync(join(root, 'bin', name), 0o755);
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'spark-deploy-'));
  cpSync(scripts, join(root, 'scripts/deploy'), { recursive: true });
  put('api/dist/http/index.mjs', '');
  put('mcp/dist/mcp/index.mjs', '');
  put('app/dist/index.html', '');
  stub('aws', 'echo stubbed');
  stub('jq', 'echo stubbed');
  stub('sam', `printf '%s\\n' "$@" > "${root}/sam.txt"`);
  stub('npm', `printf '%s' "\${VITE_SPOTIFY_CLIENT_ID-unset}" > "${root}/build.txt"`);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function run(script: string, stage: string, env: Record<string, string>) {
  const { status, stderr } = spawnSync('bash', [join(root, 'scripts/deploy', script), stage], {
    encoding: 'utf8',
    env: { PATH: `${join(root, 'bin')}:${process.env.PATH}`, AWS_REGION: 'us-east-1', HOSTED_ZONE_ID: 'ZINVENTED', DOMAIN_NAME: 'spark.test', ...env },
  });
  expect(stderr).toBe('');
  expect(status).toBe(0);
}
const written = (name: string) => {
  expect(existsSync(join(root, name))).toBe(true);
  return readFileSync(join(root, name), 'utf8');
};

it.each([
  ['staging', { SPOTIFY_CLIENT_ID: 'invented' }, 'invented'],
  // Passed as empty, because CloudFormation keeps the earlier value of a parameter that is left out.
  ['staging', {}, ''],
  ['staging', { SPOTIFY_CLIENT_ID: '' }, ''],
  ['staging', { SPOTIFY_CLIENT_ID_PRODUCTION: 'invented' }, ''],
  ['production', { SPOTIFY_CLIENT_ID_PRODUCTION: 'invented' }, 'invented'],
  // A repository variable reaches production too, so the shared name must not count there.
  ['production', { SPOTIFY_CLIENT_ID: 'shared' }, ''],
  ['production', { SPOTIFY_CLIENT_ID: 'shared', SPOTIFY_CLIENT_ID_PRODUCTION: 'invented' }, 'invented'],
  ['production', {}, ''],
])('gives %s with %o the Spotify client ID "%s", in the stack and in the build', (stage, env, expected) => {
  run('stack.sh', stage, env);
  const args = written('sam.txt').split('\n');
  expect(args).toContain(`Stage="${stage}"`);
  expect(args.filter((arg) => arg.startsWith('SpotifyClientId='))).toEqual([`SpotifyClientId="${expected}"`]);
  run('app.sh', stage, env);
  expect(written('build.txt')).toBe(expected);
});

it('hands each variable, without a fallback, to both steps of the workflow', () => {
  const workflow = readFileSync(new URL('../../.github/workflows/deploy.yml', import.meta.url), 'utf8');
  for (const script of ['stack.sh', 'app.sh']) {
    const step = workflow.split(/^ {6}- /m).find((text) => text.includes(`scripts/deploy/${script}`));
    for (const name of ['SPOTIFY_CLIENT_ID', 'SPOTIFY_CLIENT_ID_PRODUCTION']) {
      expect(step, script).toContain(` ${name}: \${{ vars.${name} }}\n`);
    }
  }
});
