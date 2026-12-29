import type { IDBPDatabase } from 'idb';
import type { OneNoteDB, ImageAssetRecord } from '../../db/idb';
import type { CloudPullResult, ISyncProvider } from './types';
import type { SyncBinding } from './outboxContext';
import { canonicalContentVersion, contentVersionHash, versionHash, stable, assetIds } from './protocol.mjs';
import { applyCloudPull, validateCloudPull } from './safePull';
import type { PullRevisions } from './safePull';
import { revisionKey } from './revisionState';
import type { RevisionState } from './revisionState';
import type { OutboxEntity } from './outbox';
import { assetManager } from '../assets/assetManager';
import type { PageElementsBundle } from './compression';
import { localSyncEpoch } from './localEpoch';
import { isEmptyStarter } from '../../db/initialData';

function pageBundles() {
  const pages = new Map<string, PageElementsBundle>();
  return { pages, add(pageId: string, table: keyof PageElementsBundle, row: any) {
    if (!pages.has(pageId)) pages.set(pageId, { strokes: [], shapes: [], textBlocks: [] });
    (pages.get(pageId)![table] as any[]).push(row);
  } };
}

// On restart Turso still verifies every page revision. If ALL pages are
// omitted and the metadata is identical, avoid reading and serializing
// entire semesters of handwriting just to prove that nothing changed.
async function unchangedSnapshot(db: IDBPDatabase<OneNoteDB>, cloud: CloudPullResult, binding: SyncBinding) {
  if (!cloud.pages.length || cloud.elements.length || cloud.omittedPages?.length !== cloud.pages.length) return false;
  validateCloudPull(cloud);
  const epoch = localSyncEpoch();
  const omitted = new Map(cloud.omittedPages.map(page => [page.id, page.revision]));
  const tx = db.transaction(['notebooks', 'sections', 'pages', 'syncOutbox'], 'readonly');
  const rows = await tx.objectStore('syncOutbox').getAll();
  if (rows.some(row => row.provider !== 'state' && row.provider === binding.provider)) return false;
  const states = new Map(rows.filter((row): row is RevisionState => row.provider === 'state').map(row => [row.key, row]));
  for (const entity of ['notebooks', 'sections', 'pages'] as const) {
    const local = await tx.objectStore(entity).getAll();
    if (local.length !== cloud[entity].length) return false;
    const map = new Map(local.map(row => [row.id, row]));
    for (const remote of cloud[entity]) {
      const state = states.get(revisionKey(binding, entity, remote.id));
      const row = map.get(remote.id);
      if (!state?.base || state.localEpoch !== epoch || state.conflict || !row || row.deletedAt || remote.deletedAt) return false;
      if (entity === 'pages' && omitted.get(row.id) !== state.base) return false;
      if (canonicalContentVersion(entity, row) !== canonicalContentVersion(entity, remote)) return false;
    }
  }
  await tx.done;
  return localSyncEpoch() === epoch;
}

type ApplyPull = () => ReturnType<typeof applyCloudPull>;

export async function applyVersionedPull(db: IDBPDatabase<OneNoteDB>, cloud: CloudPullResult, provider: ISyncProvider, binding: SyncBinding, protectedPages: Set<string>, isCurrent: () => boolean, replaceStarter?: (apply: ApplyPull) => ReturnType<ApplyPull>) {
  if (!replaceStarter && !protectedPages.size && await unchangedSnapshot(db, cloud, binding)) {
    if (!isCurrent()) throw new Error('Во время проверки появились новые правки. Синхронизируйте повторно.');
    return { pulled: { notebooks: 0, sections: 0, pages: 0, elements: 0 }, changedPageIds: new Set<string>(), conflicts: new Set<string>() };
  }
  const names = ['notebooks', 'sections', 'pages', 'strokes', 'shapes', 'textBlocks'] as const;
  const tx = db.transaction([...names, 'syncOutbox'], 'readonly');
  const local = await Promise.all([tx.objectStore('notebooks').getAll(), tx.objectStore('sections').getAll(), tx.objectStore('pages').getAll(), tx.objectStore('strokes').getAll(), tx.objectStore('shapes').getAll(), tx.objectStore('textBlocks').getAll()] as const);
  const stateRows = await tx.objectStore('syncOutbox').getAll(); await tx.done;
  const states = new Map(stateRows.filter((r): r is RevisionState => r.provider === 'state').map(r => [r.key, r]));
  const before = stable(local);
  const beforeOutbox = stable(stateRows);
  const epoch = localSyncEpoch();
  const omitted = new Map((cloud.omittedPages || []).map(row => [row.id, row.revision]));
  const localPages = pageBundles(), remotePages = pageBundles();
  for (const [index, table] of ['strokes', 'shapes', 'textBlocks'].entries()) for (const row of local[index + 3]) localPages.add('pageId' in row ? row.pageId : '', table as keyof PageElementsBundle, row);
  const elementTables = { stroke: 'strokes', shape: 'shapes', textBlock: 'textBlocks' } as const;
  for (const row of cloud.elements) if (!row.deletedAt) remotePages.add(row.pageId, elementTables[row.type], row.data);
  const queued = new Set(stateRows.filter(row => row.provider === binding.provider && row.userId === binding.userId).map(row => `${row.entity}:${row.entityId}`));
  const empty: PageElementsBundle = { strokes: [], shapes: [], textBlocks: [] };
  const options: PullRevisions = { binding, accepted: new Set(), protected: new Set(), unchanged: new Set(), bases: [], assets: [], isSnapshotCurrent: (rows, outbox) => localSyncEpoch() === epoch && stable(rows) === before && stable(outbox) === beforeOutbox };
  if (replaceStarter) {
    if (!isEmptyStarter(local[0], local[1], local[2]) || local.slice(3).some(rows => rows.length) || stateRows.length || protectedPages.size) {
      throw new Error('В начальном блокноте появились правки. Синхронизируйте ещё раз после сохранения.');
    }
    // Keep the entire original snapshot for the final atomic comparison.
    // Ignore only empty template metadata while comparing remote revisions.
    options.replaceStarter = true;
  }
  for (const [index, entity] of ['notebooks', 'sections', 'pages'].entries()) {
    const map = new Map(replaceStarter ? [] : local[index].map(row => [row.id, row]));
    for (const remote of cloud[entity as OutboxEntity]) {
      const row = map.get(remote.id);
      const state = states.get(revisionKey(binding, entity as OutboxEntity, remote.id));
      const protectedLocal = queued.has(`${entity}:${remote.id}`) || entity === 'pages' && protectedPages.has(remote.id);
      if (entity === 'pages' && omitted.has(remote.id)) {
        if (!row || state?.conflict || state?.base !== omitted.get(remote.id) || state?.localEpoch !== localSyncEpoch()) throw new Error('Локальная версия страницы изменилась после запроса хешей. Повторите синхронизацию.');
        if (protectedLocal) { options.protected.add(`pages:${remote.id}`); protectedPages.add(remote.id); }
        else options.unchanged.add(`pages:${remote.id}`);
        continue;
      }
      const localElements = entity === 'pages' ? localPages.pages.get(remote.id) || empty : undefined;
      const remoteElements = entity === 'pages' ? remotePages.pages.get(remote.id) || empty : undefined;
      const actual = await versionHash(entity, row, localElements);
      const incoming = await versionHash(entity, remote, remoteElements);
      const actualContent = await contentVersionHash(entity, row, localElements);
      const incomingContent = await contentVersionHash(entity, remote, remoteElements);
      const sameContent = actualContent === incomingContent;
      const bothDeleted = (!row || !!('deletedAt' in row && row.deletedAt)) && !!remote.deletedAt;
      const localChanged = state?.contentBase !== undefined ? state.contentBase !== actualContent : state?.base !== actual;
      let conflict = !bothDeleted && !!row && !sameContent && (protectedLocal || state?.conflict || localChanged);
      if (entity === 'pages' && row && !remote.deletedAt && !sameContent && Object.values(localElements || {}).some(rows => rows.length) && !cloud.completePageIds?.includes(remote.id)) conflict = true;
      // Never bypass a known unsent operation, including metadata-only changes.
      if (protectedLocal && !bothDeleted) options.protected.add(`${entity}:${remote.id}`);
      if (!conflict && (!protectedLocal || bothDeleted)) {
        if (sameContent) options.unchanged.add(`${entity}:${remote.id}`);
        else options.accepted.add(`${entity}:${remote.id}`);
      }
      if (entity === 'pages' && !conflict && !protectedLocal && !remote.deletedAt && provider.downloadAsset) {
        for (const id of assetIds(remoteElements || {})) if (!await db.get('assets', id) && !options.assets.some(asset => asset.id === id)) {
          try {
            const blob = await provider.downloadAsset(id);
            options.assets.push({ id, pageId: remote.id, blob, mimeType: blob.type, createdAt: Date.now() } as ImageAssetRecord);
          } catch {
            conflict = true; options.accepted.delete(`pages:${remote.id}`); break;
          }
        }
      }
      if (conflict) { options.protected.add(`${entity}:${remote.id}`); if (entity === 'pages') protectedPages.add(remote.id); }
      options.bases.push({ entity: entity as OutboxEntity, id: remote.id, hash: incoming, contentHash: incomingContent, canonical: canonicalContentVersion(entity, remote, remoteElements), conflict });
    }
  }
  if (replaceStarter && options.bases.some(row => row.conflict)) throw new Error('Не удалось получить все облачные данные. Начальный блокнот оставлен без изменений.');
  const apply = async () => {
    const result = await applyCloudPull(db, cloud, protectedPages, isCurrent, options);
    if (isCurrent()) for (const asset of options.assets) assetManager.registerAsset(asset.id, asset.blob);
    return result;
  };
  // Keep the editor available while downloading attachments. Only detach
  // the empty starter for the final local transaction and page selection.
  if (!replaceStarter) return apply();
  if (!isCurrent()) throw new Error('В начальном блокноте появились правки. Синхронизируйте ещё раз после сохранения.');
  return replaceStarter(apply);
}
