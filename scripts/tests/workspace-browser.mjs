// Simulate Clerk state changes, using the real React tree and IndexedDB.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
const { chromium } = createRequire(import.meta.url)(process.env.NOTES_PLAYWRIGHT_MODULE || 'playwright');
const server = await createServer({
  configFile:false, envFile:false, envPrefix:'NOTES_IDENTITY_FIXTURE_',
  define:{ 'import.meta.env.VITE_CLERK_PUBLISHABLE_KEY':JSON.stringify('fixture') },
  resolve:{ alias:{ '@clerk/clerk-react':fileURLToPath(new URL('./helpers/clerk-fixture.js',import.meta.url)) } },
  server:{ host:'127.0.0.1', port:0, hmr:false, watch:null },
  cacheDir:'node_modules/.vite-workspace-test',
});
let browser;
const errors = [];
try {
  await server.listen();
  browser = await chromium.launch({ channel:process.env.NOTES_BROWSER_CHANNEL || undefined });
  const url = server.resolvedUrls.local[0];
  const open = async legacy => {
    const context = await browser.newContext({ viewport:{ width:1366, height:768 } });
    await context.route('**/*', route => new URL(route.request().url()).origin === new URL(url).origin ? route.continue() : route.abort());
    await context.addInitScript(old => {
      for (const suffix of ['',':guest',':account:alice',':account:bob']) {
        localStorage.setItem('onenote_sync_provider'+suffix,'local');
      }
      if (old && !localStorage.getItem('onenote_sync_owner')) {
        localStorage.setItem('onenote_sync_owner','alice');
        sessionStorage.setItem('fixture-profile','alice');
      }
    }, legacy);
    const page = await context.newPage();
    page.on('pageerror', err => { errors.push(err.message); console.error(err.message); });
    page.setDefaultTimeout(12000);
    await page.goto(url);
    const ready = async () => {
      await page.locator('.canvas-content').waitFor();
      await page.evaluate(async () => {
        window.db = await (await import('/src/db/idb.ts')).getDB();
        window.canvas = (await import('/src/store/useCanvasStore.ts')).useCanvasStore;
        window.canvas.getState().setActiveTool('cursor');
      });
    };
    await ready();
    const profile = async id => {
      const loaded = page.waitForEvent('load');
      await page.evaluate(next => {
        if (next) sessionStorage.setItem('fixture-profile',next);
        else sessionStorage.removeItem('fixture-profile');
        dispatchEvent(new Event('profile-changed'));
      }, id);
      await loaded;
      await ready();
    };
    const write = async (value, wait=true) => {
      await page.mouse.dblclick(460,245);
      await page.locator('.text-block-content').first().waitFor();
      await page.keyboard.insertText(value);
      if (wait) {
        await page.evaluate(() => window.canvas.getState().flushAllSaves());
        assert.ok((await rows()).includes(value));
      }
    };
    const rows = () => page.evaluate(async () => (await window.db.getAll('textBlocks')).map(row => row.contentHTML).sort());
    return { page, context, profile, ready, write, rows };
  };
  const { page, context, profile, ready, write, rows } = await open(false);
  await write('Гость');
  const original = await page.evaluate(async () => {
    const [block] = await window.db.getAll('textBlocks');
    const blob = await new Promise(resolve => document.createElement('canvas').toBlob(resolve));
    await window.db.put('assets',{ id:'asset_guest',pageId:block.pageId,blob,mimeType:blob.type,createdAt:Date.now() });
    await window.db.put('textBlocks',{ ...block, id:'image', y:block.y+100, contentHTML:'<img data-asset-id="asset_guest" src="blob:old">' });
    return {page:block.pageId,size:blob.size};
  });
  await profile('alice');
  const copy = page.getByText('Скопировать гостевые записи',{exact:true});
  await copy.waitFor();
  assert.deepEqual(await rows(),[]);
  page.once('dialog',dialog => dialog.dismiss());
  await copy.click();
  await page.waitForFunction(() => !document.querySelector('.settings-section button:disabled'));
  assert.deepEqual(await rows(),[]);
  page.once('dialog',dialog => dialog.accept());
  await copy.click();
  await page.getByText(/Скопировано страниц/).waitFor();
  const copied = await page.evaluate(async () => {
    const [file] = await window.db.getAll('assets');
    const blocks = await window.db.getAll('textBlocks');
    return {id:file.id,size:file.blob.size,page:file.pageId,linked:blocks.every(b => b.pageId === file.pageId)};
  });
  assert.equal(copied.linked,true);
  assert.notEqual(copied.page,original.page);
  assert.notEqual(copied.id,'asset_guest');
  assert.equal(copied.size,original.size);
  assert.deepEqual(await rows(),['<img data-asset-id="'+copied.id+'">','Гость']);
  await page.locator('.offline-permission input').check();
  await page.keyboard.press('Escape');
  await page.reload();
  await ready();
  await write('Личное');
  await page.evaluate(() => window.canvas.getState().setActiveTool('pen'));
  await page.mouse.move(670,460);
  await page.mouse.down();
  await page.mouse.move(720,520,{ steps:5 });
  await profile('bob');
  await page.mouse.up();
  assert.equal(await page.evaluate(() => window.db.count('strokes')),0);
  await profile('alice');
  assert.equal(await page.evaluate(() => window.db.count('strokes')),1);
  await page.evaluate(async () => (await import('/src/store/useUiStore.ts')).useUiStore.getState().setSettingsOpen(true));
  await page.locator('.offline-permission input').check();
  await page.evaluate(() => sessionStorage.setItem('fixture-profile','offline'));
  await page.reload();
  await ready();
  assert.ok((await rows()).includes('Личное'));
  await page.getByTitle('Настройки хранилища и синхронизации').click();
  await page.getByText('Личные записи без сети').waitFor();
  assert.equal(await page.locator('.cloud-provider-card').count(),0);
  await profile(null);
  assert.equal(await page.evaluate(() => localStorage.getItem('notes_offline_access')),null);
  assert.deepEqual(await rows(),['<img data-asset-id="asset_guest" src="blob:old">','Гость']);
  await profile('bob');
  assert.deepEqual(await rows(),[]);
  await profile('alice');
  assert.ok((await rows()).includes('Личное'));
  await page.evaluate(() => sessionStorage.setItem('fixture-profile','offline'));
  await page.reload();
  await page.getByText('Открыть гостевой блокнот').click();
  await ready();
  assert.ok(!(await rows()).includes('Личное'));
  await context.close();
  const old = await open(true);
  assert.equal(await old.page.evaluate(() => window.db.name),'onenote_clone_db');
  await old.write('До обновления',false);
  await old.profile(null);
  assert.deepEqual(await old.rows(),[]);
  await old.profile('alice');
  assert.deepEqual(await old.rows(),['До обновления']);
  assert.deepEqual(errors,[]);
  console.log('Workspace browser OK — guest, copy + image, two accounts, offline opt-in, logout, legacy DB, pending edit and stroke');
} finally {
  await browser?.close();
  await server.close();
}
