import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const ts = require('typescript');

// Execute entire actual TS modules. Only IO boundaries are replaced; no copied algorithms.
function loadModule(filename, boundaries = {}, cache = new Map()) {
  const path = resolve(filename);
  if (cache.has(path)) return cache.get(path).exports;
  const module = { exports: {} }; cache.set(path, module);
  const js = ts.transpileModule(readFileSync(path, 'utf8'), { compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS } }).outputText;
  const localRequire = name => {
    if (Object.hasOwn(boundaries, name)) return boundaries[name];
    if (name.endsWith('.mjs')) return require(resolve(dirname(path), name));
    if (name.startsWith('.')) return loadModule(resolve(dirname(path), `${name}.ts`), boundaries, cache);
    return require(name);
  };
  Function('require', 'module', 'exports', js)(localRequire, module, module.exports);
  return module.exports;
}
globalThis.localStorage = { getItem: () => null, setItem: () => {} };
const stroke = (id = 's', color = 'black') => ({ id, pageId: 'p', tool: 'pen', color, points: [{ x: 1, y: 2, pressure: .5, t: 0 }], baseWidth: 3, opacity: 1, blendMode: 'source-over', bounds: { minX: 1, minY: 2, maxX: 1, maxY: 2 }, createdAt: 0 });
function canvas(write, load = async () => ({ strokes: [], shapes: [], textBlocks: [] })) {
  const { useCanvasStore: store, registerCanvasPageLeave } = loadModule('src/store/useCanvasStore.ts', { '../db/storage': { savePageDiff: write, savePageFull: write, loadPageData: load } });
  store.registerPageLeave = registerCanvasPageLeave;
  store.setState({ currentPageId: 'p' }); return store;
}
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

test('move history changes only moved records, retains other edits and persists undo/redo diffs', async () => {
  const writes=[]; const store=canvas(async (_,diff)=>writes.push(diff));
  const first=stroke('moving'), other=stroke('untouched');
  const text={id:'text',pageId:'p',x:0,y:0,width:400,contentHTML:'original',zIndex:10};
  store.setState({strokes:[first,other],textBlocks:[text],selectedStrokeIds:['moving']});
  store.getState().spatialIndex.sync([first,other]);
  const before=store.getState();
  store.getState().moveSelectedItems(10,20);
  store.getState().commitMoveItems(before.strokes,before.shapes,before.textBlocks);
  await store.getState().flushAllSaves();
  assert.deepEqual(writes[0].strokes.put.map(s=>s.id),['moving']);
  assert.equal(writes[0].textBlocks,undefined);
  store.getState().updateTextBlock('text',{contentHTML:'keep newer text'});
  store.getState().undo();
  assert.equal(store.getState().strokes[0].points[0].x,1);
  assert.equal(store.getState().textBlocks[0].contentHTML,'keep newer text');
  assert.equal(store.getState().strokes[1],other);
  await store.getState().flushAllSaves();
  assert.equal(writes[1].strokes.put[0].points[0].x,1);
  store.getState().redo(); await store.getState().flushAllSaves();
  assert.equal(writes[2].strokes.put[0].points[0].x,11);
  assert.equal(store.getState().textBlocks[0].contentHTML,'keep newer text');
});

test('undoing a text move preserves text typed into that same block after moving', async () => {
  const writes=[]; const store=canvas(async (_,diff)=>writes.push(diff));
  const block={id:'text',pageId:'p',x:1,y:2,width:400,contentHTML:'original',zIndex:10};
  store.setState({textBlocks:[block],selectedTextBlockIds:['text']});
  const before=store.getState();
  store.getState().moveSelectedItems(10,20);
  store.getState().commitMoveItems(before.strokes,before.shapes,before.textBlocks);
  store.getState().updateTextBlock('text',{contentHTML:'invaluable new information',width:500});
  store.getState().undo(); await store.getState().flushAllSaves();
  assert.deepEqual(store.getState().textBlocks[0],{...block,contentHTML:'invaluable new information',width:500});
  assert.equal(writes.at(-1).textBlocks.put[0].contentHTML,'invaluable new information');
  store.getState().redo(); await store.getState().flushAllSaves();
  assert.equal(store.getState().textBlocks[0].x,11);
  assert.equal(store.getState().textBlocks[0].contentHTML,'invaluable new information');
});

test('failed local save retains edits, reports error and retries actual diff', async () => {
  const writes = []; let fail = true;
  const store = canvas(async (_, diff) => { writes.push(diff); if (fail) throw Error('QuotaExceededError'); });
  store.getState().addStroke(stroke());
  assert.equal(store.getState().saveStatus, 'unsaved');
  await assert.rejects(store.getState().flushSave());
  assert.equal(store.getState().saveStatus, 'error'); assert.ok(store.getState().saveError);
  await assert.rejects(store.getState().loadPage('other')); assert.equal(store.getState().currentPageId, 'p');
  fail = false; await store.getState().flushAllSaves();
  assert.equal(store.getState().saveStatus, 'saved'); assert.equal(store.getState().saveError, null);
  assert.equal(writes.at(-1).strokes.put[0].id, 's');
});

test('releasing the eraser after autosave of the last line leaves no pending write', async () => {
  const writes = [];
  const store = canvas(async (_, diff) => writes.push(diff));
  const state = store.getState();
  store.setState({ shapes: [{ id: 'line' }] });
  state.deleteShapesSilent(['line']);
  await state.flushSave();
  state.restoreShapesWithDirty([]);
  await state.flushSave();
  assert.deepEqual(state.getUnsavedPageIds(), []);
  state.addStroke(stroke('next'));
  await state.flushSave();
  assert.equal(writes.length, 2);
  assert.deepEqual(writes[0].shapes.deleteIds, ['line']);
  assert.equal(writes[1].strokes.put[0].id, 'next');
});

test('new deletion wins over failed older put', async () => {
  const gate = deferred(); const writes = [];
  const store = canvas(async (_, diff) => { writes.push(diff); if (writes.length === 1) await gate.promise; });
  store.getState().addStroke(stroke());
  const saving = store.getState().flushSave();
  store.getState().deleteStrokesSilent(['s']);
  gate.reject(Error('storage abort')); await assert.rejects(saving);
  await store.getState().flushAllSaves();
  assert.deepEqual(writes[1].strokes.deleteIds, ['s']); assert.equal(writes[1].strokes.put, undefined);
});

test('newer put wins over failed deletion, and metadata merges by newest fields', async () => {
  const gate = deferred(); const writes = [];
  const store = canvas(async (_, diff) => { writes.push(diff); if (writes.length === 1) await gate.promise; });
  store.setState({ strokes: [stroke()] });
  store.getState().deleteStrokesSilent(['s']); store.getState().setBackground('ruled');
  const saving = store.getState().flushSave();
  store.getState().restoreStrokesWithDirty([stroke('s', 'red')]); store.getState().setCamera({ x: 4, y: 5, zoom: 2 });
  gate.reject(Error('storage abort')); await assert.rejects(saving);
  await store.getState().flushAllSaves();
  assert.equal(writes[1].strokes.put[0].color, 'red'); assert.equal(writes[1].strokes.deleteIds, undefined);
  assert.equal(writes[1].metadata.background, 'ruled'); assert.equal(writes[1].metadata.camera.zoom, 2);
});

test('concurrent flushes are serialized; successful old save cannot mark new edits saved', async () => {
  const gate = deferred(); const writes = []; let active = 0, maximum = 0;
  const store = canvas(async (_, diff) => { active++; maximum = Math.max(maximum, active); writes.push(diff); if (writes.length === 1) await gate.promise; active--; });
  store.getState().addStroke(stroke('one'));
  const first = store.getState().flushSave();
  store.getState().addStroke(stroke('two'));
  gate.resolve(); await first;
  assert.equal(store.getState().saveStatus, 'unsaved');
  await Promise.all([store.getState().flushSave(), store.getState().flushSave(), store.getState().flushSave()]);
  assert.equal(maximum, 1); assert.equal(writes.length, 2); assert.equal(writes[1].strokes.put[0].id, 'two');
  assert.equal(store.getState().saveStatus, 'saved');
});

test('continuous input is locally flushed within maximum wait', async () => {
  let writes = 0;
  const store = canvas(async () => { writes++; });
  const start = Date.now();
  const interval = setInterval(() => store.getState().setCamera({ x: Date.now(), y: 0, zoom: 1 }), 100);
  try {
    while (!writes && Date.now() - start < 3000) await new Promise(resolve => setTimeout(resolve, 25));
    assert.ok(writes > 0, 'continuous edits must not postpone saving forever');
  } finally { clearInterval(interval); await store.getState().flushAllSaves(); }
});

function storage(db) {
  return loadModule('src/db/storage.ts', { './idb': { getDB: async () => db }, '../services/sync/syncEngine': { syncEngine: { notifyChange() {}, notifyDelete() {} } }, '../services/assets/assetManager': { assetManager: { registerAsset() {} } } });
}
test('legacy notebook alongside real notes never causes clear or reseeding', async () => {
  let clears = 0, writes = 0;
  const db = { getAll: async name => name === 'notebooks' ? [{ id: 'nb-college' }, { id: 'real' }] : [], count: async () => 0, transaction: () => { throw Error('Should not reseed'); }, put: async () => { writes++; }, clear: async () => { clears++; } };
  await storage(db).initStorage(); assert.equal(clears, 0); assert.equal(writes, 0);
});

test('orphan data without notebooks must not be overwritten by initial defaults', async () => {
  const orphan = { id: 'orphan', title: 'Keep me' };
  const db = { getAll: async name => name === 'pages' ? [orphan] : [], count: async () => 1, transaction: () => { throw Error('Should not reseed'); }, put: async () => { throw Error('Should not guess a parent'); } };
  await storage(db).initStorage();
  assert.equal(orphan.sectionId, undefined);
});

test('invalid or incomplete import is rejected before even opening IndexedDB', async () => {
  const api = storage({ transaction: () => { throw Error('Must not open transaction'); } });
  for (const raw of [{ data: {} }, { version: 1, data: {} }, { version: 99, data: {} }]) await assert.rejects(api.importFullBackup(JSON.stringify(raw)), /Некорректная/);
});

test('valid legacy structure retains aliases/trash; duplicate IDs and broken relations reject', () => {
  const { validateLegacyBackup } = loadModule('src/db/backupValidation.ts');
  const data = { notebooks: [{ id: 'n', title: 'Notebook', order: 0, createdAt: 0 }], sections: [{ id: 'sec', notebookId: 'n', title: 'Section', color: 'red', order: 0 }], pages: [{ id: 'p', sectionId: 'sec', title: 'Page', createdAt: 0, order: 0, camera: { x: 0, y: 0, zoom: 1 }, background: 'plain', slugAliases: ['old'], deletedAt: 1 }], strokes: [stroke()], shapes: [], textBlocks: [] };
  assert.deepEqual(validateLegacyBackup({ version: 1, data }).data.pages[0].slugAliases, ['old']);
  const duplicate = structuredClone(data); duplicate.pages.push(data.pages[0]); assert.throws(() => validateLegacyBackup({ version: 1, data: duplicate }));
  const orphan = structuredClone(data); orphan.pages[0].sectionId = 'missing'; assert.throws(() => validateLegacyBackup({ version: 1, data: orphan }));
});

test('image persistence failure creates no temporary URL and never reports success', async () => {
  const originalCreate = URL.createObjectURL;
  let created = 0, writes = 0;
  URL.createObjectURL = blob => { created++; return originalCreate(blob); };
  const db = {
    get: async () => undefined,
    transaction: () => ({ store: {
      get: async () => undefined,
      add: async () => { writes++; throw Error('QuotaExceededError'); },
    } }),
  };
  const { assetManager } = loadModule('src/services/assets/assetManager.ts', { '../../db/idb': { getDB: async () => db }, './imageCompression': {} });
  try {
    await assert.rejects(assetManager.saveAsset(new Blob(['image']), 'p'), /Не удалось сохранить изображение/);
    assert.equal(writes, 1);
    assert.equal(created, 0);
  } finally { URL.createObjectURL = originalCreate; }
});

test('reloading the same page first saves pending edits', async () => {
  const persisted = [];
  const store = canvas(async (_, diff) => persisted.push(...diff.strokes.put), async () => ({ strokes: persisted, shapes: [], textBlocks: [] }));
  store.getState().addStroke(stroke()); await store.getState().loadPage('p');
  assert.equal(store.getState().strokes[0].id, 's'); assert.equal(store.getState().saveStatus, 'saved');
});

test('edits made while loading a page survive the late response', async () => {
  const gate = deferred(); const store = canvas(async () => {}, () => gate.promise);
  const loading = store.getState().loadPage('other');
  await new Promise(resolve => setImmediate(resolve));
  store.getState().addStroke(stroke('during-load'));
  await store.getState().flushAllSaves();
  gate.resolve({ strokes: [], shapes: [], textBlocks: [] }); await assert.rejects(loading, /новые правки/);
  assert.equal(store.getState().currentPageId, 'p'); assert.equal(store.getState().strokes[0].id, 'during-load');
  await store.getState().flushAllSaves();
});

test('an older page load cannot overwrite a newer transition', async () => {
  const gate = deferred(); const store = canvas(async () => {}, id => id === 'old' ? gate.promise : Promise.resolve({ strokes: [], shapes: [], textBlocks: [] }));
  const old = store.getState().loadPage('old'); await new Promise(resolve => setImmediate(resolve));
  await store.getState().loadPage('new'); gate.resolve({ strokes: [], shapes: [], textBlocks: [] });
  await assert.rejects(old, /новым переходом/); assert.equal(store.getState().currentPageId, 'new');
});

test('page transition finishes and persists the active gesture on its original page', async () => {
  const writes = [], store = canvas(async (id, diff) => writes.push({ id, diff }));
  let active = true;
  const unregister = store.registerPageLeave(() => { if (active) { active = false; store.getState().addStroke(stroke('unfinished')); } });
  try {
    await store.getState().loadPage('new');
    assert.equal(writes[0].id, 'p');
    assert.equal(writes[0].diff.strokes.put[0].pageId, 'p');
    assert.equal(store.getState().currentPageId, 'new');
    assert.deepEqual(store.getState().strokes, []);
  } finally { unregister(); }
});

test('stale callbacks cannot insert objects from the previous page into a new canvas', async () => {
  const writes = [], store = canvas(async (id, diff) => writes.push({ id, diff }));
  await store.getState().loadPage('new');
  store.getState().addStroke(stroke('stale'));
  store.getState().addShape({ id: 'stale-shape', pageId: 'p' });
  store.getState().addTextBlock({ id: 'stale-text', pageId: 'p' });
  assert.deepEqual(store.getState().strokes, []);
  assert.deepEqual(store.getState().shapes, []);
  assert.deepEqual(store.getState().textBlocks, []);
  await store.getState().flushAllSaves();
  assert.equal(writes.length, 0);
});

test('a stroke still held by the pen protects its page from incoming sync before pointerup', async () => {
  const store = canvas(async () => {}), before = store.getState().getEditRevision();
  store.getState().beginInteraction();
  assert.ok(store.getState().getEditRevision() > before);
  assert.deepEqual(store.getState().getUnsavedPageIds(), ['p']);
  await store.getState().flushAllSaves();
  assert.deepEqual(store.getState().getUnsavedPageIds(), ['p']);
  store.getState().endInteraction();
  assert.deepEqual(store.getState().getUnsavedPageIds(), []);
});

test('four-quadrant axes render and erase on both sides of the origin, including reversed drags', () => {
  const { drawShapeToCanvas, isShapeHitByEraser, computeShapeBounds } = loadModule('src/canvas/stroke/shapes.ts');
  const anchor = { x: 0, y: 0 }, end = { x: 200, y: 160 };
  const shape = { id: 'axis', pageId: 'p', type: 'axis', axisMode: 'four-quadrant', anchor, end, style: { color: 'black', width: 2 }, bounds: computeShapeBounds(anchor, end) };
  const lines = []; let path;
  const ctx = { save() {}, restore() {}, setLineDash() {}, beginPath() { path = []; }, moveTo(x, y) { path.push([x, y]); }, lineTo(x, y) { path.push([x, y]); }, stroke() { lines.push(path); }, closePath() {}, fill() {} };
  drawShapeToCanvas(ctx, shape);
  assert.deepEqual(lines, [[[100, 160], [100, 0]], [[0, 80], [200, 80]]]);
  for (const center of [{ x: 25, y: 80 }, { x: 175, y: 80 }, { x: 100, y: 25 }, { x: 100, y: 140 }]) assert.ok(isShapeHitByEraser(shape, center, 2));
  assert.equal(isShapeHitByEraser(shape, { x: 25, y: 25 }, 2), false);
  lines.length = 0;
  drawShapeToCanvas(ctx, { ...shape, anchor: end, end: anchor });
  assert.deepEqual(lines, [[[100, 160], [100, 0]], [[0, 80], [200, 80]]]);
  lines.length = 0;
  drawShapeToCanvas(ctx, { ...shape, axisMode: undefined });
  assert.deepEqual(lines, [[[0, 160], [0, 0]], [[0, 160], [200, 160]]], 'old graph origins must stay aligned');
});

const { eraserMask, cutItem } = loadModule('src/canvas/stroke/eraser.ts');
const sampleShape = type => ({
  type, id:'shape', pageId:'p', style:{color:'red',width:2}, createdAt:17,
  anchor:{x:0,y:0,t:0,pressure:.5}, end:{x:100,y:['line','arrow'].includes(type)?0:100,t:1,pressure:.5},
  bounds:{minX:-2,minY:-2,maxX:102,maxY:['line','arrow'].includes(type)?2:102},
});

test('partial erasing preserves all five shape outlines and filled arrow tips',()=>{
  for (const [type,y] of [['line',0],['arrow',0],['rect',0],['ellipse',0],['axis',100]]) {
    const source=sampleShape(type), pos={x:50,y};
    const cut=cutItem(source,eraserMask(pos,pos,5,2));
    assert.ok(cut?.inside.length && cut.outside.length,type);
    assert.ok(cut.outside.every(s=>s.baseWidth===2 && s.color==='red' && s.createdAt===17));
    assert.equal(cut.outside.filter(s=>s.pathMode==='fill').length,type==='arrow'?1:type==='axis'?2:0);
    for(const s of cut.outside) assert.equal(cutItem(s,eraserMask(pos,pos,4.9,2)),null);
    if(type==='rect'||type==='ellipse') assert.equal(cut.outside.length,1);
    assert.equal(cutItem(source,eraserMask({x:60,y:40},{x:60,y:40},2,2)),null);
  }
  const pos={x:93,y:2};
  const cut=cutItem(sampleShape('arrow'),eraserMask(pos,pos,1,2));
  assert.ok(cut.inside.some(s=>s.pathMode==='fill'));
  assert.ok(cut.outside.some(s=>s.pathMode==='fill'));
});

test('shape conversion, second cut, undo and redo save only touched records',async()=>{
  const writes=[],store=canvas(async (_,diff)=>writes.push(diff));
  const shape=sampleShape('line'), other=stroke('other');
  store.setState({shapes:[shape],strokes:[other]});
  const state=store.getState();
  state.spatialIndex.sync([shape,other]);
  for(const x of [70,30]){
    const item=state.spatialIndex.query({minX:x,minY:0,maxX:x,maxY:0})[0];
    const cut=cutItem(item,eraserMask({x,y:-20},{x,y:20},5,2));
    state.replaceInk([item],cut.outside);
    await state.flushSave();
  }
  state.commitErase(state.strokes,state.shapes);
  assert.equal(store.getState().strokes.length,4);
  assert.deepEqual(writes[0].shapes.deleteIds,['shape']);
  assert.ok(writes.every(d=>!d.strokes.put.some(s=>s.id==='other')));
  state.undo();
  await state.flushSave();
  assert.deepEqual(store.getState().shapes,[shape]);
  assert.deepEqual(store.getState().strokes,[other]);
  assert.equal(writes.at(-1).strokes.deleteIds.length,3);
  assert.equal(writes.at(-1).shapes.put[0],shape);
  state.redo();
  await state.flushSave();
  assert.equal(store.getState().shapes.length,0);
  assert.equal(store.getState().strokes.length,4);
});

test('mixed lasso is non-destructive until move, saves the split, undoes text position only',async()=>{
  const {lassoMask}=loadModule('src/canvas/stroke/eraser.ts');
  const writes=[],store=canvas(async (_,diff)=>writes.push(diff));
  const shape=sampleShape('line');
  const block={id:'text',pageId:'p',x:30,y:0,width:40,contentHTML:'old',zIndex:10};
  store.setState({shapes:[shape],textBlocks:[block]});
  const state=store.getState();
  state.spatialIndex.sync([shape]);
  const cut=cutItem(shape,lassoMask([{x:25,y:-10},{x:75,y:-10},{x:75,y:10},{x:25,y:10}]));
  const select=()=>state.setSelection(cut.inside.map(s=>s.id),[],['text'],[cut]);
  select();state.clearSelection();await state.flushAllSaves();
  assert.equal(writes.length,0);
  assert.equal(store.getState().shapes[0],shape);
  select();
  state.moveSelectedItems(0,40);
  await state.flushAllSaves();
  state.commitMoveItems(state.strokes,state.shapes,state.textBlocks);
  assert.deepEqual(writes[0].shapes.deleteIds,['shape']);
  assert.equal(writes[0].strokes.put.length,3);
  state.updateTextBlock('text',{contentHTML:'new'});
  state.undo();
  assert.deepEqual(store.getState().shapes,[shape]);
  assert.equal(store.getState().strokes.length,0);
  assert.equal(store.getState().textBlocks[0].y,0);
  assert.equal(store.getState().textBlocks[0].contentHTML,'new');
  state.redo();
  assert.equal(store.getState().textBlocks[0].y,40);
  assert.equal(store.getState().strokes.length,3);
  await state.flushAllSaves();
});

test('rotated and reflected shapes stay editable, erasable and undoable',async()=>{
  const store=canvas(async()=>{}), s=store.getState(), shape=sampleShape('line');
  s.addShape(shape);s.setSelection([],['shape'],[]);
  s.editSelection({angle:Math.PI/2,scale:2});
  const rotated=store.getState().shapes[0];
  assert.ok(rotated.bounds.minY<=-100 && rotated.bounds.maxY>=100);
  const pos={x:50,y:80};
  assert.ok(cutItem(rotated,eraserMask(pos,pos,5,2)));
  s.editSelection({mirror:'x'});s.undo();assert.deepEqual(store.getState().shapes,[rotated]);
  s.setSelection([],['shape'],[]);s.editSelection('copy');s.editSelection('paste');
  assert.equal(store.getState().shapes.length,2);
  s.undo();s.undo();assert.deepEqual(store.getState().shapes,[shape]);
  await s.flushSave();
});
test('editing virtual lasso fragments changes only the selected interval',async()=>{
  const {lassoMask}=loadModule('src/canvas/stroke/eraser.ts');
  const store=canvas(async()=>{}),s=store.getState(),shape=sampleShape('line');
  s.addShape(shape);
  const cut=cutItem(shape,lassoMask([{x:20,y:-10},{x:80,y:-10},{x:80,y:10},{x:20,y:10}]));
  s.setSelection(cut.inside.map(a=>a.id),[],[],[cut]);
  s.editSelection({color:'blue',width:7});
  assert.equal(store.getState().strokes.filter(a=>a.color==='blue' && a.baseWidth===7).length,1);
  assert.equal(store.getState().strokes.filter(a=>a.color==='red').length,2);
  s.undo();assert.deepEqual(store.getState().shapes,[shape]);await s.flushSave();
});

test('construction paths share cuts, fill, grid and endpoint snapping',()=>{
  const {constructionPath,initialDrawing,snapPoint}=loadModule('src/canvas/stroke/construction.ts');
  for(const type of ['triangle','right-triangle','polygon','arc','curve','polyline','rect']){
    const shape=sampleShape(type);
    const path=constructionPath(shape);
    const at=path[0];
    const cut=cutItem(shape,eraserMask(at,at,2,2));
    assert.ok(cut?.outside.length,type);
  }
  const rect=sampleShape('rect');rect.style.filled=true;
  const center={x:50,y:50};
  assert.ok(cutItem(rect,eraserMask(center,center,5,2)).outside.some(p=>p.pathMode==='fill'));
  const opts={...initialDrawing,snapGrid:true,snapEnds:true};
  const index={query:()=>[sampleShape('line')]};
  assert.equal(snapPoint({x:4,y:2},opts,'grid-large',1,index).x,0);
  assert.equal(snapPoint({x:29,y:7},opts,'grid-large',1,index).x,40);
});

test('inserting space keeps crossing items and groups intact and undoes ink and text together',async()=>{
  const writes=[],store=canvas(async (_,diff)=>writes.push(diff));
  const top={...stroke('above'),groupId:'g'};
  const lower={...sampleShape('line'),anchor:{x:0,y:120},end:{x:90,y:120},bounds:{minX:0,maxX:90,minY:118,maxY:122}};
  const linked={...lower,id:'linked',groupId:'g'};
  const cross=sampleShape('rect');cross.id='cross';
  const text={id:'text',x:0,y:110,pageId:'p',width:200,contentHTML:'<img>'};
  store.setState({activeTool:'space',strokes:[top],shapes:[cross,lower,linked],textBlocks:[text]});
  const s=store.getState();
  s.insertSpace(60,40);
  await s.flushSave();
  assert.deepEqual(store.getState().shapes.map(i=>i.anchor.y),[0,160,120]);
  assert.equal(store.getState().textBlocks[0].y,150);
  assert.equal(writes[0].shapes.put.length,1);
  s.undo();assert.equal(store.getState().textBlocks[0].y,110);
  assert.equal(store.getState().shapes[1].anchor.y,120);
  s.redo();assert.equal(store.getState().shapes[1].anchor.y,160);
  await s.flushAllSaves();
});

test('ruler projection, protractor angle, compass circle and arc use world units',()=>{
  const {constructGuide,projectRuler}=loadModule('src/canvas/stroke/guides.ts');
  const g={kind:'ruler',x:10,y:15,radius:100,rotation:90,degrees:60};
  assert.ok(Math.abs(projectRuler({x:14,y:35},g,1).x-10)<1e-8);
  assert.equal(projectRuler({x:100,y:35},g,1).x,100);
  const pro=constructGuide({...g,kind:'protractor'},'p','blue',2);
  assert.equal(pro.vertices.length,3);
  assert.ok(Math.abs(pro.vertices[2][1]-pro.vertices[1][1]-50)<1e-6);
  const circle=constructGuide({...g,kind:'compass',degrees:360},'p','blue',2);
  assert.equal(circle.end.x-circle.anchor.x,200);
  const arc=constructGuide({...g,kind:'compass'},'p','blue',2);
  assert.equal(arc.type,'polyline');assert.ok(arc.vertices.length>5);
});

test('hold recognition rejects digits and open scribbles, fits shapes and arrows',()=>{
  const {recognize}=loadModule('src/canvas/stroke/recognize.ts');
  const fit=path=>recognize(path.map(([x,y])=>({x,y,pressure:.5,t:0})),1,'p','red',2)?.type;
  assert.equal(fit([[0,0],[80,0],[80,80],[0,80],[0,0]]),'rect');
  assert.equal(fit([[0,0],[30,40],[60,80],[100,0],[0,0]]),'polygon');
  assert.equal(fit([[0,0],[100,0],[70,-20],[100,0],[70,20]]),'arrow');
  assert.equal(fit(Array.from({length:41},(_,i)=>[50*Math.sin(i*Math.PI/20),50*Math.cos(i*Math.PI/20)])),'ellipse');
  assert.equal(fit([[0,0],[8,0],[8,9],[0,9],[0,0]]),undefined);
  assert.equal(fit([[0,0],[80,50],[30,40],[40,10],[100,100]]),undefined);
});

test('editing a rotated line endpoint keeps the opposite endpoint fixed',()=>{
  const {transformInk,shapePoint}=loadModule('src/canvas/stroke/transform.ts');
  const [line]=transformInk([sampleShape('line')],{angle:Math.PI/2});
  const [changed]=transformInk([line],{endpoint:{key:'end',point:{x:50,y:150,t:0,pressure:.5}}});
  assert.deepEqual(changed.anchor,shapePoint(line,line.anchor));
  assert.equal(changed.end.y,150);
  const [curve]=transformInk([sampleShape('curve')],{endpoint:{key:'bend',point:{x:0,y:100}}});
  assert.equal(curve.style.bend,1);
});
