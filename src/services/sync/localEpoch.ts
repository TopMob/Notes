import { scopedKey } from './outboxContext';

export const LOCAL_SYNC_EPOCH_KEY = 'onenote_sync_local_epoch';
export const localSyncEpoch = () => localStorage.getItem(scopedKey(LOCAL_SYNC_EPOCH_KEY)) || '';
export function invalidateLocalSyncEpoch() {
  try { localStorage.setItem(scopedKey(LOCAL_SYNC_EPOCH_KEY), crypto.randomUUID()); } catch {}
}
