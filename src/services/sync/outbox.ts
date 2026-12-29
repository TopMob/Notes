import { getDB } from '../../db/idb';
import type { OneNoteDB } from '../../db/idb';
import type { IDBPTransaction } from 'idb';
import { getSyncBinding } from './outboxContext';
import type { SyncBinding } from './outboxContext';
import { revisionKey, putRevision } from './revisionState';
import type { RevisionState } from './revisionState';
import { invalidateLocalSyncEpoch } from './localEpoch';
import type { CloudPullResult } from './types';

export type OutboxEntity = 'notebooks' | 'sections' | 'pages';
export const outboxSessionId = crypto.randomUUID();
export interface OutboxEntry extends SyncBinding {
  key: string;
  entity: OutboxEntity;
  entityId: string;
  action: 'put' | 'delete';
  operationId: string;
  sessionId: string;
  createdAt: number;
  base?: string | null;
}
type WriteTransaction = IDBPTransaction<OneNoteDB, any, 'readwrite'>;

export async function queueLocalChange(tx: WriteTransaction, entity: OutboxEntity, entityId: string, action: OutboxEntry['action'] = 'put', binding = getSyncBinding()): Promise<void> {
  if (!binding) { invalidateLocalSyncEpoch(); return; }
  void tx.done.catch(() => {});
  try {
    const key = JSON.stringify([binding.provider, binding.userId, entity, entityId]);
    const previous = await tx.objectStore('syncOutbox').get(key) as OutboxEntry | undefined;
    const state = await tx.objectStore('syncOutbox').get(revisionKey(binding, entity, entityId)) as RevisionState | undefined;
    const base = previous && Object.prototype.hasOwnProperty.call(previous, 'base') ? previous.base : state?.base;
    await tx.objectStore('syncOutbox').put({ ...binding, key, entity, entityId, action, operationId: crypto.randomUUID(), sessionId: outboxSessionId, createdAt: Date.now(), ...(base !== undefined ? { base } : {}) });
  } catch (error) {
    try { tx.abort(); } catch { /* Already aborted. */ }
    throw error;
  }
}

export async function pendingOutbox(binding: SyncBinding, includeDrafts = false): Promise<OutboxEntry[]> {
  const db = await getDB();
  const all = await db.getAll('syncOutbox');
  return all.filter((row): row is OutboxEntry => row.provider === binding.provider && row.userId === binding.userId ||
    includeDrafts && row.provider !== 'state' && row.userId === null);
}

type ParentRef = { entity: 'notebooks' | 'sections'; id: string };

// Offline drafts can start in a template whose parents have never been sent.
// Include just the unconfirmed ancestors in the same scoped cloud read.
export async function unconfirmedParents(binding: SyncBinding, entries: OutboxEntry[]): Promise<ParentRef[]> {
  const db = await getDB();
  const tx = db.transaction(['notebooks', 'sections', 'pages', 'syncOutbox'], 'readonly');
  const seen = new Set(entries.map(entry => `${entry.entity}:${entry.entityId}`));
  const parents: ParentRef[] = [];
  const visit = async (entity: ParentRef['entity'], id: string) => {
    const key = `${entity}:${id}`;
    if (seen.has(key)) return;
    seen.add(key);
    const parent = await tx.objectStore(entity).get(id);
    if (!parent || parent.deletedAt) return;
    const revision = await tx.objectStore('syncOutbox').get(revisionKey(binding, entity, id));
    if (!revision) parents.push({ entity, id });
    if ('notebookId' in parent) await visit('notebooks', parent.notebookId);
  };
  for (const entry of entries) {
    if (entry.action !== 'put' || entry.entity === 'notebooks') continue;
    const row = await tx.objectStore(entry.entity).get(entry.entityId);
    if (!row || row.deletedAt) continue;
    if ('sectionId' in row) await visit('sections', row.sectionId);
    else await visit('notebooks', row.notebookId);
  }
  await tx.done;
  return parents;
}

export async function queueMissingParents(binding: SyncBinding, parents: ParentRef[], cloud: CloudPullResult) {
  const missing = parents.filter(({ entity, id }) => !cloud[entity].some(row => row.id === id));
  if (!missing.length) return [];
  const db = await getDB();
  const tx = db.transaction(['notebooks', 'sections', 'syncOutbox'], 'readwrite');
  const pending: OutboxEntry[] = [];
  for (const { entity, id } of missing) {
    const parent = await tx.objectStore(entity).get(id);
    const key = JSON.stringify([binding.provider, binding.userId, entity, id]);
    const store = tx.objectStore('syncOutbox');
    // A concurrent edit or removal invalidates the batch. Never replace its
    // operation or send an older child against a possibly deleted parent.
    if (!parent || parent.deletedAt || await store.get(key) || await store.get(revisionKey(binding, entity, id))) {
      await tx.done;
      throw new Error('Раздел или блокнот изменился во время синхронизации. Повторите отправку.');
    }
    await queueLocalChange(tx, entity, id, 'put', binding);
    pending.push(await store.get(key) as OutboxEntry);
  }
  await tx.done;
  return pending;
}

export async function acknowledgeOutbox(entry: OutboxEntry, revision?: string | null, contentRevision?: string | null): Promise<void> {
  const db = await getDB();
  const tx = db.transaction('syncOutbox', 'readwrite');
  const current = await tx.store.get(entry.key) as OutboxEntry | undefined;
  if (revision !== undefined) {
    await putRevision(tx, entry, entry.entity, entry.entityId, revision, false, contentRevision);
    if (current && current.operationId !== entry.operationId && current.base === entry.base) await tx.store.put({ ...current, base: revision });
  }
  if (current?.operationId === entry.operationId) await tx.store.delete(entry.key);
  await tx.done;
}

// Metadata, elements and intent are read from one consistent local snapshot.
export async function readOutboxSnapshot(entry: OutboxEntry) {
  const db = await getDB();
  const tx = db.transaction(['syncOutbox', 'notebooks', 'sections', 'pages', 'strokes', 'shapes', 'textBlocks'], 'readonly');
  const current = await tx.objectStore('syncOutbox').get(entry.key) as OutboxEntry | undefined;
  if (!current || current.operationId !== entry.operationId) { await tx.done; return null; }
  const record = await tx.objectStore(entry.entity).get(entry.entityId);
  const page = entry.entity === 'pages' ? record as OneNoteDB['pages']['value'] | undefined : undefined;
  const section = entry.entity === 'sections' ? record as OneNoteDB['sections']['value'] | undefined : page ? await tx.objectStore('sections').get(page.sectionId) : undefined;
  const notebook = entry.entity === 'notebooks' ? record as OneNoteDB['notebooks']['value'] | undefined : section ? await tx.objectStore('notebooks').get(section.notebookId) : undefined;
  const elements = page && entry.action === 'put' && !page.deletedAt ? {
    strokes: await tx.objectStore('strokes').index('by-page').getAll(page.id),
    shapes: await tx.objectStore('shapes').index('by-page').getAll(page.id),
    textBlocks: await tx.objectStore('textBlocks').index('by-page').getAll(page.id),
  } : null;
  await tx.done;
  return { entry: current, record, page, section, notebook, elements };
}

// Explicit UI action only: anonymous drafts are never silently assigned to an account.
export async function claimUnownedOutbox(binding: SyncBinding, allDrafts = false): Promise<void> {
  if (!binding.userId) return;
  const db = await getDB();
  const tx = db.transaction('syncOutbox', 'readwrite');
  const rows = await tx.store.getAll();
  for (const entry of rows.sort((a, b) => ('createdAt' in b ? b.createdAt : 0) - ('createdAt' in a ? a.createdAt : 0))) {
    if (entry.provider === 'state' || entry.userId !== null || !allDrafts && entry.provider !== binding.provider) continue;
    const key = JSON.stringify([binding.provider, binding.userId, entry.entity, entry.entityId]);
    const existing = await tx.store.get(key) as OutboxEntry | undefined;
    // The target may already contain an edit made after login. Keep that
    // intent and the target provider's base, never a foreign revision.
    await queueLocalChange(tx, entry.entity, entry.entityId, existing?.action ?? entry.action, binding);
    await tx.store.delete(entry.key);
  }
  await tx.done;
}
