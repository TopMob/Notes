import { create } from 'zustand';

type Availability = 'unsupported' | 'installing' | 'ready' | 'error';
export const useOffline = create<{ status: Availability }>(() => ({ status: 'unsupported' }));

export async function registerOffline() {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return;
  useOffline.setState({ status: 'installing' });
  try {
    const registration = await navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' });
    const check = () => {
      const worker = registration.installing;
      worker?.addEventListener('statechange', () => {
        if (worker.state === 'redundant' && !registration.active) useOffline.setState({ status: 'error' });
      });
    };
    check();
    registration.addEventListener('updatefound', check);
    if (!registration.installing && !registration.waiting && !registration.active) throw Error('install failed');
    await navigator.serviceWorker.ready;
    useOffline.setState({ status: 'ready' });
  } catch {
    useOffline.setState({ status: 'error' });
  }
}
