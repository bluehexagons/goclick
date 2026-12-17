export async function offlineWorkerReady(): Promise<boolean> {
  try {
    const workers = navigator.serviceWorker;
    if (!workers) return false;
    const url = new URL("./service-worker.js", window.location.href).href;
    const registering = workers.register(url);
    if (workers.controller?.scriptURL === url) {
      // A failed update does not invalidate the cache that served this page.
      void registering.catch(() => {});
      return true;
    }

    const registration = await registering;
    const initial = registration.active ?? registration.waiting ?? registration.installing;
    if (!initial) return false;
    return new Promise((resolve) => {
      const seen = new WeakSet<ServiceWorker>();
      const watch = (worker: ServiceWorker) => {
        if (seen.has(worker)) {
          resolve(false);
          return;
        }
        seen.add(worker);
        const check = () => {
          if (worker.state === "activated") {
            worker.removeEventListener("statechange", check);
            resolve(true);
            return;
          }
          if (worker.state !== "redundant") return;
          worker.removeEventListener("statechange", check);
          if (workers.controller?.scriptURL === url) {
            resolve(true);
            return;
          }
          const next = registration.active ?? registration.waiting ?? registration.installing;
          if (next && next !== worker) watch(next);
          else resolve(false);
        };
        worker.addEventListener("statechange", check);
        check();
      };
      watch(initial);
    });
  } catch {
    return false;
  }
}
