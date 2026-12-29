import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadTs } from './helpers/load-ts.mjs';

const { buildSearchIndex, searchNotes, SEARCH_PAGE_SIZE } = loadTs('src/db/searchIndex.ts', { './idb': {} });
const data = {
  notebooks: [{ id: 'n', title: 'Колледж' }, { id: 'old', title: 'Удалённый', deletedAt: 1 }],
  sections: [
    { id: 's', notebookId: 'n', title: 'Физика' },
    { id: 'gone', notebookId: 'n', title: 'Удалённый', deletedAt: 1 },
    { id: 'hidden', notebookId: 'old', title: 'Удалённый' },
  ],
  pages: [
    { id: 'p', sectionId: 's', title: 'Архимед-42' },
    { id: 't', sectionId: 's', title: 'Удалённый', deletedAt: 1 },
    { id: 'x', sectionId: 'gone', title: 'Удалённый' },
    { id: 'y', sectionId: 'hidden', title: 'Удалённый' },
    { id: 'z', sectionId: 'missing', title: 'Удалённый' },
  ],
  textBlocks: [
    { id: 'b', pageId: 'p', contentHTML: 'Уравнение '.repeat(30) + 'подъёмная сила' },
    ...['t', 'x', 'y', 'z', 'missing'].map(id => ({ id, pageId: id, contentHTML: 'удалённый' })),
  ],
};
test('search finds titles and late matches, skips hidden and missing ancestors', async () => {
  const index = await buildSearchIndex(data, new AbortController().signal);
  for (const word of ['архимед-42', ' Физика ', 'КОЛЛЕДЖ']) {
    assert.equal(searchNotes(index, word).results[0].location.pageId, 'p');
  }
  assert.equal(searchNotes(index, 'удаленный').total, 0);
  assert.match(searchNotes(index, 'ПОДЪЕМНАЯ  сила').results[0].text, /подъёмная сила/);
  assert.equal(searchNotes(index, '  ').total, 0);
});

test('common search is paged without truncating the match count or losing matches', async () => {
  const textBlocks = Array.from({ length: 3000 }, (_, i) => ({ id: 'b' + i, pageId: 'p', contentHTML: 'Тема ' + i }));
  const index = await buildSearchIndex({ ...data, textBlocks }, new AbortController().signal);
  const hits = searchNotes(index, 'тема');
  assert.equal(hits.total, 3000);
  assert.equal(hits.results.length, SEARCH_PAGE_SIZE);
  assert.equal(searchNotes(index, 'тема', SEARCH_PAGE_SIZE).results[0].blockId, 'b' + SEARCH_PAGE_SIZE);
  assert.equal(searchNotes(index, 'тема', 2999).results[0].blockId, 'b2999');
  await assert.rejects(buildSearchIndex(data, AbortSignal.abort()), {name:'AbortError'});
});

test('navigation rejects a stale search result without changing selection or loading deleted pages', async () => {
  const db = { transaction: () => ({ objectStore: table => ({
    get: async id => data[table].find(row => row.id === id),
    index: () => ({ getAll: async id => data[table].filter(row => row[table === 'pages' ? 'sectionId' : 'notebookId'] === id) }),
  }) }) };
  const loaded = [];
  const canvas = { currentPageId: 'before', flushAllSaves: async () => {}, loadPage: async id => { loaded.push(id); canvas.currentPageId = id; } };
  const { useNotebookStore } = loadTs('src/store/useNotebookStore.ts', {
    '../db/storage': {}, '../db/idb': { getDB: async () => db }, './useCanvasStore': { useCanvasStore: { getState: () => canvas } },
  });
  const state = useNotebookStore.getState();
  for (const id of ['t', 'x', 'y', 'z', 'missing']) assert.equal(await state.navigateToPage(id), false);
  assert.equal(canvas.currentPageId, 'before');
  assert.equal(await state.navigateToPage('p'), true);
  assert.deepEqual(loaded, ['p']);
  assert.deepEqual(useNotebookStore.getState().pages.map(p => p.id), ['p']);
});

test('undo history protects shared asset IDs only for the lifetime of that page', () => {
  const { recordAssetHistory, resetAssetHistory, inAssetHistory } = loadTs('src/db/assetHistory.ts');
  resetAssetHistory([{ contentHTML: '<img data-asset-id="original">' }]);
  recordAssetHistory([{ contentHTML: "<img data-asset-id='added'><img data-asset-id=other>" }]);
  for (const id of ['original','added','other']) assert.equal(inAssetHistory(id), true);
  resetAssetHistory([]);
  assert.equal(inAssetHistory('original'), false);
});
