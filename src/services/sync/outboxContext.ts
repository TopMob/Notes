import type { SyncProviderType } from './types';

const OWNER_KEY = 'onenote_sync_owner';
export const OFFLINE_OWNER = 'notes_offline_access';
// Bind once per document, before opening IndexedDB. An old tab, a late save
// or an in-flight cloud callback must never follow an account switch.
let workspace: { userId: string | null; suffix: string } | undefined;

export function bindWorkspace(userId: string | null) {
  if (workspace) {
    if (workspace.userId !== userId) throw new Error('Для смены профиля откройте Notes заново.');
    return;
  }
  // Keep the original v3 database with its existing owner. If it never
  // belonged to anyone it stays a guest space, even after the first login.
  const legacyOwner = localStorage.getItem(OWNER_KEY);
  const suffix = userId === legacyOwner ? '' : userId ? ':account:' + encodeURIComponent(userId) : ':guest';
  workspace = { userId, suffix };
}

export function guestKey(key: string) {
  return localStorage.getItem(OWNER_KEY) ? key + ':guest' : key;
}

export function scopedKey(key: string) {
  return key + (workspace?.suffix || '');
}

export function hasPersonalWorkspace() {
  return !!workspace?.userId;
}

function workspaceOwner() {
  return workspace ? workspace.userId : localStorage.getItem(OWNER_KEY);
}

export interface SyncBinding { provider: Exclude<SyncProviderType, 'local'>; userId: string | null }
export function getSyncBinding(): SyncBinding | null {
  const provider = localStorage.getItem(scopedKey('onenote_sync_provider')) || 'turso';
  if (provider !== 'turso' && provider !== 'supabase') return null;
  return { provider, userId: workspaceOwner() || null };
}
export function rememberSyncOwner(userId: string | null): void {
  if (!workspace && userId && !localStorage.getItem(OWNER_KEY)) localStorage.setItem(OWNER_KEY, userId);
}
export function isSyncOwner(userId: string): boolean {
  const owner = workspaceOwner();
  return (!workspace && !owner) || owner === userId;
}
