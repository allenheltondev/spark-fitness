import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { registerServiceWorker } from './registerServiceWorker';

const ORIGIN = 'https://spark.test';
const source = readFileSync(`${import.meta.dirname}/../../public/sw.js`, 'utf8');
type Listener = (event: object) => void;

class FakeCache {
  entries = new Map<string, Response>();
  private url = (key: string | Request) => new URL(typeof key === 'string' ? key : key.url, ORIGIN).href;
  match = (key: string | Request) => Promise.resolve(this.entries.get(this.url(key))?.clone());
  put = (key: string | Request, response: Response) => Promise.resolve(void this.entries.set(this.url(key), response));
  keys = () => Promise.resolve([...this.entries.keys()]);
  delete = (key: string) => Promise.resolve(this.entries.delete(key));
  constructor(private readonly load: (url: string) => Promise<Response>) {}
  async addAll(requests: Request[]) {
    const responses = await Promise.all(requests.map(({ url }) => this.load(url)));
    if (responses.some(({ ok }) => !ok)) throw new TypeError('A file is missing');
    requests.forEach((request, i) => void this.put(request, responses[i]!));
  }
}

const stores = new Map<string, FakeCache>();
let network: (url: string) => Promise<Response>;
let requested: string[];
let revalidated: string[];
const load = (request: string | Request, init?: RequestInit) => {
  const url = typeof request === 'string' ? request : request.url;
  requested.push(new URL(url).pathname);
  if (init?.cache === 'no-cache') revalidated.push(new URL(url).pathname);
  return network(url);
};
const caches = {
  open: (name: string) => {
    if (!stores.has(name)) stores.set(name, new FakeCache(load));
    return Promise.resolve(stores.get(name)!);
  },
  keys: () => Promise.resolve([...stores.keys()]),
  delete: (name: string) => Promise.resolve(stores.delete(name)),
};

/** The worker of one build, in a global scope of its own. */
function worker(version: string, shell = ['/index.html', `/assets/app-${version}.js`]) {
  const listeners = new Map<string, Listener>();
  const self = {
    location: new URL(ORIGIN),
    clients: { claim: vi.fn(() => Promise.resolve()) },
    skipWaiting: vi.fn(() => Promise.resolve()),
    addEventListener: (type: string, listener: Listener) => listeners.set(type, listener),
  };
  class WorkerRequest extends Request {
    constructor(url: string, init?: RequestInit) {
      super(new URL(url, ORIGIN), init);
    }
  }
  const code = source.replace('__VERSION__', version).replace("['__SHELL__']", JSON.stringify(shell));
  runInNewContext(code, { self, caches, URL, Request: WorkerRequest, fetch: load });
  const fire = async (type: string, event: object = {}) => {
    const waiting: Promise<unknown>[] = [];
    listeners.get(type)!({ ...event, waitUntil: (work: Promise<unknown>) => waiting.push(work) });
    await Promise.all(waiting);
  };
  /** The worker's answer, or undefined where it leaves the request to the browser. */
  const fetch = async (path: string, { mode = 'cors', ...init }: RequestInit & { mode?: string } = {}) => {
    const request = new Request(new URL(path, ORIGIN), init);
    Object.defineProperty(request, 'mode', { value: mode });
    let answer: Promise<Response> | undefined;
    const waiting: Promise<unknown>[] = [];
    listeners.get('fetch')!({ request, respondWith: (response: Promise<Response>) => (answer = response), waitUntil: (work: Promise<unknown>) => waiting.push(work) });
    const response = await answer;
    await Promise.all(waiting);
    return response?.text();
  };
  return { self, fire, fetch };
}

beforeEach(() => {
  stores.clear();
  requested = [];
  revalidated = [];
  network = (url) => Promise.resolve(new Response(`network ${new URL(url).pathname}`));
});
const offline = () => Promise.reject(new TypeError('Failed to fetch'));

describe('service worker', () => {
  it('opens app routes and scripts from its own build without a connection', async () => {
    const { fire, fetch } = worker('1');
    await fire('install');
    await fire('activate');
    network = offline;
    for (const path of ['/', '/train/s-1?view=plan', '/calendar']) {
      expect(await fetch(path, { mode: 'navigate' })).toBe('network /index.html');
    }
    expect(await fetch('/assets/app-1.js')).toBe('network /assets/app-1.js');
  });

  it('leaves the API, MCP, discovery, sign-in, credentials and writes alone', async () => {
    const { fire, fetch } = worker('1');
    await fire('install');
    requested = [];
    revalidated = [];
    for (const path of ['/api', '/api/today', '/mcp', '/.well-known/oauth-protected-resource', 'https://cognito-idp.us-east-1.amazonaws.com/']) {
      expect(await fetch(path)).toBeUndefined();
      expect(await fetch(path, { mode: 'navigate' })).toBeUndefined();
    }
    expect(await fetch('/index.html', { headers: { authorization: 'Bearer x' } })).toBeUndefined();
    expect(await fetch('/sprites/idle.png', { headers: { authorization: 'Bearer x' } })).toBeUndefined();
    expect(await fetch('/', { method: 'POST', mode: 'navigate' })).toBeUndefined();
    expect(await fetch('/robots.txt', { mode: 'navigate' })).toBeUndefined();
    expect(requested).toEqual([]);
    expect([...stores.values()].flatMap((cache) => [...cache.entries.keys()])).toEqual([`${ORIGIN}/index.html`, `${ORIGIN}/assets/app-1.js`]);
  });

  it('replaces the old build only once asked, and then removes its cache', async () => {
    const first = worker('1');
    await first.fire('install');
    await first.fire('activate');
    network = (url) => Promise.resolve(new Response(`second ${new URL(url).pathname}`));
    const second = worker('2');
    await second.fire('install');
    expect(second.self.skipWaiting).not.toHaveBeenCalled();
    expect(await first.fetch('/', { mode: 'navigate' })).toBe('network /index.html');
    await second.fire('message', { data: 'activate' });
    expect(second.self.skipWaiting).toHaveBeenCalled();
    await second.fire('activate');
    expect([...stores.keys()]).toEqual(['spark-shell-2']);
    expect(await second.fetch('/', { mode: 'navigate' })).toBe('second /index.html');
  });

  it('does not install a build with a missing file', async () => {
    network = (url) => Promise.resolve(new Response('', { status: url.endsWith('.js') ? 404 : 200 }));
    await expect(worker('1').fire('install')).rejects.toThrow('missing');
  });

  it('shows a kept sprite at once, and its replacement the next time', async () => {
    const { fetch } = worker('1');
    network = () => Promise.resolve(new Response('old'));
    await fetch('/sprites/idle.png');
    network = () => Promise.resolve(new Response('new'));
    revalidated = [];
    expect(await fetch('/sprites/idle.png')).toBe('old');
    // Past the hour that the HTTP cache would keep the old one.
    expect(revalidated).toEqual(['/sprites/idle.png']);
    expect(await fetch('/sprites/idle.png')).toBe('new');
  });

  it('keeps sprites that were used, up to a limit', async () => {
    const { fetch } = worker('1');
    for (let i = 0; i < 35; i += 1) await fetch(`/sprites/${i}.png`);
    expect(stores.get('spark-sprites')!.entries.size).toBe(30);
    network = offline;
    expect(await fetch('/sprites/34.png')).toBe('network /sprites/34.png');
    await expect(fetch('/sprites/0.png')).rejects.toThrow();
    network = () => Promise.resolve(new Response('', { status: 404 }));
    await fetch('/sprites/missing.png');
    expect(stores.get('spark-sprites')!.entries.has(`${ORIGIN}/sprites/missing.png`)).toBe(false);
  });
});

describe('registration', () => {
  function container(waiting: object | null, controller: object | null) {
    const workers = Object.assign(new EventTarget(), {
      controller,
      register: vi.fn(() => Promise.resolve({ waiting, update: () => Promise.resolve() })),
    });
    return workers as unknown as ServiceWorkerContainer & typeof workers;
  }

  it('hands over to a waiting build at launch, and reloads once', async () => {
    const waiting = { postMessage: vi.fn() };
    const workers = container(waiting, {});
    const reload = vi.fn();
    await registerServiceWorker(workers, { pathname: '/train/s-1', reload });
    expect(waiting.postMessage).toHaveBeenCalledWith('activate');
    workers.dispatchEvent(new Event('controllerchange'));
    workers.dispatchEvent(new Event('controllerchange'));
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('never reloads for the first worker', async () => {
    const workers = container(null, null);
    const reload = vi.fn();
    await registerServiceWorker(workers, { pathname: '/', reload });
    workers.dispatchEvent(new Event('controllerchange'));
    expect(reload).not.toHaveBeenCalled();
  });
});
