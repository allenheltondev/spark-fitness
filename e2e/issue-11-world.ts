import { spawn, type ChildProcess } from 'node:child_process';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { devices, expect, type Browser, type BrowserContext, type Page } from '@playwright/test';
import type { PhaseDraft, WeightUnit } from '@spark/domain';
import { build, preview, type PreviewServer } from 'vite';

// The deployed shape on one machine: a production build with its service worker, and the API and MCP
// server behind the same origin at /api and /api/mcp, over one table. The build can sign in fictional
// athletes, so it goes to a folder of its own and must never be deployed.
const base = Number(process.env.E2E_PORT ?? 5173);
export const API_URL = `http://127.0.0.1:${base + 1011}`;
export const APP_URL = `http://127.0.0.1:${base + 2011}`;
export const MCP_URL = `${APP_URL}/api/mcp`;
// An earlier spec's dev server leaves NODE_ENV at `development` in this process.
const ENV = { NODE_ENV: 'production', VITE_API_URL: '/api', VITE_AUTH_MODE: 'local', VITE_E2E_AUTH: 'dev' };

export interface Athlete {
  name: 'Aurora' | 'Borealis';
  timeZone: string;
  unit: WeightUnit;
  phaseName: string;
  squat: number;
  bench: number;
  /** What the coach asks for after the miss. */
  lighterBench: number;
  row: number;
  bodyWeight: number;
}

// Everything they do gets the same IDs, so only the numbers and names tell the two apart.
export const AURORA: Athlete = {
  name: 'Aurora',
  timeZone: 'America/Chicago',
  unit: 'lb',
  phaseName: 'Lantern block',
  squat: 155,
  bench: 100,
  lighterBench: 95,
  row: 50,
  bodyWeight: 151.2,
};
export const BOREALIS: Athlete = {
  name: 'Borealis',
  timeZone: 'Europe/London',
  unit: 'kg',
  phaseName: 'Harbor block',
  squat: 72.5,
  bench: 47.5,
  lighterBench: 45,
  row: 22,
  bodyWeight: 87.9,
};
export const ATHLETES = [AURORA, BOREALIS] as const;
export const otherThan = (athlete: Athlete) => (athlete === AURORA ? BOREALIS : AURORA);

/** Two weeks from Monday 2030-03-11: a squat to race, then the superset. Tuesday is `day-2`. */
export function draftFor({ phaseName, unit, squat, bench, row }: Athlete): PhaseDraft {
  const total = (value: number) => ({ value, unit, basis: 'total' as const });
  const sets = <T extends object>(id: string, exercise: string, target: T) =>
    [1, 2].map((n) => ({ id: `${id}-${n}`, exercise, energy: 'determined' as const, restSeconds: 0, ...target }));
  return {
    schemaVersion: 1,
    id: 'phase-1',
    name: phaseName,
    startDate: '2030-03-11',
    durationWeeks: 2,
    weeks: [
      { week: 1, emphasis: 'strength' },
      { week: 2, emphasis: 'strength' },
    ],
    workouts: [
      {
        schemaVersion: 1,
        id: 'workout-1',
        name: 'Squat and press',
        equipment: ['barbell', 'rack', 'bench', 'dumbbells'],
        estimatedMinutes: 20,
        blocks: [
          {
            id: 'squat-block',
            name: 'Squat',
            type: 'solo',
            rounds: 2,
            movements: [
              {
                id: 'squat',
                exercise: 'squat.back.barbell',
                sets: sets('squat', 'squat.back.barbell', { reps: 5, load: total(squat), targetRpe: 7, restSeconds: 90 }),
              },
            ],
          },
          {
            id: 'bench-block',
            name: 'Bench and row',
            type: 'superset',
            rounds: 2,
            transitionSeconds: 20,
            roundRestSeconds: 90,
            movements: [
              {
                id: 'bench',
                exercise: 'bench.flat.barbell',
                sets: sets('bench', 'bench.flat.barbell', { reps: 5, load: total(bench), targetRpe: 8 }),
              },
              {
                id: 'row',
                exercise: 'row.bent-over.dumbbell',
                sets: sets('row', 'row.bent-over.dumbbell', { reps: 10, load: { value: row, unit, basis: 'per-hand' } }),
              },
            ],
          },
        ],
      },
    ],
    schedule: ['2030-03-11', '2030-03-12', '2030-03-14', '2030-03-18', '2030-03-21'].map((date, i) => ({
      id: `day-${i + 1}`,
      workoutId: 'workout-1',
      date,
    })),
    exceptions: [],
    recoveryDays: ['2030-03-17'],
    benchmarks: [],
  };
}

/** The same plan with another bench load, on every day that uses the workout. */
export function withBench(draft: PhaseDraft, value: number, workoutId = 'workout-1'): PhaseDraft {
  const next = structuredClone(draft);
  for (const workout of next.workouts.filter(({ id }) => id === workoutId)) {
    for (const set of workout.blocks[1]!.movements[0]!.sets) set.load!.value = value;
  }
  return next;
}

export interface ToolError {
  code: string;
  message: string;
  currentRevision?: number;
  issues?: { path: string; code: string }[];
}
export interface Coach {
  key: string;
  client: Client;
  /** Fails the test if the tool refuses. */
  call<T = Record<string, unknown>>(name: string, args?: object): Promise<T>;
  /** Fails the test unless the tool refuses. */
  refused(name: string, args?: object): Promise<ToolError>;
  /** The whole answer, for comparing. */
  raw(name: string, args?: object): Promise<Awaited<ReturnType<Client['callTool']>>>;
}

/** The SDK's own client over HTTP, knowing nothing but the address and a key. */
export async function connectCoach(key: string): Promise<Coach> {
  const client = new Client({ name: 'synthetic-coach', version: '0.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(MCP_URL), { requestInit: { headers: { authorization: `Bearer ${key}` } } }));
  const raw: Coach['raw'] = (name, args = {}) => client.callTool({ name, arguments: { ...args } });
  return {
    key,
    client,
    raw,
    async call<T>(name: string, args?: object) {
      const answer = await raw(name, args);
      expect(answer.isError, `${name}: ${JSON.stringify(answer.structuredContent)}`).toBeFalsy();
      return answer.structuredContent as T;
    },
    async refused(name, args) {
      const answer = await raw(name, args);
      expect(answer.isError, name).toBe(true);
      return (answer.structuredContent as { error: ToolError }).error;
    },
  };
}

/** The status of one plain MCP request, whatever credential it carries. */
export const mcpStatus = async (credential?: string) =>
  (
    await fetch(MCP_URL, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        ...(credential && { authorization: `Bearer ${credential}` }),
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    })
  ).status;

/** One phone, signed in as one athlete for the whole story. */
export interface Phone {
  athlete: Athlete;
  context: BrowserContext;
  page: Page;
}

export class World {
  readonly phones: Phone[] = [];
  /** Everything the server logged. */
  log = '';
  private server!: ChildProcess;
  private app!: PreviewServer;
  /** Cuts the phones off from the API, whatever the browser thinks of its connection. The coach stays connected. */
  private apiDown = false;
  private losing = false;
  private readonly waiting = new Set<string>();
  /** Changes that the server applied without the phone hearing of it. */
  lostAnswers = 0;

  async open(browser: Browser, now: string): Promise<void> {
    this.server = spawn(process.execPath, ['mcp/scripts/dev.mjs', '--port', String(base + 1011)], { stdio: ['ignore', 'pipe', 'inherit'] });
    this.server.stdout!.on('data', (chunk: Buffer) => (this.log += chunk.toString()));
    Object.assign(process.env, ENV);
    const outDir = '../test-results/issue-11-dist';
    const shared = { root: 'app', configFile: 'app/vite.config.ts', logLevel: 'error' } as const;
    await build({ ...shared, build: { outDir, emptyOutDir: true } });
    this.app = await preview({
      ...shared,
      build: { outDir },
      plugins: [
        {
          name: 'cut-the-api',
          configurePreviewServer: ({ middlewares }) =>
            void middlewares.use((request, response, next) => {
              const { url = '', method = '' } = request;
              if (!url.startsWith('/api') || url === '/api/mcp') return next();
              if (this.apiDown) return void request.socket.destroy();
              if (this.losing && method !== 'GET' && !url.startsWith('/api/__dev') && this.isFirstTry(request.headers.authorization!)) {
                this.lostAnswers++;
                const drop = () => !request.socket.destroy();
                Object.assign(response, { writeHead: () => response, write: drop, end: () => (drop(), response) });
              }
              next();
            }),
        },
      ],
      preview: {
        host: '127.0.0.1',
        port: base + 2011,
        strictPort: true,
        proxy: { '/api': { target: API_URL, rewrite: (path) => path.replace(/^\/api/, '') } },
      },
    });
    await expect.poll(() => fetch(`${API_URL}/health`).then((r) => r.status, () => 0), { timeout: 15_000 }).toBe(200);
    await this.dev('/__dev/clock', { now });
    for (const athlete of ATHLETES) {
      const context = await browser.newContext({ ...devices['Pixel 7'] });
      await context.clock.install({ time: new Date(now) });
      await context.clock.pauseAt(new Date(now));
      // Counts instead of drawing lots, across reloads too. So the same taps on both phones choose the
      // same session, set, metric and operation IDs.
      await context.addInitScript(() => {
        crypto.randomUUID = () => {
          const next = Number(localStorage.getItem('e2e:ids') ?? 0) + 1;
          localStorage.setItem('e2e:ids', String(next));
          return `00000000-0000-4000-8000-${String(next).padStart(12, '0')}`;
        };
      });
      this.phones.push({ athlete, context, page: await context.newPage() });
    }
  }

  async close(): Promise<void> {
    await Promise.all(this.phones.map(({ context }) => context.close()));
    await this.app?.close();
    this.server?.kill();
    for (const name of Object.keys(ENV)) delete process.env[name];
  }

  /** A phone sends its oldest change until it hears back, so every second request repeats the one before. */
  private isFirstTry(phone: string): boolean {
    if (this.waiting.delete(phone)) return false;
    this.waiting.add(phone);
    return true;
  }

  dev(path: string, body: object = {}) {
    return fetch(`${API_URL}${path}`, { method: 'POST', body: JSON.stringify(body) });
  }

  /** Moves the server's clock and both phones'. Nothing really waits. */
  async advance(seconds: number): Promise<void> {
    await this.dev('/__dev/clock', { advanceSeconds: seconds });
    for (const { context } of this.phones) await context.clock.fastForward(seconds * 1000);
  }
  async goTo(now: string): Promise<void> {
    await this.dev('/__dev/clock', { now });
    for (const { context } of this.phones) await context.clock.pauseAt(new Date(now));
  }

  async disconnect(): Promise<void> {
    this.apiDown = true;
    for (const { context } of this.phones) await context.setOffline(true);
  }
  /** With `losingAnswers`, the connection drops each time just after the server did what it was asked. */
  async reconnect({ losingAnswers = false } = {}): Promise<void> {
    this.losing = losingAnswers;
    this.apiDown = false;
    for (const { context } of this.phones) await context.setOffline(false);
  }

  /** A request to the HTTP API with the app's own token for one athlete. */
  async http(athlete: Athlete, path: string, init: { method?: string; body?: object } = {}): Promise<{ status: number; body: unknown }> {
    const { token } = (await (await this.dev('/__dev/token', { athlete: athlete.name.toLowerCase() })).json()) as { token: string };
    const response = await fetch(`${API_URL}${path}`, {
      method: init.method ?? 'GET',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      ...(init.body && { body: JSON.stringify(init.body) }),
    });
    return { status: response.status, body: await response.json() };
  }
  async read<T>(athlete: Athlete, path: string): Promise<T> {
    const { status, body } = await this.http(athlete, path);
    expect(status, path).toBe(200);
    return body as T;
  }
  /** Every record of one athlete, as text. */
  async everything(athlete: Athlete): Promise<string> {
    const { records } = await this.read<{ records: unknown[] }>(athlete, '/export');
    expect(records.length).toBeGreaterThan(0);
    return JSON.stringify(records);
  }
}
