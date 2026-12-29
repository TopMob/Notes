import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { createServer } from 'vite';
const server = await createServer({
  configFile:false, envFile:false, envPrefix:'NOTES_IMAGES_FIXTURE_',
  server:{ host:'127.0.0.1', port:0, hmr:false, watch:null },
  cacheDir:'node_modules/.vite-images-test',
});
let browser;
try {
  await server.listen();
  browser = await chromium.launch({channel:process.env.NOTES_BROWSER_CHANNEL || undefined});
  const page = await browser.newPage();
  const url = server.resolvedUrls.local[0];
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.setDefaultTimeout(15000);
  await page.route('**/*',r => r.request().url().startsWith(url) ? r.continue() : r.abort());
  await page.goto(url);
  await page.locator('.canvas-content').waitFor();
  const stats = await page.evaluate(async () => {
    const { assetManager, IMAGE_MODE_KEY } = await import('/src/services/assets/assetManager.ts');
    const db = await (await import('/src/db/idb.ts')).getDB();
    const store = (await import('/src/store/useCanvasStore.ts')).useCanvasStore;
    const ui = (await import('/src/store/useUiStore.ts')).useUiStore;
    const pageId = store.getState().currentPageId;
    const c = document.createElement('canvas');
    c.width = 1600; c.height = 1000;
    const ctx = c.getContext('2d',{willReadFrequently:true});
    ctx.fillStyle = '#fff';
    ctx.fillRect(0,0,c.width,c.height);
    ctx.font = '22px Arial';
    ctx.fillStyle = '#201035';
    for (let i=0;i<32;i++) ctx.fillText('Физика  '+i+'   E = mc²    ρ = m / V     F = ma    x² + y² = r²',40,36+i*30);
    const file = (type='image/png') => new Promise(resolve=>c.toBlob(resolve,type,1));
    const input = await file();
    window.upload = input;
    const save = blob => assetManager.saveAsset(blob,pageId,'lesson.png');
    const result = await save(input);
    const stored = await db.get('assets',result.id);
    const decode = async blob => {
      const bmp = await createImageBitmap(blob);
      ctx.drawImage(bmp,0,0);
      bmp.close();
      return ctx.getImageData(0,0,c.width,c.height).data;
    };
    const rgba = await decode(input), out = await decode(stored.blob);
    const exact = rgba.every((v,i)=>out[i]===v);
    const second = await assetManager.saveAsset(input,'other');
    const count = await db.count('assets');
    const jpg = await file('image/jpeg');
    const normal = await db.get('assets',(await save(jpg)).id);
    localStorage.setItem(IMAGE_MODE_KEY,'compact');
    const compact = await db.get('assets',(await save(jpg)).id);
    ctx.clearRect(10,10,5,5);
    const transparent = await file();
    const alpha = await db.get('assets',(await save(transparent)).id);
    localStorage.setItem(IMAGE_MODE_KEY,'original');
    const [a,b] = await Promise.all([save(input),save(input)]);
    const raw = await db.get('assets',a.id);
    const same = async (x,y) => {
      const bytes = new Uint8Array(await y.arrayBuffer());
      return x.size===y.size && new Uint8Array(await x.arrayBuffer()).every((v,i)=>bytes[i]===v);
    };
    Object.assign(window,{store,ui,db,photo:result.id});
    store.getState().addTextBlock({id:'far',pageId,x:0,y:5000,width:400,zIndex:1,
      contentHTML:'<div class="image-wrapper"><img width="1600" height="1000" data-asset-id="'+result.id+'"></div>'});
    await store.getState().flushAllSaves();
    return {png:input.size,stored:stored.blob.size,format:stored.mimeType,exact,count,dup:result.id===second.id,
      original:await same(input,raw.blob),concurrent:a.id===b.id,alpha:await same(transparent,alpha.blob),
      jpeg:jpg.size,defaultJpeg:await same(jpg,normal.blob),compact:compact.blob.size};
  });
  console.log(stats);
  assert.ok(stats.exact && stats.dup && stats.count===1 && stats.concurrent && stats.alpha && stats.original && stats.defaultJpeg);
  assert.equal(stats.format,'image/webp');
  assert.ok(stats.stored < stats.png && stats.compact < stats.jpeg);
  await page.reload();
  await page.locator('[data-text-block-id="far"] img').waitFor({state:'attached'});
  await page.evaluate(async () => {
    window.store = (await import('/src/store/useCanvasStore.ts')).useCanvasStore;
    window.ui = (await import('/src/store/useUiStore.ts')).useUiStore;
    window.img = document.querySelector('[data-text-block-id="far"] img');
  });
  assert.equal(await page.evaluate(()=>img.hasAttribute('src')),false);
  await page.evaluate(()=>store.getState().setCamera({x:100,y:5000,zoom:1}));
  await page.waitForFunction(()=>img.naturalWidth===1600);
  const height = await page.evaluate(()=>img.offsetHeight);
  await page.evaluate(()=>store.getState().setCamera({x:0,y:0,zoom:1}));
  await page.waitForFunction(()=>!img.hasAttribute('src'));
  assert.equal(await page.evaluate(()=>img.offsetHeight),height);
  await page.evaluate(()=>ui.getState().setExportOpen(true));
  await page.locator('.export-modal').waitFor();
  assert.equal(await page.evaluate(()=>img.hasAttribute('src')),false);
  await page.evaluate(()=>img.addEventListener('load',()=>{ window.decoded = img.naturalWidth; },{once:true}));
  const download = page.waitForEvent('download');
  await page.getByText('Экспорт в PNG',{exact:true}).click();
  await download;
  assert.equal(await page.evaluate(()=>window.decoded),1600);
  await page.waitForFunction(()=>!img.hasAttribute('src'));
  assert.deepEqual(errors,[]);
  console.log('Offscreen release, dimensions and export hydration passed');
} finally {
  await browser?.close();
  await server.close();
}
