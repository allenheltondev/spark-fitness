/**
 * Keeps the app shell available without a connection. A new build waits in the background and takes
 * over when the app starts, or comes back to Today: never during a workout or with a form open.
 */
export async function registerServiceWorker(workers: ServiceWorkerContainer = navigator.serviceWorker, page: Pick<Location, 'pathname' | 'reload'> = location) {
  const registration = await workers.register('/sw.js');
  let asked = false;
  const takeOver = () => {
    // The first worker ever has nothing to replace.
    if (asked || !registration.waiting || !workers.controller) return;
    asked = true;
    workers.addEventListener('controllerchange', () => page.reload(), { once: true });
    registration.waiting.postMessage('activate');
  };
  takeOver();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    if (page.pathname === '/') takeOver();
    registration.update().catch(() => {});
  });
}
