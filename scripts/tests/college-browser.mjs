// End-to-end test of the actual production build, with a disposable Chrome
// profile. No development server, live account, cloud or user data needed.
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { preview } from 'vite';
import { chromium } from 'playwright';

const profile = await mkdtemp(join(tmpdir(), 'notes-college-'));
const errors = [];
let server, context;
const launch = async (mobile = false) => {
  context = await chromium.launchPersistentContext(profile, {
    channel: process.env.NOTES_BROWSER_CHANNEL || undefined,
    args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'],
    viewport: mobile ? { width:390, height:844 } : { width:1366, height:768 },
    hasTouch: mobile, isMobile: mobile, serviceWorkers:'allow',
  });
  context.setDefaultTimeout(10000);
  context.on('page', p => p.on('pageerror', e => errors.push(e.message)));
  return context.newPage();
};
const shot = async (p, file) => {
  if (process.env.NOTES_SCREENSHOTS) await p.screenshot({path:join(process.env.NOTES_SCREENSHOTS,file + '.png')});
};
const saved = p => p.getByRole('button', {name:'Сохранено на устройстве', exact:true}).waitFor();
const canvas = p => p.locator('.canvas-content').waitFor();
const lecture = 'Физика. Закон Архимеда.';
try {
  await readFile('dist/sw.js');
  server = await preview({ preview: { host:'127.0.0.1', port:0, open:false } });
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  const p = await launch();
  await p.goto(origin);
  await canvas(p);
  await p.waitForFunction(() => !!navigator.serviceWorker.controller);
  const files = await p.evaluate(async () => {
    const cache = (await caches.keys()).find(k=>k.startsWith('notes-shell-'));
    return (await (await caches.open(cache)).keys()).map(r=>new URL(r.url).pathname);
  });
  for (const prefix of ['/index.html','/assets/formulaRendering-', '/assets/pngExport-', '/assets/inter-cyrillic-']) {
    assert.ok(files.some(path=>path.startsWith(prefix)), prefix);
  }
  assert.ok(files.every(path => /^\/(?:assets\/|notes-\d+\.png|index\.html|manifest\.webmanifest)/.test(path)));
  assert.equal(await p.evaluate(()=>performance.getEntriesByType('resource').some(r=>r.name.includes('googleapis.com'))),false);
  await p.getByTitle('Выделение и перемещение', {exact:true}).click();
  await p.mouse.dblclick(469,264);
  const text = p.locator('.text-block-content');
  await text.waitFor();
  await p.keyboard.insertText(lecture);
  await saved(p);
  assert.equal(await text.evaluate(e=>document.activeElement===e),true);
  await p.reload();
  await text.waitFor();
  assert.equal(await text.innerText(),lecture);
  const url = p.url();
  console.log('Active typing persisted without blur. Cached shell contains ' + files.length + ' files.');
  const q = await context.newPage();
  await q.goto(url);
  await q.getByText('Продолжить здесь',{exact:true}).waitFor();
  assert.equal(await q.locator('[contenteditable=true]').count(),0);
  await p.getByTitle('Выделение и перемещение', {exact:true}).click();
  await text.click();
  await p.keyboard.press('End');
  await p.keyboard.insertText(' Опыт 1');
  await q.getByText('Продолжить здесь',{exact:true}).click();
  await canvas(q);
  assert.match(await q.locator('.text-block-content').innerText(),/Опыт 1/);
  await p.getByText('Продолжить здесь',{exact:true}).waitFor();
  // p is already queued. A third tab requesting transfer must get it first.
  const third = await context.newPage();
  await third.goto(url);
  await third.getByText('Продолжить здесь',{exact:true}).click();
  await canvas(third);
  assert.match(await third.locator('.text-block-content').innerText(),/Опыт 1/);
  await q.getByText('Продолжить здесь',{exact:true}).waitFor();
  await p.close();
  await shot(third, 'desktop-after');
  console.log('Exclusive editor and transfer of unsaved text between tabs passed.');
  await context.close();
  await server.close();
  server = undefined;
  // A fresh browser with the original profile and the server completely stopped.
  const cold = await launch();
  await context.setOffline(true);
  await cold.goto(url);
  await canvas(cold);
  assert.match(await cold.locator('.text-block-content').innerText(),/Опыт 1/);
  await cold.getByTitle('Выделение и перемещение', {exact:true}).click();
  await cold.mouse.dblclick(609,453);
  await cold.keyboard.insertText('Без сети $x^2$');
  await cold.getByText('Главная',{exact:true}).click();
  await cold.locator('.katex').first().waitFor();
  await saved(cold);
  await cold.reload();
  await cold.locator('.katex').first().waitFor();
  await cold.getByTitle('Выделение и перемещение', {exact:true}).click();
  const editor = cold.locator('.text-block-content').filter({hasText:'Опыт 1'}).first();
  await editor.click();
  await cold.keyboard.press('End');
  await editor.evaluate(async element => {
    const canvas = document.createElement('canvas');
    canvas.width = 1200;
    canvas.height = 720;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0,0,1200,720);
    ctx.fillStyle = '#123456';
    ctx.font = '24px Arial';
    for (let i=0;i<20;i++) ctx.fillText('Уравнение движения   x = v₀t + at²/2',20,30+i*32);
    const blob = await new Promise(resolve=>canvas.toBlob(resolve));
    const clipboardData = new DataTransfer();
    clipboardData.items.add(new File([blob],'board.png',{type:'image/png'}));
    element.dispatchEvent(new ClipboardEvent('paste',{clipboardData,bubbles:true,cancelable:true}));
  });
  const photo = editor.locator('img[data-asset-id]');
  await photo.waitFor();
  await photo.evaluate(el=>el.decode());
  await saved(cold);
  await cold.reload();
  await photo.waitFor();
  assert.equal(await photo.evaluate(async el=>{ await el.decode(); return el.naturalWidth; }),1200);
  await cold.getByText('Файл',{exact:true}).click();
  const png = cold.waitForEvent('download');
  await cold.getByText('Экспорт в PNG',{exact:true}).click();
  assert.ok((await png).suggestedFilename().endsWith('.png'));
  await cold.getByText('Файл',{exact:true}).click();
  const backup = cold.waitForEvent('download');
  await cold.getByText('Копия заметок (JSON)').click();
  const copy = JSON.parse(await readFile(await (await backup).path(),'utf8'));
  assert.ok(copy.data.textBlocks.some(b => b.contentHTML.includes('Без сети')));
  assert.equal(copy.data.assets.length,1);
  assert.equal(copy.data.assets[0].mimeType,'image/webp');
  await cold.getByText('Файл',{exact:true}).click();
  const compressed = cold.waitForEvent('download');
  await cold.getByText('Сжатая копия (JSON.GZ)').click();
  const gz = await compressed;
  assert.ok(gz.suggestedFilename().endsWith('.json.gz'));
  const { gunzipSync } = await import('node:zlib');
  const archive = await readFile(await gz.path());
  assert.deepEqual(JSON.parse(gunzipSync(archive)).data,copy.data);
  await cold.getByText('Файл',{exact:true}).click();
  const restore = cold.locator('.import-card input');
  cold.once('dialog',dialog=>dialog.accept());
  await restore.setInputFiles({name:'invalid.json.gz',mimeType:'application/gzip',buffer:archive.subarray(0,-5)});
  await cold.locator('.export-modal [role=alert]').waitFor();
  assert.ok(await photo.isVisible());
  const dialogs = [];
  cold.on('dialog',dialog=>{ dialogs.push(dialog.type()); void dialog.accept(); });
  const reloaded = cold.waitForEvent('load');
  await restore.setInputFiles({name:'notes.json.gz',mimeType:'application/gzip',buffer:archive});
  await reloaded;
  assert.deepEqual(dialogs,['confirm','alert']);
  await photo.waitFor();
  assert.equal(await photo.evaluate(async el=>{ await el.decode(); return el.naturalWidth; }),1200);
  console.log('Offline GZIP export, corrupt archive rejection and restore passed.');
  assert.equal(await cold.evaluate(async () => fetch('/api/sync').then(()=>true,()=>false)),false);
  console.log('Offline restart, direct link, first KaTeX, PNG, JSON, save and reload passed. API excluded.');
  await context.close();
  const phone = await launch(true);
  await context.setOffline(true);
  await phone.goto(url);
  await canvas(phone);
  for (const width of [320,360,390]) {
    await phone.setViewportSize({width,height:844});
    await phone.waitForFunction(w=>document.querySelector('.canvas-content').getBoundingClientRect().width>=w-1,width);
    assert.ok(await phone.evaluate(()=>document.querySelector('.header-right').getBoundingClientRect().right <= innerWidth));
  }
  await phone.getByRole('button',{name:'Разделы и страницы',exact:true}).tap();
  await phone.locator('.app-sidebar').waitFor();
  await shot(phone, 'mobile-navigation');
  await phone.getByText('Добавить страницу',{exact:true}).tap();
  await phone.locator('.app-sidebar').waitFor({state:'hidden'});
  await phone.getByTitle('Выделение и перемещение',{exact:true}).tap();
  await phone.touchscreen.tap(137,243);
  await phone.touchscreen.tap(137,243);
  await phone.locator('.text-block-content').waitFor();
  await phone.keyboard.insertText('Лекция. Введение в теорию вероятностей. Опыт с шестигранным кубиком.');
  await saved(phone);
  const box = await phone.locator('.text-block-content').boundingBox();
  assert.ok(box.x>=0 && box.x+box.width<=391,JSON.stringify(box));
  await shot(phone, 'mobile-after');
  console.log('Phone widths 320, 360, 390, drawer and touch text entry passed.',box);
  assert.deepEqual(errors,[]);
} finally {
  await context?.close();
  await server?.close();
  await rm(profile,{recursive:true,force:true,maxRetries:4,retryDelay:300});
}
