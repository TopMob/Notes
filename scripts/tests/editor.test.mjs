import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadTs } from './helpers/load-ts.mjs';

const block = { id:'b', pageId:'p', x:10, y:5, width:400, zIndex:3, contentHTML:'' };

function fixture(initial = []) {
  const writes = [];
  globalThis.localStorage = { getItem: () => null };
  const { useCanvasStore: store } = loadTs('src/store/useCanvasStore.ts', {
    '../db/storage': {
      savePageDiff: async (id, diff) => writes.push({id,diff}),
      loadPageData: async () => ({ strokes:[], shapes:[], textBlocks:[] }),
    },
  });
  store.setState({ currentPageId:'p', textBlocks:initial });
  return { store, actions:store.getState(), writes };
}

test('active input immediately dirties the note and redo restores the final draft, even across a flush', async () => {
  const { store, actions, writes } = fixture();
  actions.addTextBlock(block);
  actions.editText('b', 'first');
  await actions.flushAllSaves();
  assert.equal(writes.at(-1).diff.textBlocks.put[0].contentHTML, 'first');
  actions.editText('b', 'final');
  assert.equal(store.getState().saveStatus, 'unsaved');
  actions.editText('b', 'final', true);
  actions.undo();
  await actions.flushAllSaves();
  assert.deepEqual(writes.at(-1).diff.textBlocks.deleteIds, ['b']);
  assert.deepEqual(store.getState().textBlocks, []);
  actions.redo();
  await actions.flushAllSaves();
  assert.equal(writes.at(-1).diff.textBlocks.put[0].contentHTML, 'final');
});

test('a later session, deletion, and edits after undo keep separate history', async () => {
  const { actions, store } = fixture([{...block, contentHTML:'before'}]);
  const contents = () => store.getState().textBlocks[0]?.contentHTML;
  actions.editText('b','after',true);
  actions.editText('b','<br>');
  actions.editText('b',null,true);
  assert.equal(contents(),undefined);
  actions.undo();
  assert.equal(contents(),'after');
  actions.undo();
  assert.equal(contents(),'before');
  actions.redo();
  assert.equal(contents(),'after');
  actions.editText('b','branch',true);
  assert.equal(store.getState().canRedo,false);
  actions.undo();
  assert.equal(contents(),'after');
  await actions.flushAllSaves();
});

test('height measurements publish once per batch and clear with the page and undo history', async () => {
  const { store, actions, writes } = fixture();
  let published = 0;
  store.subscribe(() => published++);
  const heights = new Map(Array.from({ length:600 }, (_,i) => [String(i),36]));
  actions.setTextBlockHeights(heights);
  actions.setTextBlockHeights(heights);
  assert.equal(published,1);
  assert.deepEqual(actions.getUnsavedPageIds(),[]);
  actions.addTextBlock(block);
  actions.editText('b','final');
  await actions.loadPage(null);
  assert.equal(writes.at(-1).diff.textBlocks.put[0].contentHTML,'final');
  assert.deepEqual(store.getState().textBlockHeights,{});
  assert.equal(store.getState().canUndo,false);
  assert.equal(store.getState().currentPageId,null);
});

test('new notes fit the visible canvas at phone width, including high zoom and edge taps', async () => {
  for (const zoom of [0.2, 1, 1.5, 5]) {
    const { actions, store } = fixture();
    const x = 340;
    actions.setCamera({x,y:0,zoom});
    actions.setTextViewportWidth(346);
    actions.addTextBlock({...block,x:x+170/zoom});
    const [created] = store.getState().textBlocks;
    assert.ok((created.x - x) * zoom + 173 >= 10);
    assert.ok((created.x + created.width - x) * zoom + 173 <= 336);
    await actions.flushAllSaves();
  }
});
