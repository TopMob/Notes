// Real editable DOM and IndexedDB, fresh browser profile, no account or external requests.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { createServer } from 'vite';

const { chromium } = createRequire(import.meta.url)(process.env.NOTES_PLAYWRIGHT_MODULE || 'playwright');
const server = await createServer({
  configFile:false, envFile:false, envPrefix:'NOTES_EDITOR_FIXTURE_',
  server:{ host:'127.0.0.1', port:0, hmr:false, watch:null },
  cacheDir:'node_modules/.vite-editor-test',
});
let browser;
try {
  await server.listen();
  browser = await chromium.launch({ channel:process.env.NOTES_BROWSER_CHANNEL || undefined });
  const context = await browser.newContext({ viewport:{ width:1366, height:768 } });
  await context.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
  const page = await context.newPage();
  const errors = [];
  page.on('console', message => { if (message.type() === 'error') console.error(message.text()); });
  page.on('pageerror', error => { console.error(error.message); errors.push(error.message); });
  page.setDefaultTimeout(15000);
  const ready = async () => {
    await page.locator('.canvas-content').waitFor().catch(async error => {
      console.error(await page.locator('body').innerText());
      throw error;
    });
    await page.evaluate(async () => {
      window.store = (await import('/src/store/useCanvasStore.ts')).useCanvasStore;
      window.ui = (await import('/src/store/useUiStore.ts')).useUiStore;
      window.db = await (await import('/src/db/idb.ts')).getDB();
      window.store.getState().setActiveTool('cursor');
    });
  };
  await page.goto(server.resolvedUrls.local[0]);
  await ready();
  const text = page.locator('.text-block-content');
  const expectSaved = async value => {
    await page.waitForFunction(() => window.store.getState().saveStatus === 'saved');
    assert.equal(await page.evaluate(async () => (await window.db.getAll('textBlocks'))[0]?.contentHTML),value);
  };
  await page.mouse.dblclick(460,245);
  await text.waitFor();
  await page.keyboard.insertText('Физика');
  await expectSaved('Физика');
  assert.ok(await text.evaluate(el => document.activeElement === el));
  await page.getByTitle('Отменить (Ctrl+Z)').click();
  assert.equal(await text.count(),0);
  await page.getByTitle('Повторить (Ctrl+Y)').click();
  assert.equal(await text.innerText(),'Физика');
  await page.evaluate(() => window.store.getState().flushAllSaves());
  await text.click();
  await page.keyboard.press('End');
  await page.keyboard.type(' final');
  await expectSaved('Физика final');
  assert.ok(await text.evaluate(el => document.activeElement === el));
  await page.reload();
  await ready();
  assert.equal(await text.innerText(),'Физика final');
  await text.click();
  await page.keyboard.press('End');
  await page.keyboard.insertText(' $x^2$');
  await page.keyboard.press('Control+k');
  await page.locator('.search-modal-input').waitFor();
  await page.keyboard.press('Escape');
  await page.locator('.katex').first().waitFor();
  const saved = await page.evaluate(async () => {
    await window.store.getState().flushAllSaves();
    return (await window.db.getAll('textBlocks'))[0].contentHTML;
  });
  assert.match(saved,/data-latex="x\^2"/);
  assert.doesNotMatch(saved,/katex-html/);

  const mounted = await page.evaluate(async () => {
    const pageId = window.store.getState().currentPageId;
    const blocks = Array.from({length:600}, (_,i) => ({
      id:'line'+i, pageId, x:0, y:i*120, width:300, zIndex:5, contentHTML:'<p>Text '+i+'</p>',
    }));
    blocks.push({...blocks[0], id:'wide', x:-1100, y:0, width:100,
      contentHTML:'<table style="width:max-content"><tbody><tr><td style="min-width:1200px">table</td></tr></tbody></table>'});
    window.store.setState({textBlocks:blocks, selectedTextBlockIds:[], camera:{x:0,y:0,zoom:1}});
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return document.querySelectorAll('.text-block-content').length;
  });
  assert.ok(mounted < 30, mounted + ' mounted blocks');
  assert.equal(await page.locator('td').count(),1);
  const first = page.locator('[data-text-block-id="line0"] .text-block-content');
  await first.click();
  await page.keyboard.press('End');
  await page.keyboard.type(' A');
  await page.evaluate(() => {
    window.editor = document.activeElement;
    window.store.getState().clearSelection();
    window.store.getState().setCamera({ x:0, y:599*120, zoom:1 });
  });
  await page.locator('[data-text-block-id="line599"]').waitFor();
  assert.ok(await first.evaluate(el => el === window.editor && document.activeElement === el));
  await page.keyboard.type('B');
  assert.equal(await first.innerText(),'Text 0 AB');
  await first.blur();
  await page.evaluate(() => window.ui.getState().setExportOpen(true));
  await page.locator('.export-modal').waitFor();
  assert.ok(await text.count() < 30);
  await page.evaluate(() => window.ui.setState({renderingPage:true}));
  await page.waitForFunction(() => document.querySelectorAll('.text-block-content').length === 601);
  await page.evaluate(() => window.ui.setState({renderingPage:false,isExportOpen:false}));
  await page.waitForFunction(() => document.querySelectorAll('.text-block-content').length < 30);
  await page.evaluate(async () => {
    await window.store.getState().flushAllSaves();
    const wide = window.store.getState().textBlocks.at(-1);
    window.store.setState({textBlocks:[{...wide, x:0, y:0}]});
    window.ui.getState().setExportOpen(true);
  });
  const download = page.waitForEvent('download');
  await page.getByRole('button',{name:'Экспорт в PNG'}).click();
  const image = await readFile(await (await download).path());
  assert.ok(image.readUInt32BE(16) >= 2400,'wide table must fit PNG');
  assert.deepEqual(errors,[]);
  console.log('Active text, undo/redo, IndexedDB reload, Ctrl+K, math, focus, table export passed. Mounted '+mounted+' of 601 blocks.');
} finally {
  await browser?.close();
  await server.close();
}
