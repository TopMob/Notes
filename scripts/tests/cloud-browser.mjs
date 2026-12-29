// Isolated browser profiles and SQLite. Only the authentication/HTTP boundary
// is stubbed. All reads and writes go through the real IndexedDB and Turso code.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createClient } from '@libsql/client';
import { createServer } from 'vite';
import { commit, pull, pullEntities, pullChanges, pack, decode, ensureAssets, putAsset, assetManifest } from '../../server/turso-sync.mjs';
import { getSyncClock } from '../../server/sync-clock.mjs';
import { versionHash } from '../../src/services/sync/protocol.mjs';

const { chromium } = createRequire(import.meta.url)(process.env.NOTES_PLAYWRIGHT_MODULE || 'playwright');
const db = createClient({ url: 'file::memory:' });
const server = await createServer({ server: { host: '127.0.0.1', port: 0 }, plugins: [{
  name: 'cloud-fixture',
  configureServer(vite) {
    vite.middlewares.use('/__cloud', (_req, res) => {
      res.setHeader('Content-Type', 'text/html');
      res.end('<!doctype html><meta charset="utf-8"><title>Cloud fixture</title>');
    });
  },
}] });
const requests = [];
const fail = [];
let browser;
async function openDevice(user) {
  const context = await browser.newContext();
  const origin = new URL(server.resolvedUrls.local[0]).origin;
  await context.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname !== '/api/sync') return route.continue();
    assert.equal(req.headers().authorization, 'Bearer fixture-' + user);
    try {
      if (req.method() === 'POST') {
        const body = req.postDataJSON();
        requests.push(body.action);
        if (body.action === 'clock') return route.fulfill({ json: { token: await getSyncClock(db, user) } });
        if (body.action === 'commit') return route.fulfill({ json: await commit(db, user, decode(body.payload)) });
        assert.equal(body.action, 'pull');
        const data = body.entities ? await pullEntities(db, user, body.entities) :
          body.knownPages ? await pullChanges(db, user, body.knownPages) : await pull(db, user);
        return route.fulfill({ json: { payload: pack(data) } });
      }
      requests.push(req.method());
      const { id, part, total, hash } = Object.fromEntries(url.searchParams);
      if (req.method() === 'PUT') {
        await putAsset(db, user, { id, part: +part, total: +total, hash, mime: 'image/png' }, req.postDataBuffer());
        return route.fulfill({ json: { saved: true } });
      }
      const meta = await assetManifest(db, user, id);
      if (!meta) return route.fulfill({ status: 404 });
      const headers = { 'X-Asset-Hash': meta.hash, 'X-Asset-Parts': String(meta.total), 'X-Asset-Size': String(meta.size), 'Content-Type': meta.mime };
      if (req.method() === 'HEAD') return route.fulfill({ headers });
      const data = await db.execute({ sql: 'SELECT data FROM notes_asset_chunks WHERE user_id=? AND id=? AND part=?', args: [user, id, +part] });
      return route.fulfill({ headers, body: Buffer.from(data.rows[0].data) });
    } catch (error) {
      fail.push(error.message);
      return route.fulfill({ status: error.status || 500, json: { error: error.message } });
    }
  });
  const page = await context.newPage();
  page.on('pageerror', e => fail.push(e.message));
  page.setDefaultTimeout(15000);
  const start = async () => {
    await page.goto(origin + '/__cloud');
    await page.evaluate(async user => {
      const { syncEngine, useSyncStore } = await import('/src/services/sync/syncEngine.ts');
      const { useNotebookStore } = await import('/src/store/useNotebookStore.ts');
      const storage = await import('/src/db/storage.ts');
      const { getDB } = await import('/src/db/idb.ts');
      const db = await getDB();
      await Promise.all([storage.initStorage(), storage.initStorage()]);
      await useNotebookStore.getState().init();
      syncEngine.setAuthTokenProvider(async () => 'fixture-' + user);
      Object.assign(window, {
        db, storage, engine: syncEngine, auth: () => useSyncStore.getState().setUser(user),
        syncStatus: () => useSyncStore.getState().status,
        pending: () => useSyncStore.getState().pendingCount,
        active: () => useNotebookStore.getState().activePage.id,
        notebookTitle: () => useNotebookStore.getState().activeNotebook?.title,
        pageTitle: () => useNotebookStore.getState().activePage?.title,
      });
    }, user);
  };
  await start();
  return { page, context, start };
}
try {
  await db.executeMultiple(`
    CREATE TABLE notebooks(id TEXT PRIMARY KEY,user_id TEXT,title TEXT,created_at INTEGER,updated_at INTEGER,"order" INTEGER,deleted_at INTEGER);
    CREATE TABLE sections(id TEXT PRIMARY KEY,user_id TEXT,notebook_id TEXT,title TEXT,color TEXT,"order" INTEGER,updated_at INTEGER,deleted_at INTEGER);
    CREATE TABLE pages(id TEXT PRIMARY KEY,user_id TEXT,section_id TEXT,title TEXT,created_at INTEGER,updated_at INTEGER,"order" INTEGER,camera TEXT,background TEXT,deleted_at INTEGER);
    CREATE TABLE page_elements(id TEXT PRIMARY KEY,user_id TEXT,page_id TEXT,type TEXT,data TEXT,updated_at INTEGER,deleted_at INTEGER);
  `);
  await ensureAssets(db);
  await server.listen();
  browser = await chromium.launch({ headless: true, channel: process.env.NOTES_BROWSER_CHANNEL || undefined });
  const first = await openDevice('student');
  const original = await first.page.evaluate(async () => {
    const id = active();
    const block = { id: 'physics', pageId: id, x: 10, y: 30, width: 400, zIndex: 1, contentHTML: 'Архимед' };
    await storage.savePageDiff(id, { textBlocks: { put: [block] } });
    auth();
    return { id, ok: await engine.flushPendingChanges(), state: syncStatus(), count: await db.count('pages') };
  });
  assert.deepEqual([original.count, original.ok, original.state], [1, false, 'error']);
  assert.equal(requests.length, 0, 'Unclaimed work must not leave the browser');
  assert.equal(await first.page.evaluate(async () => {
    const { useSyncStore } = await import('/src/services/sync/syncEngine.ts');
    useSyncStore.getState().setProviderType('supabase');
    const sent = await engine.flushPendingChanges();
    const message = useSyncStore.getState().errorMessage;
    useSyncStore.getState().setProviderType('turso');
    return !sent && message.includes('сделанные до входа');
  }), true, 'Changing provider must not bypass a pending draft decision');
  await first.page.evaluate(async () => {
    const { claimUnownedOutbox } = await import('/src/services/sync/outbox.ts');
    await claimUnownedOutbox({ provider: 'turso', userId: 'student' });
    await engine.syncAll();
  });
  assert.equal((await pull(db, 'student')).elements[0].data.contentHTML, 'Архимед');
  assert.deepEqual(await first.page.evaluate(async () => {
    const id = active();
    const image = new Blob(['fixture-image'], { type: 'image/png' });
    await db.put('assets', { id: 'photo', pageId: id, createdAt: 1, blob: image, mimeType: image.type });
    const block = await db.get('textBlocks', 'physics');
    block.contentHTML += '<img data-asset-id="photo">';
    await storage.savePageDiff(id, { textBlocks: { put: [block] } });
    const before = [syncStatus(), pending()];
    await engine.syncAll();
    return [...before, syncStatus(), pending()];
  }), ['pending', 1, 'synced', 0]);
  assert.ok(requests.includes('PUT'));
  await first.start();
  requests.length = 0;
  const expensiveReads = await first.page.evaluate(async () => {
    const scans = [];
    for (const prototype of [IDBObjectStore.prototype, IDBIndex.prototype]) {
      const original = prototype.getAll;
      prototype.getAll = function (...args) {
        const name = this.objectStore?.name || this.name;
        if (['strokes', 'shapes', 'textBlocks', 'assets'].includes(name)) scans.push(name);
        return original.apply(this, args);
      };
    }
    auth();
    await engine.syncAll();
    return scans;
  });
  assert.deepEqual(expensiveReads, []);
  assert.deepEqual(requests, ['pull']);
  console.log('Confirmed draft + parents, pending status and restart with zero canvas scans or attachment requests.');

  const second = await openDevice('student');
  assert.notEqual(await second.page.evaluate(() => active()), original.id);
  const rolledBack = await second.page.evaluate(async () => {
    const { replaceEmptyStarter, useNotebookStore } = await import('/src/store/useNotebookStore.ts');
    const { useCanvasStore } = await import('/src/store/useCanvasStore.ts');
    const starter = active();
    try {
      await replaceEmptyStarter(async () => { throw Error('Simulated transaction abort'); });
    } catch (error) {
      return [error.message, useNotebookStore.getState().replacingStarter,
        active() === starter && useCanvasStore.getState().currentPageId === starter];
    }
  });
  assert.deepEqual(rolledBack, ['Simulated transaction abort', false, true]);
  const received = await second.page.evaluate(async () => {
    const { useNotebookStore } = await import('/src/store/useNotebookStore.ts');
    const { useCanvasStore } = await import('/src/store/useCanvasStore.ts');
    const { refreshFromStorage } = useNotebookStore.getState();
    const starter = active();
    let duringRefresh;
    useNotebookStore.setState({ refreshFromStorage: async (...args) => {
      // Reproduce a late click after the empty page is gone from disk but
      // before React knows which notebook to display. No orphan may persist.
      const canvas = useCanvasStore.getState();
      duringRefresh = [!!await db.get('pages', starter), useNotebookStore.getState().replacingStarter, canvas.currentPageId];
      canvas.addTextBlock({ id: 'late', pageId: starter, x: 1, y: 1, width: 200, zIndex: 1, contentHTML: 'Late entry' });
      await canvas.flushAllSaves();
      await refreshFromStorage(...args);
    } });
    auth();
    try { await engine.syncAll(); }
    finally { useNotebookStore.setState({ refreshFromStorage }); }
    return [active(), syncStatus(), await db.count('pages'), await db.count('notebooks'),
      (await db.get('textBlocks', 'physics')).contentHTML, await (await db.get('assets', 'photo')).blob.text(),
      duringRefresh, !!await db.get('textBlocks', 'late'), useNotebookStore.getState().replacingStarter,
      useCanvasStore.getState().currentPageId];
  });
  assert.deepEqual(received, [original.id, 'synced', 1, 1, 'Архимед<img data-asset-id="photo">', 'fixture-image',
    [false, true, null], false, false, original.id]);
  const other = await openDevice('another');
  await other.page.evaluate(async () => { auth(); await engine.syncAll(); });
  const account = await pull(db, 'another');
  assert.equal(account.pages.length, 1);
  assert.notEqual(account.pages[0].id, original.id);
  assert.equal(account.elements.length, 0);
  await other.context.setOffline(true);
  await other.page.waitForFunction(() => navigator.onLine === false);
  const offline = await other.page.evaluate(async () => {
    await storage.updatePageMetadata(active(), { title: 'Вне сети' });
    await engine.flushPendingChanges();
    return [window.syncStatus(), pending()];
  });
  assert.deepEqual(offline, ['offline', 1]);
  await other.context.setOffline(false);
  await other.page.waitForFunction(() => syncStatus() === 'synced' && pending() === 0);
  assert.equal((await pull(db, 'another')).pages[0].title, 'Вне сети');
  await other.context.close();
  console.log('A second device adopted the populated notebook. A separate account created independent IDs.');

  await first.page.evaluate(async () => {
    await storage.renameNotebook((await db.getAll('notebooks'))[0].id, 'Первый семестр');
    await engine.syncAll();
  });
  await second.page.evaluate(() => window.dispatchEvent(new Event('online')));
  await second.page.waitForFunction(() => notebookTitle() === 'Первый семестр' && syncStatus() === 'synced');
  assert.equal(await second.page.evaluate(async () => (await db.getAll('notebooks'))[0].title), 'Первый семестр');
  const page = (await pull(db, 'student')).pages[0];
  const blocks = await first.page.evaluate(() => db.getAll('textBlocks'));
  const elements = { textBlocks: blocks, shapes: [], strokes: [] };
  const expected = await versionHash('pages', page, elements);
  await commit(db, 'student', { entity: 'pages', id: page.id, expected, action: 'put', record: { ...page, title: 'Другая версия' }, elements });
  await first.page.evaluate(async () => {
    const page = await db.get('pages', active());
    await storage.updatePageMetadata(page.id, { title: 'Моя версия' });
    await storage.createPage({ ...page, id: 'other-note', title: 'Независимая запись' });
    await engine.flushPendingChanges();
  });
  assert.deepEqual(await first.page.evaluate(() => [syncStatus(), pending()]), ['error', 1]);
  assert.deepEqual((await pull(db, 'student')).pages.map(row => row.title).sort(), ['Другая версия', 'Независимая запись']);
  await second.page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await second.page.waitForFunction(() => pageTitle() === 'Другая версия' && syncStatus() === 'synced');
  assert.equal(await second.page.evaluate(async () => (await db.get('pages', active())).title), 'Другая версия');
  assert.deepEqual(fail, []);
  console.log('Online and visible events received remote edits. Independent notes uploaded despite one conflict.');

  await first.context.close();
  await second.context.close();
  const semester = await openDevice('semester');
  requests.length = 0;
  await semester.page.evaluate(async () => {
    const tx = db.transaction(['pages','assets','textBlocks'], 'readwrite');
    const starter = await tx.objectStore('pages').get(active());
    for (let i=0; i<100; i++) {
      const pageId = i ? 'lesson-' + i : active();
      const id = 'figure-' + i;
      const blob = new Blob(['image-' + i], { type:'image/png' });
      if (i) await tx.objectStore('pages').add({ ...starter, id:pageId, order:i, title:pageId, slug:pageId });
      await tx.objectStore('assets').add({ id, pageId, createdAt:1, blob, mimeType:blob.type });
      await tx.objectStore('textBlocks').add({ id:'block-' + i, pageId, x:0, y:0, width:200, zIndex:1,
        contentHTML:'<img data-asset-id="' + id + '">' });
    }
    await tx.done;
    auth();
    await engine.syncAll();
  });
  assert.equal((await pull(db,'semester')).pages.length,100);
  assert.equal(requests.filter(method => method === 'PUT').length,100);
  await semester.start();
  requests.length = 0;
  assert.equal(await semester.page.evaluate(async () => { auth(); await engine.syncAll(); return syncStatus(); }), 'synced');
  assert.deepEqual(requests,['pull']);
  assert.deepEqual(fail,[]);
  console.log('100 pages with 100 distinct images after restart — one metadata pull, zero attachment requests.');
} finally {
  await browser?.close();
  await server.close();
  db.close();
}
