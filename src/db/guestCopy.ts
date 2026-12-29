import { getDB, openGuest } from './idb';
import { isEmptyStarter } from './initialData';
import { queueLocalChange } from '../services/sync/outbox';
import { getSyncBinding, isSyncOwner } from '../services/sync/outboxContext';
import { assetIds, portableHTML } from '../services/sync/protocol.mjs';
import { syncEngine, useSyncStore } from '../services/sync/syncEngine';
import { generateUniqueSlug, titleToSlug } from '../utils/slug';

const stores = ['notebooks','sections','pages','strokes','shapes','textBlocks','assets','syncOutbox'] as const;

export async function hasGuestNotes() {
  const guest = await openGuest();
  try {
    const tx = guest.transaction([...stores]);
    const [books, sections, pages] = await Promise.all([
      tx.objectStore('notebooks').getAll(), tx.objectStore('sections').getAll(), tx.objectStore('pages').getAll(),
    ]);
    if (!books.length) return false;
    if (!isEmptyStarter(books, sections, pages)) return true;
    const counts = await Promise.all([tx.objectStore('strokes').count(), tx.objectStore('shapes').count(), tx.objectStore('textBlocks').count()]);
    return counts.some(Boolean);
  } finally { guest.close(); }
}

async function readGuest() {
  const guest = await openGuest();
  try {
    const tx = guest.transaction([...stores]);
    const [books, sections, pages, strokes, shapes, textBlocks, outbox] = await Promise.all([
      tx.objectStore('notebooks').getAll(), tx.objectStore('sections').getAll(), tx.objectStore('pages').getAll(),
      tx.objectStore('strokes').getAll(), tx.objectStore('shapes').getAll(), tx.objectStore('textBlocks').getAll(),
      tx.objectStore('syncOutbox').getAll(),
    ]);
    if (outbox.some(row => row.userId)) throw Error('Эти записи уже связаны с другим аккаунтом.');
    const bookIds = new Map(books.filter(b => !b.deletedAt).map(b => [b.id, 'nb-' + crypto.randomUUID()]));
    const sectionIds = new Map(sections.filter(s => !s.deletedAt && bookIds.has(s.notebookId)).map(s => [s.id, 'sec-' + crypto.randomUUID()]));
    const pageIds = new Map(pages.filter(p => !p.deletedAt && sectionIds.has(p.sectionId)).map(p => [p.id, 'page-' + crypto.randomUUID()]));
    const blocks = textBlocks.filter(b => pageIds.has(b.pageId));
    const images = new Map<string,string>();
    const originals = await Promise.all(assetIds({textBlocks:blocks}).map(async id => {
      const file = await tx.objectStore('assets').get(id);
      if (!file?.blob.size) throw Error('В гостевых записях отсутствует оригинал изображения. Копирование отменено.');
      const newId = 'asset_' + crypto.randomUUID();
      images.set(id, newId);
      return { ...file, id:newId, pageId:pageIds.get(file.pageId || '') };
    }));
    await tx.done;
    return { books, sections, pages, strokes, shapes, blocks, bookIds, sectionIds, pageIds, originals, images };
  } finally { guest.close(); }
}

// Explicit copy only. Neither replacing an existing notebook nor changing the
// guest database is allowed. Fresh IDs make imported copies independent.
export async function copyGuestNotes(userId: string) {
  const {books, sections, pages, strokes, shapes, blocks, bookIds, sectionIds, pageIds, originals, images} = await readGuest();
  const db = await getDB();
  const binding = getSyncBinding();
  const provider = useSyncStore.getState().providerType;
  const check = () => {
    const state = useSyncStore.getState();
    if (!userId || !isSyncOwner(userId) || state.userId !== userId || provider !== state.providerType) {
      throw Error('Аккаунт или хранилище изменились. Копирование отменено.');
    }
  };
  check();
  if (!pageIds.size) throw Error('В гостевом блокноте нет активных страниц.');
  const tx = db.transaction([...stores], 'readwrite');
  try {
    const existing = await tx.objectStore('pages').getAll();
    const slugs = existing.flatMap(p => [p.slug || titleToSlug(p.title), ...p.slugAliases || []]);
    const order = await tx.objectStore('notebooks').count();
    for (const book of books) {
      const id = bookIds.get(book.id);
      if (!id) continue;
      await tx.objectStore('notebooks').add({ ...book, id, order:order+book.order, title:book.title + ' (копия)' });
      await queueLocalChange(tx, 'notebooks', id, 'put', binding);
    }
    for (const section of sections) {
      const id = sectionIds.get(section.id);
      if (!id) continue;
      await tx.objectStore('sections').add({ ...section, id, notebookId:bookIds.get(section.notebookId)! });
      await queueLocalChange(tx, 'sections', id, 'put', binding);
    }
    for (const page of pages) {
      const id = pageIds.get(page.id);
      if (!id) continue;
      const slug = generateUniqueSlug(page.title, slugs);
      slugs.push(slug);
      await tx.objectStore('pages').add({ ...page, id, sectionId:sectionIds.get(page.sectionId)!, slug, slugAliases:[] });
      await queueLocalChange(tx, 'pages', id, 'put', binding);
    }
    for (const file of originals) await tx.objectStore('assets').add(file);
    for (const block of blocks) {
      const contentHTML = portableHTML(block.contentHTML).replace(/(\bdata-asset-id\s*=\s*["'])([^"']+)(["'])/gi,
        (_, prefix, id, end) => prefix + (images.get(id) || id) + end);
      await tx.objectStore('textBlocks').add({ ...block, contentHTML, id:'tb-' + crypto.randomUUID(), pageId:pageIds.get(block.pageId)! });
    }
    for (const line of strokes) {
      const pageId = pageIds.get(line.pageId);
      if (pageId) await tx.objectStore('strokes').add({ ...line, id:'stroke-' + crypto.randomUUID(), pageId });
    }
    for (const shape of shapes) {
      const pageId = pageIds.get(shape.pageId);
      if (pageId) await tx.objectStore('shapes').add({ ...shape, id:'shape-' + crypto.randomUUID(), pageId });
    }
    check();
    await tx.done;
  } catch (error) {
    try { tx.abort(); } catch { /* Already aborted. */ }
    await tx.done.catch(() => {});
    throw error;
  }
  syncEngine.notifyChange({
    notebooks:books.filter(b => bookIds.has(b.id)).map(b => ({ ...b, id:bookIds.get(b.id)! })),
    sections:sections.filter(s => sectionIds.has(s.id)).map(s => ({ ...s, id:sectionIds.get(s.id)! })),
    pages:pages.filter(p => pageIds.has(p.id)).map(p => ({ ...p, id:pageIds.get(p.id)! })),
  });
  return pageIds.size;
}
