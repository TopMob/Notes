/**
 * АРХИТЕКТУРНЫЙ ИНВАРИАНТ (Local-First):
 * Локальное хранилище IndexedDB работает ТОЛЬКО с сырыми объектами JavaScript (structured clone).
 * Здесь НИКОГДА не вызывается compressJson / decompressJson. Это обеспечивает максимальную
 * производительность (60 FPS) и надёжность при работе на холсте.
 */

import { getDB, ImageAssetRecord } from './idb';
import { syncEngine } from '../services/sync/syncEngine';
import { assetManager } from '../services/assets/assetManager';
import { collectImageIds, inAssetHistory } from './assetHistory';
import { assetIds, portableHTML } from '../services/sync/protocol.mjs';
import { BackupAsset, decodeAssets, encodeAsset } from './backupAssets';
import { validateLegacyBackup } from './backupValidation';
import { queueLocalChange, OutboxEntity } from '../services/sync/outbox';
import { getSyncBinding } from '../services/sync/outboxContext';
import { Notebook, Section, Page } from '../types/notebook';
import { Stroke, ShapeObject, Camera, CanvasBackground } from '../types/canvas';
import { TextBlock } from '../types/textblock';
import { createInitialData } from './initialData';

async function persistEntity(entity: OutboxEntity, value: Notebook | Section | Page, sync = true): Promise<void> {
  const binding = getSyncBinding();
  const db = await getDB();
  const tx = db.transaction([entity, 'syncOutbox'], 'readwrite');
  await tx.objectStore(entity).put(value);
  if (sync) await queueLocalChange(tx, entity, value.id, value.deletedAt ? 'delete' : 'put', binding);
  await tx.done;
}

export async function initStorage(): Promise<void> {
  const db = await getDB();
  if ((await db.getAll('notebooks')).length) return;
  const stores = ['notebooks', 'sections', 'pages', 'strokes', 'shapes', 'textBlocks', 'assets'] as const;
  if ((await Promise.all(stores.map(name => db.count(name)))).some(Boolean)) return;
  // StrictMode or two windows may have observed an empty database together.
  // Check again under the write lock before generating unique starter IDs.
  const tx = db.transaction([...stores], 'readwrite');
  if (!(await Promise.all(stores.map(name => tx.objectStore(name).count()))).some(Boolean)) {
    const { notebook, section, page } = createInitialData();
    await tx.objectStore('notebooks').add(notebook);
    await tx.objectStore('sections').add(section);
    await tx.objectStore('pages').add(page);
  }
  await tx.done;
}

export async function loadNotebooks(): Promise<Notebook[]> {
  const db = await getDB();
  const notebooks = await db.getAllFromIndex('notebooks', 'by-order');
  return notebooks.filter((nb) => !nb.deletedAt);
}

export async function loadSections(notebookId: string): Promise<Section[]> {
  const db = await getDB();
  const tx = db.transaction(['notebooks', 'sections']);
  const notebook = await tx.objectStore('notebooks').get(notebookId);
  if (!notebook || notebook.deletedAt) return [];
  const sections = await tx.objectStore('sections').index('by-notebook').getAll(notebookId);
  return sections.filter((s) => !s.deletedAt).sort((a, b) => a.order - b.order);
}

export async function loadPages(sectionId: string): Promise<Page[]> {
  const db = await getDB();
  const tx = db.transaction(['notebooks', 'sections', 'pages']);
  const section = await tx.objectStore('sections').get(sectionId);
  if (!section || section.deletedAt) return [];
  const notebook = await tx.objectStore('notebooks').get(section.notebookId);
  if (!notebook || notebook.deletedAt) return [];
  const pages = await tx.objectStore('pages').index('by-section').getAll(sectionId);
  return pages.filter((p) => !p.deletedAt).sort((a, b) => a.order - b.order);
}

export async function loadAllPages(includeTrash = false): Promise<Page[]> {
  const db = await getDB();
  // Reserve slugs of trashed pages for a possible restore. Never navigate through these.
  if (includeTrash) return db.getAll('pages');
  const tx = db.transaction(['notebooks', 'sections', 'pages']);
  const [notebooks, sections, pages] = await Promise.all([
    tx.objectStore('notebooks').getAll(), tx.objectStore('sections').getAll(), tx.objectStore('pages').getAll(),
  ]);
  const liveBooks = new Set(notebooks.filter(nb => !nb.deletedAt).map(nb => nb.id));
  const liveSections = new Set(sections.filter(s => !s.deletedAt && liveBooks.has(s.notebookId)).map(s => s.id));
  return pages.filter(p => !p.deletedAt && liveSections.has(p.sectionId));
}

export async function loadPageData(pageId: string): Promise<{
  strokes: Stroke[];
  shapes: ShapeObject[];
  textBlocks: TextBlock[];
}> {
  const db = await getDB();
  const strokes = await db.getAllFromIndex('strokes', 'by-page', pageId);
  const shapes = await db.getAllFromIndex('shapes', 'by-page', pageId);
  const textBlocks = await db.getAllFromIndex('textBlocks', 'by-page', pageId);

  // Предзагрузка медиа-ассетов страницы в память для мгновенного отображения без битых ссылок
  try {
    const assets = await db.getAllFromIndex('assets', 'by-page', pageId);
    for (const asset of assets) {
      assetManager.registerAsset(asset.id, asset.blob);
    }
  } catch {
    // ignore
  }

  return { strokes, shapes, textBlocks };
}

export interface PageDiff {
  strokes?: { put?: Stroke[]; deleteIds?: string[] };
  shapes?: { put?: ShapeObject[]; deleteIds?: string[] };
  textBlocks?: { put?: TextBlock[]; deleteIds?: string[] };
  metadata?: Partial<Pick<Page, 'title' | 'camera' | 'background'>>;
}

/**
 * Атомарное сохранение diff-изменений страницы в рамках одной транзакции IndexedDB.
 * Выполняет точечные put и delete без полного сканирования getAllKeys.
 */
export async function savePageDiff(pageId: string, diff: PageDiff): Promise<void> {
  const binding = getSyncBinding();
  const db = await getDB();
  const tx = db.transaction(['sections', 'pages', 'strokes', 'shapes', 'textBlocks', 'syncOutbox'], 'readwrite');

  if (diff.strokes) {
    const store = tx.objectStore('strokes');
    if (diff.strokes.deleteIds && diff.strokes.deleteIds.length > 0) {
      for (const id of diff.strokes.deleteIds) {
        await store.delete(id);
      }
    }
    if (diff.strokes.put && diff.strokes.put.length > 0) {
      for (const stroke of diff.strokes.put) {
        await store.put(stroke);
      }
    }
  }

  if (diff.shapes) {
    const store = tx.objectStore('shapes');
    if (diff.shapes.deleteIds && diff.shapes.deleteIds.length > 0) {
      for (const id of diff.shapes.deleteIds) {
        await store.delete(id);
      }
    }
    if (diff.shapes.put && diff.shapes.put.length > 0) {
      for (const shape of diff.shapes.put) {
        await store.put(shape);
      }
    }
  }

  if (diff.textBlocks) {
    const store = tx.objectStore('textBlocks');
    if (diff.textBlocks.deleteIds && diff.textBlocks.deleteIds.length > 0) {
      for (const id of diff.textBlocks.deleteIds) {
        await store.delete(id);
      }
    }
    if (diff.textBlocks.put && diff.textBlocks.put.length > 0) {
      for (const block of diff.textBlocks.put) {
        await store.put(block);
      }
    }
  }

  let fullUpdatedPage: Page | null = null;
  if (diff.metadata) {
    const pageStore = tx.objectStore('pages');
    const existing = await pageStore.get(pageId);
    if (existing) {
      fullUpdatedPage = { ...existing, ...diff.metadata };
      if (!fullUpdatedPage.sectionId) {
        const allSecs = await tx.objectStore('sections').getAll();
        fullUpdatedPage.sectionId = allSecs[0]?.id || 'sec-quick-notes';
      }
      await pageStore.put(fullUpdatedPage);
    }
  }

  const hasCloudChanges = Boolean(
    (diff.strokes && ((diff.strokes.put && diff.strokes.put.length > 0) || (diff.strokes.deleteIds && diff.strokes.deleteIds.length > 0))) ||
    (diff.shapes && ((diff.shapes.put && diff.shapes.put.length > 0) || (diff.shapes.deleteIds && diff.shapes.deleteIds.length > 0))) ||
    (diff.textBlocks && ((diff.textBlocks.put && diff.textBlocks.put.length > 0) || (diff.textBlocks.deleteIds && diff.textBlocks.deleteIds.length > 0))) ||
    (diff.metadata && Object.keys(diff.metadata).some(key => key !== 'camera'))
  );

  if (hasCloudChanges) {
    await queueLocalChange(tx, 'pages', pageId, 'put', binding);
  }
  await tx.done;

  if (hasCloudChanges) {
    syncEngine.notifyChange({
      pageElements: {
        pageId,
        strokes: diff.strokes?.put,
        shapes: diff.shapes?.put,
        textBlocks: diff.textBlocks?.put,
      },
      pages: fullUpdatedPage ? [fullUpdatedPage] : undefined,
    });
  }
}

/**
 * Полное сохранение состояния страницы в одной атомарной транзакции (для миграций / full sync).
 */
export async function savePageFull(
  pageId: string,
  data: {
    strokes: Stroke[];
    shapes: ShapeObject[];
    textBlocks: TextBlock[];
    camera?: Camera;
    background?: CanvasBackground;
  }
): Promise<void> {
  const db = await getDB();
  const tx = db.transaction(['pages', 'strokes', 'shapes', 'textBlocks', 'syncOutbox'], 'readwrite');

  const strokeStore = tx.objectStore('strokes');
  const existingStrokes = await strokeStore.index('by-page').getAllKeys(pageId);
  for (const k of existingStrokes) await strokeStore.delete(k);
  for (const s of data.strokes) await strokeStore.put(s);

  const shapeStore = tx.objectStore('shapes');
  const existingShapes = await shapeStore.index('by-page').getAllKeys(pageId);
  for (const k of existingShapes) await shapeStore.delete(k);
  for (const sh of data.shapes) await shapeStore.put(sh);

  const tbStore = tx.objectStore('textBlocks');
  const existingTb = await tbStore.index('by-page').getAllKeys(pageId);
  for (const k of existingTb) await tbStore.delete(k);
  for (const tb of data.textBlocks) await tbStore.put(tb);

  let updatedPage: Page | null = null;
  if (data.camera || data.background) {
    const pageStore = tx.objectStore('pages');
    const page = await pageStore.get(pageId);
    if (page) {
      updatedPage = {
        ...page,
        ...(data.camera ? { camera: data.camera } : {}),
        ...(data.background ? { background: data.background } : {}),
        updatedAt: Date.now(),
      };
      await pageStore.put(updatedPage);
    }
  }

  await queueLocalChange(tx, 'pages', pageId);
  await tx.done;

  syncEngine.notifyChange({
    pageElements: {
      pageId,
      strokes: data.strokes,
      shapes: data.shapes,
      textBlocks: data.textBlocks,
    },
    pages: updatedPage ? [updatedPage] : undefined,
  });
}

export async function savePageStrokes(pageId: string, strokes: Stroke[]): Promise<void> {
  const db = await getDB();
  const tx = db.transaction(['strokes', 'syncOutbox'], 'readwrite');
  const store = tx.objectStore('strokes');

  const existing = await store.index('by-page').getAllKeys(pageId);
  for (const key of existing) {
    await store.delete(key);
  }

  for (const stroke of strokes) {
    await store.put(stroke);
  }

  await queueLocalChange(tx, 'pages', pageId);
  await tx.done;
  syncEngine.notifyChange({ pageElements: { pageId } });
}

export async function savePageShapes(pageId: string, shapes: ShapeObject[]): Promise<void> {
  const db = await getDB();
  const tx = db.transaction(['shapes', 'syncOutbox'], 'readwrite');
  const store = tx.objectStore('shapes');

  const existing = await store.index('by-page').getAllKeys(pageId);
  for (const key of existing) {
    await store.delete(key);
  }

  for (const shape of shapes) {
    await store.put(shape);
  }

  await queueLocalChange(tx, 'pages', pageId);
  await tx.done;
  syncEngine.notifyChange({ pageElements: { pageId } });
}

export async function savePageTextBlocks(pageId: string, textBlocks: TextBlock[]): Promise<void> {
  const db = await getDB();
  const tx = db.transaction(['textBlocks', 'syncOutbox'], 'readwrite');
  const store = tx.objectStore('textBlocks');

  const existing = await store.index('by-page').getAllKeys(pageId);
  for (const key of existing) {
    await store.delete(key);
  }

  for (const block of textBlocks) {
    await store.put(block);
  }

  await queueLocalChange(tx, 'pages', pageId);
  await tx.done;
  syncEngine.notifyChange({ pageElements: { pageId } });
}

export async function updatePageMetadata(
  pageId: string,
  updates: Partial<Pick<Page, 'title' | 'camera' | 'background' | 'slug' | 'slugAliases'>>
): Promise<void> {
  const db = await getDB();
  const page = await db.get('pages', pageId);
  if (page) {
    const updated: Page = { ...page, ...updates };
    if (!updated.sectionId) {
      const allSecs = await db.getAll('sections');
      updated.sectionId = allSecs[0]?.id || 'sec-quick-notes';
    }
    const needsSync = Object.keys(updates).some(key => ['title', 'background'].includes(key));
    await persistEntity('pages', updated, needsSync);
    if (needsSync) syncEngine.notifyChange({ pages: [updated] });
  }
}

export async function createNotebook(notebook: Notebook): Promise<void> {
  await persistEntity('notebooks', notebook);
  syncEngine.notifyChange({ notebooks: [notebook] });
}

export async function renameNotebook(notebookId: string, title: string): Promise<void> {
  const db = await getDB();
  const nb = await db.get('notebooks', notebookId);
  if (nb) {
    nb.title = title;
    nb.updatedAt = Date.now();
    await persistEntity('notebooks', nb);
    syncEngine.notifyChange({ notebooks: [nb] });
  }
}

export async function deleteNotebook(notebookId: string): Promise<void> {
  const db = await getDB();
  const now = Date.now();
  const tx = db.transaction(['notebooks', 'sections', 'pages', 'strokes', 'shapes', 'textBlocks', 'syncOutbox'], 'readwrite');
  const nb = await tx.objectStore('notebooks').get(notebookId);
  if (nb) {
    nb.deletedAt = now;
    nb.updatedAt = now;
    await tx.objectStore('notebooks').put(nb);
  }
  const secs = await tx.objectStore('sections').index('by-notebook').getAll(notebookId);
  const secIds = secs.map((s) => s.id);
  const pageIds: string[] = [];
  for (const s of secs) {
    s.deletedAt = now;
    s.updatedAt = now;
    await tx.objectStore('sections').put(s);
    const pages = await tx.objectStore('pages').index('by-section').getAll(s.id);
    for (const p of pages) {
      p.deletedAt = now;
      p.updatedAt = now;
      pageIds.push(p.id);
      await tx.objectStore('pages').put(p);
    }
  }
  await queueLocalChange(tx, 'notebooks', notebookId, 'delete');
  for (const id of secIds) await queueLocalChange(tx, 'sections', id, 'delete');
  for (const id of pageIds) await queueLocalChange(tx, 'pages', id, 'delete');
  await tx.done;

  syncEngine.notifyDelete({
    notebookIds: [notebookId],
    sectionIds: secIds,
    pageIds,
  });
}

export async function createSection(section: Section): Promise<void> {
  await persistEntity('sections', section);
  syncEngine.notifyChange({ sections: [section] });
}

export async function createPage(page: Page): Promise<void> {
  await persistEntity('pages', page);
  syncEngine.notifyChange({ pages: [page] });
}

export interface TrashItems { sections: Section[]; pages: Page[] }

// Delete exactly the records shown in the confirmation. The checks and every
// removal share one transaction, including children, images and sync intents.
export async function purgeTrash(items: TrashItems): Promise<void> {
  if ([...items.sections, ...items.pages].some(item => !item.deletedAt)) {
    throw new Error('В списке есть восстановленные заметки. Обновите корзину.');
  }
  await deleteRows(items);
}

async function deleteRows({ sections, pages }: TrashItems) {
  const binding = getSyncBinding();
  const db = await getDB();
  const tx = db.transaction(['sections', 'pages', 'strokes', 'shapes', 'textBlocks', 'assets', 'syncOutbox'], 'readwrite');
  const sectionIds = new Set(sections.map(s => s.id));
  const pageIds = new Set(pages.map(p => p.id));
  const removedAssets: string[] = [];
  const changed = 'Содержимое корзины изменилось. Проверьте список перед удалением.';
  try {
    for (const section of sections) {
      const current = await tx.objectStore('sections').get(section.id);
      if (!current || current.deletedAt !== section.deletedAt || current.notebookId !== section.notebookId) throw new Error(changed);
      const children = await tx.objectStore('pages').index('by-section').getAll(section.id);
      if (children.some(p => !p.deletedAt)) {
        throw new Error('В разделе есть восстановленные страницы. Сначала восстановите раздел.');
      }
      if (children.some(p => !pageIds.has(p.id))) throw new Error(changed);
    }
    for (const page of pages) {
      const current = await tx.objectStore('pages').get(page.id);
      if (!current || current.deletedAt !== page.deletedAt || current.sectionId !== page.sectionId) throw new Error(changed);
    }

    for (const entry of await tx.objectStore('syncOutbox').getAll()) {
      if (!(entry.entity === 'pages' && pageIds.has(entry.entityId) ||
            entry.entity === 'sections' && sectionIds.has(entry.entityId))) continue;
      if (entry.provider === 'state' ? entry.conflict : entry.action === 'put' &&
          (binding?.provider !== entry.provider || binding.userId !== entry.userId)) {
        throw new Error('В корзине есть несогласованные версии. Проверьте синхронизацию этих заметок перед удалением.');
      }
    }

    const candidates = new Set<string>();
    for (const pageId of pageIds) {
      const blocks = await tx.objectStore('textBlocks').index('by-page').getAll(pageId);
      collectImageIds(blocks, candidates);
      for (const block of blocks) await tx.objectStore('textBlocks').delete(block.id);
      for (const name of ['strokes', 'shapes'] as const) {
        const store = tx.objectStore(name);
        const keys = await store.index('by-page').getAllKeys(pageId);
        await Promise.all(keys.map(key => store.delete(key)));
      }
      await tx.objectStore('pages').delete(pageId);
      await queueLocalChange(tx, 'pages', pageId, 'delete', binding);
    }
    for (const id of sectionIds) {
      await tx.objectStore('sections').delete(id);
      await queueLocalChange(tx, 'sections', id, 'delete', binding);
    }

    // Only collect originals previously referenced by these blocks. Legacy
    // backups and unrelated orphaned assets must survive. Other pages include
    // trash, archived conflict versions and the source of pending uploads.
    if (candidates.size) {
      const retained = new Set<string>();
      collectImageIds(await tx.objectStore('textBlocks').getAll(), retained);
      for (const id of candidates) {
        if (retained.has(id) || inAssetHistory(id)) continue;
        await tx.objectStore('assets').delete(id);
        removedAssets.push(id);
      }
    }
    await tx.done;
  } catch (error) {
    try { tx.abort(); } catch { /* Already aborted. */ }
    await tx.done.catch(() => {});
    throw error;
  }
  for (const id of removedAssets) assetManager.revoke(id);
  syncEngine.notifyDelete({ sectionIds: [...sectionIds], pageIds: [...pageIds] });
}

export async function deletePage(pageId: string): Promise<void> {
  const db = await getDB();
  const page = await db.get('pages', pageId);
  if (page) await deleteRows({ sections: [], pages: [page] });
}

export async function updateSection(
  sectionId: string,
  updates: Partial<Pick<Section, 'title' | 'color' | 'order'>>
): Promise<void> {
  const db = await getDB();
  const sec = await db.get('sections', sectionId);
  if (sec) {
    const updated: Section = { ...sec, ...updates };
    await persistEntity('sections', updated);
    syncEngine.notifyChange({ sections: [updated] });
  }
}

export async function moveToTrashSection(sectionId: string): Promise<void> {
  const db = await getDB();
  const now = Date.now();
  const tx = db.transaction(['sections', 'pages', 'syncOutbox'], 'readwrite');
  const sec = await tx.objectStore('sections').get(sectionId);
  const pages = await tx.objectStore('pages').index('by-section').getAll(sectionId);
  const pageIds: string[] = [];

  if (sec) {
    sec.deletedAt = now;
    await tx.objectStore('sections').put(sec);
  }

  for (const p of pages) {
    p.deletedAt = now;
    pageIds.push(p.id);
    await tx.objectStore('pages').put(p);
  }

  await queueLocalChange(tx, 'sections', sectionId, 'delete');
  for (const id of pageIds) await queueLocalChange(tx, 'pages', id, 'delete');
  await tx.done;

  syncEngine.notifyDelete({
    sectionIds: [sectionId],
    pageIds,
  });
}

async function restoreFromTrash(target: { pageId: string } | { sectionId: string }): Promise<void> {
  const binding = getSyncBinding();
  const db = await getDB();
  const tx = db.transaction(['notebooks', 'sections', 'pages', 'syncOutbox'], 'readwrite');
  const notebooks: Notebook[] = [], sections: Section[] = [], pages: Page[] = [];
  try {
    const page = 'pageId' in target ? await tx.objectStore('pages').get(target.pageId) : undefined;
    const sectionId = 'sectionId' in target ? target.sectionId : page?.sectionId;
    const section = sectionId && await tx.objectStore('sections').get(sectionId);
    if (!section) throw new Error('Раздел не найден. Обновите корзину или восстановите заметки из копии.');
    const notebook = await tx.objectStore('notebooks').get(section.notebookId);
    if (!notebook) throw new Error('Блокнот не найден. Обновите корзину или восстановите заметки из копии.');

    // Restoring a page reactivates its parents, but leaves siblings in trash.
    if (notebook.deletedAt) {
      delete notebook.deletedAt;
      await tx.objectStore('notebooks').put(notebook);
      await queueLocalChange(tx, 'notebooks', notebook.id, 'put', binding);
      notebooks.push(notebook);
    }
    if (section.deletedAt) {
      delete section.deletedAt;
      await tx.objectStore('sections').put(section);
      await queueLocalChange(tx, 'sections', section.id, 'put', binding);
      sections.push(section);
    }
    const children = page ? [page] : await tx.objectStore('pages').index('by-section').getAll(section.id);
    for (const child of children) {
      if (!child.deletedAt) continue;
      delete child.deletedAt;
      await tx.objectStore('pages').put(child);
      await queueLocalChange(tx, 'pages', child.id, 'put', binding);
      pages.push(child);
    }
    await tx.done;
  } catch (error) {
    try { tx.abort(); } catch { /* Already aborted. */ }
    await tx.done.catch(() => {});
    throw error;
  }
  syncEngine.notifyChange({ notebooks, sections, pages });
}

export function restoreSection(sectionId: string) {
  return restoreFromTrash({ sectionId });
}

export async function moveToTrashPage(pageId: string): Promise<void> {
  const db = await getDB();
  const tx = db.transaction(['pages', 'syncOutbox'], 'readwrite');
  const page = await tx.objectStore('pages').get(pageId);
  if (!page || page.deletedAt) return;
  await tx.objectStore('pages').put({ ...page, deletedAt: Date.now() });
  await queueLocalChange(tx, 'pages', pageId, 'delete');
  await tx.done;
  syncEngine.notifyDelete({ pageIds: [pageId] });
}

export function restorePage(pageId: string) {
  return restoreFromTrash({ pageId });
}

export async function loadTrash(): Promise<TrashItems> {
  const db = await getDB();
  const tx = db.transaction(['sections', 'pages']);
  const [allSections, allPages] = await Promise.all([
    tx.objectStore('sections').getAll(), tx.objectStore('pages').getAll(),
  ]);
  return {
    sections: allSections.filter(s => s.deletedAt),
    pages: allPages.filter(p => p.deletedAt),
  };
}

export interface FullDatabaseBackup {
  version: 2;
  exportedAt: number;
  data: {
    notebooks: Notebook[];
    sections: Section[];
    pages: Page[];
    strokes: Stroke[];
    shapes: ShapeObject[];
    textBlocks: TextBlock[];
    assets: BackupAsset[];
  };
}

/**
 * Создание полного оффлайн-бэкапа базы данных в формат JSON.
 * Гарантирует сохранение всех заметок и рукописных штрихов даже при сбое облака.
 */
export async function exportFullBackup(): Promise<string> {
  const db = await getDB();
  const tx = db.transaction(['notebooks', 'sections', 'pages', 'strokes', 'shapes', 'textBlocks', 'assets'], 'readonly');
  const [notebooks, sections, pages, strokes, shapes, textBlocks] = await Promise.all([
    tx.objectStore('notebooks').getAll(), tx.objectStore('sections').getAll(), tx.objectStore('pages').getAll(),
    tx.objectStore('strokes').getAll(), tx.objectStore('shapes').getAll(), tx.objectStore('textBlocks').getAll(),
  ]);
  // Read only referenced originals in the same snapshot as the notes.
  const originals = await Promise.all(assetIds({ textBlocks }).map(id => tx.objectStore('assets').get(id)));
  await tx.done;
  const assets: BackupAsset[] = [];
  for (const record of originals) {
    if (!record?.blob?.size) throw new Error('Не все изображения доступны на устройстве. Загрузите их и повторите экспорт.');
    assets.push(await encodeAsset(record));
  }

  const backup: FullDatabaseBackup = {
    version: 2,
    exportedAt: Date.now(),
    data: {
      notebooks,
      sections,
      pages,
      strokes,
      shapes,
      textBlocks: textBlocks.map(tb => ({ ...tb, contentHTML: portableHTML(tb.contentHTML) })),
      assets,
    },
  };

  validateLegacyBackup({ version: 1, data: backup.data });
  return JSON.stringify(backup);
}

/**
 * Восстановление полной базы данных из резервной копии JSON.
 * Атомарно перезаписывает таблицы в рамках одной транзакции IndexedDB.
 */
export async function importFullBackup(backupJson: string): Promise<{ success: boolean; stats: string }> {
  const parsed = JSON.parse(backupJson);
  // Both versions share the same six note tables. V1 had no image payload.
  validateLegacyBackup(parsed?.version === 2 ? { version: 1, data: parsed.data } : parsed);
  const assets = parsed.version === 2
    ? await decodeAssets(parsed.data.assets, assetIds(parsed.data))
    : [];

  const {
    notebooks = [],
    sections = [],
    pages = [],
    strokes = [],
    shapes = [],
    textBlocks = [],
  } = parsed.data;

  const db = await getDB();
  syncEngine.invalidateCloudCheckpoints();
  const tx = db.transaction(['notebooks', 'sections', 'pages', 'strokes', 'shapes', 'textBlocks', 'assets'], 'readwrite');

  try {
    await tx.objectStore('notebooks').clear();
    await tx.objectStore('sections').clear();
    await tx.objectStore('pages').clear();
    await tx.objectStore('strokes').clear();
    await tx.objectStore('shapes').clear();
    await tx.objectStore('textBlocks').clear();

    for (const nb of notebooks) await tx.objectStore('notebooks').put(nb);
    for (const sec of sections) await tx.objectStore('sections').put(sec);
    for (const pg of pages) await tx.objectStore('pages').put(pg);
    for (const str of strokes) await tx.objectStore('strokes').put(str);
    for (const sh of shapes) await tx.objectStore('shapes').put(sh);
    for (const tb of textBlocks) await tx.objectStore('textBlocks').put(tb);

    // Preserve unrelated originals (legacy copies and archived cloud versions).
    for (const asset of assets) await tx.objectStore('assets').put(asset);
    await tx.done;
  } catch (error) {
    try { tx.abort(); } catch { /* IndexedDB may already have aborted. */ }
    await tx.done.catch(() => {});
    throw error;
  }
  for (const asset of assets) assetManager.revoke(asset.id);
  syncEngine.invalidateCloudCheckpoints();

  return {
    success: true,
    stats: `Восстановлено: ${notebooks.length} блокнотов, ${sections.length} разделов, ${pages.length} страниц, ${strokes.length} штрихов, ${assets.length} изображений.`,
  };
}

/**
 * Локальное бинарное хранилище изображений (IndexedDB)
 * Хранит сырые оригинальные Blob без компрессии и без base64
 */
export async function saveAssetRecord(asset: ImageAssetRecord): Promise<void> {
  const db = await getDB();
  await db.put('assets', asset);
}

export async function getAssetRecord(id: string): Promise<ImageAssetRecord | undefined> {
  const db = await getDB();
  return db.get('assets', id);
}

export async function getAssetsByPage(pageId: string): Promise<ImageAssetRecord[]> {
  const db = await getDB();
  return db.getAllFromIndex('assets', 'by-page', pageId);
}

export async function deleteAssetRecord(id: string): Promise<void> {
  const db = await getDB();
  await db.delete('assets', id);
}


