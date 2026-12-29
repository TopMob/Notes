let pending = Promise.resolve();

export function optimizeInWorker(file: Blob) {
  const result = pending.then(() => new Promise<Blob>(resolve => {
    const worker = new Worker(new URL('./optimizeImage.worker.ts', import.meta.url), {type:'module'});
    const finish = (blob: Blob) => {
      clearTimeout(timer);
      worker.terminate();
      resolve(blob);
    };
    const timer = setTimeout(() => finish(file), 8000);
    worker.onmessage = event => finish(event.data);
    worker.onerror = worker.onmessageerror = () => finish(file);
    worker.postMessage(file);
  })).catch(() => file);
  pending = result.then(() => {});
  return result;
}
