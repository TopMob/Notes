// Fresh, local-only browser. Tests the real editor, transactional trash and search.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createServer } from 'vite';

const { chromium } = createRequire(import.meta.url)(process.env.NOTES_PLAYWRIGHT_MODULE || 'playwright');
const server = await createServer({
  configFile: false, envFile: false, envPrefix: 'NOTES_NAV_FIXTURE_',
  server: { host: '127.0.0.1', port: 0, hmr: false, watch: null },
  cacheDir: 'node_modules/.vite-navigation-test',
});
let browser;
try {
  await server.listen();
  browser = await chromium.launch({ channel: process.env.NOTES_BROWSER_CHANNEL || undefined });
  const context = await browser.newContext({ viewport: {width:1366, height:768} });
  const origin = new URL(server.resolvedUrls.local[0]).origin;
  await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(15000);
  await page.goto(origin);
  await page.locator('.canvas-content').waitFor();
  await page.evaluate(async () => {
    window.db = await (await import('/src/db/idb.ts')).getDB();
    window.storage = await import('/src/db/storage.ts');
    window.notes = (await import('/src/store/useNotebookStore.ts')).useNotebookStore;
    const { activePage, activeSection } = notes.getState();
    const tx = db.transaction(['sections', 'pages', 'textBlocks', 'assets'], 'readwrite');
    const add = (name, value) => tx.objectStore(name).add(value);
    const block = (id, pageId, contentHTML, y = 0) => ({id, pageId, x:0, y, width:320, zIndex:9, contentHTML});
    const rows = [];
    rows.push(add('sections', {...activeSection, id:'batch', title:'Физика'}));
    for (let i = 0; i < 100; i++) {
      const pageId = 'lecture-' + i;
      rows.push(add('pages', {...activePage, id:pageId, order:i, title:i === 0 ? 'Архимед-42' : 'Занятие ' + i,
        sectionId:'batch', slug:pageId }));
      for (let j = 0; j < 30; j++) {
        const n = i * 30 + j;
        rows.push(add('textBlocks', block('body-' + n, pageId, '<p>Тема <strong>' + n + '</strong> — теория</p>', j * 120)));
      }
    }
    rows.push(add('sections', {...activeSection, id:'trash', title:'Проект'}));
    for (const id of ['keep','drop']) {
      rows.push(add('pages', {...activePage, id, title:id, slug:id, sectionId:'trash'}));
    }
    const png = await new Promise(resolve => {
      // Synchronous data URL generation keeps this IndexedDB transaction active.
      const bytes = atob(document.createElement('canvas').toDataURL().split(',')[1]);
      resolve(new Blob([Uint8Array.from(bytes, c => c.charCodeAt(0))], {type:'image/png'}));
    });
    for (const id of ['shared','only-drop','legacy','undo']) {
      rows.push(add('assets', {id, pageId:'drop', blob:png, mimeType:'image/png', createdAt:1}));
    }
    rows.push(add('textBlocks', block('keep-body','keep','Секрет <img data-asset-id="shared">')));
    rows.push(add('textBlocks', block('drop-body','drop','<img data-asset-id="shared"><img data-asset-id="only-drop"><img data-asset-id="undo">')));
    await Promise.all(rows);
    await tx.done;
    await storage.moveToTrashSection('trash');
    window.snapshot = await storage.loadTrash();
    await notes.getState().refreshFromStorage(new Set());
  });

  const sizes = await page.evaluate(async () => {
    const { readBackupFile } = await import('/src/db/backupFile.ts');
    const plain = await storage.exportBackupFile(false);
    const packed = await storage.exportBackupFile(true);
    const a = JSON.parse(await plain.text()), b = JSON.parse(await readBackupFile(packed));
    if (JSON.stringify(a.data) !== JSON.stringify(b.data)) throw Error('Backup contents changed');
    return [plain.size,packed.size];
  });
  assert.ok(sizes[1] < sizes[0]);
  console.log('3000 text blocks, JSON and JSON.GZ bytes:',sizes);
  await page.keyboard.press('Control+k');
  const input = page.locator('.search-modal-input');
  await input.fill('Архимед-42');
  const hits = page.locator('.search-result-item');
  await hits.first().waitFor();
  assert.equal(await hits.count(), 1);
  await input.fill('Секрет');
  await page.getByText('Ничего не найдено', { exact:false }).waitFor();
  assert.equal(await page.evaluate(() => notes.getState().navigateToPage('keep')), false);
  const started = Date.now();
  await input.fill('Тема');
  await page.getByText('1–40 из 3000').waitFor();
  await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done()))));
  console.log('3000 matches to rendered first page with warmed search index (ms):',Date.now()-started);
  assert.equal(await hits.count(), 40);
  await page.getByRole('button', { name:'Далее', exact:true }).click();
  await page.getByText('41–80 из 3000').waitFor();
  await input.fill('Тема 2127 — теория');
  await page.getByText('1–1 из 1').waitFor();
  await input.press('Enter');
  await page.locator('[data-text-block-id="body-2127"]').waitFor();
  assert.equal(await page.evaluate(() => notes.getState().activePage.id), 'lecture-70');
  await page.evaluate(async () => {
    const { recordAssetHistory } = await import('/src/db/assetHistory.ts');
    recordAssetHistory([{ contentHTML: '<img data-asset-id="undo">' }]);
  });

  await page.getByTitle('Корзина (удалённые разделы и страницы)').click();
  const trash = page.locator('.trash-modal');
  const empty = trash.getByText('Очистить корзину');
  const drop = trash.locator('.trash-item').filter({ hasText:'drop' });
  const keep = trash.locator('.trash-item').filter({ hasText:'keep' });
  const dialog = async (target, accept) => {
    const handled = new Promise(resolve => page.once('dialog', async d => {
      const message = d.message();
      await (accept ? d.accept() : d.dismiss());
      resolve(message);
    }));
    await target.click();
    return handled;
  };
  assert.match(await dialog(drop.getByTitle('Удалить навсегда'), false), /drop/);
  assert.match(await dialog(empty, false), /страницы \(2\)/);
  await keep.getByTitle('Восстановить страницу').click();
  await trash.getByText('Все (1)').waitFor();
  const staleRejected = await page.evaluate(async () => {
    try { await storage.purgeTrash(snapshot); return false; } catch { return true; }
  });
  assert.ok(staleRejected);
  assert.match(await dialog(empty, true), /страницы \(1\)/);
  await trash.getByText('Корзина пуста').waitFor();
  const result = await page.evaluate(async () => {
    const section = await db.get('sections','trash');
    const queued = await db.getAll('syncOutbox');
    return {
      section:!!section && !section.deletedAt,
      pages:(await storage.loadPages('trash')).map(p => p.id),
      blocks:(await db.getAllFromIndex('textBlocks', 'by-page', 'keep')).map(b => b.id),
      assets:await db.getAllKeys('assets'),
      actions:Object.fromEntries(queued.filter(q => ['trash','keep','drop'].includes(q.entityId)).map(q => [q.entityId,q.action])),
    };
  });
  assert.deepEqual(result, {section:true, pages:['keep'], blocks:['keep-body'], assets:['legacy','shared','undo'],
    actions:{trash:'put',keep:'put',drop:'delete'}});
  await trash.getByTitle('Закрыть').click();
  await page.keyboard.press('Control+k');
  await input.fill('Секрет');
  await hits.first().waitFor();
  await input.press('Enter');
  await page.locator('[data-text-block-id="keep-body"]').waitFor();
  await page.reload();
  await page.locator('[data-text-block-id="keep-body"]').waitFor();
  assert.equal(await page.locator('.section-item.active .item-title').innerText(),'Проект');
  assert.deepEqual(errors, []);
  console.log('Search in 3000 blocks, title, paging, keyboard navigation, restore, stale deletion, confirmation, shared assets and reload passed.');
} finally {
  await browser?.close();
  await server.close();
}
