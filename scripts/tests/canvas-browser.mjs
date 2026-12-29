// Fresh browser profile and synthetic notes only. All remote requests are blocked.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createServer } from 'vite';
const { chromium } = createRequire(import.meta.url)(process.env.NOTES_PLAYWRIGHT_MODULE || 'playwright');
const server = await createServer({ server:{host:'127.0.0.1',port:0}, plugins:[{
  name:'canvas-fixture', configureServer(vite) {
    vite.middlewares.use('/__canvas-test', async (_req,res) => {
      res.setHeader('Content-Type','text/html; charset=utf-8');
      res.end(await vite.transformIndexHtml('/__canvas-test', `<!doctype html><meta charset="utf-8"><style>html,body,#root{margin:0;width:100%;height:100%}</style><div id="root"></div><script type="module">
      import React from 'react'; import {createRoot} from 'react-dom/client';
      import '/src/styles/tokens.css'; import '/src/styles/reset.css'; import '/src/styles/app.css';
      import {InfiniteCanvas} from '/src/components/canvas/InfiniteCanvas.tsx';
      import {useCanvasStore} from '/src/store/useCanvasStore.ts';
      import {globalCommandStack} from '/src/canvas/history/CommandStack.ts';
      import {ExportModal} from '/src/components/modals/ExportModal.tsx';
      import {useUiStore} from '/src/store/useUiStore.ts'; window.ui=useUiStore;
      import {assetManager} from '/src/services/assets/assetManager.ts'; window.assets=assetManager;
      window.store=useCanvasStore; window.stack=globalCommandStack; window.writes=[];
      useCanvasStore.setState({currentPageId:'p',activeTool:'cursor',background:'plain',textBlocks:[{id:'tb',pageId:'p',x:100,y:80,width:400,zIndex:10,contentHTML:'<p>Keep this note</p>'}]});
      function Fixture(){const id=useCanvasStore(s=>s.currentPageId);return React.createElement(React.Fragment,null,React.createElement(InfiniteCanvas,{key:id}),React.createElement(ExportModal));}
      createRoot(document.getElementById('root')).render(React.createElement(React.StrictMode,null,React.createElement(Fixture)));
      </script>`));
    });
  }
}]});
let browser;
try {
  await server.listen(); browser=await chromium.launch({headless:true, channel:process.env.NOTES_BROWSER_CHANNEL || undefined});
  const context=await browser.newContext({viewport:{width:1200,height:800}});
  await context.route('**/*',route=>new URL(route.request().url()).hostname==='127.0.0.1'?route.continue():route.abort());
  await context.route('**/src/db/storage.ts*',route=>route.fulfill({contentType:'application/javascript',body:`
    export async function savePageDiff(id,diff){window.writes.push({id,diff:structuredClone(diff)});}
    export const savePageFull=savePageDiff;
    export async function exportBackupFile(){throw Error('Use real storage for backups');}
    export async function importFullBackup(){throw Error('Use real storage for backups');}
    export async function loadPageData(){return {strokes:[],shapes:[],textBlocks:[]};}
  `}));
  await context.route('**/src/store/useNotebookStore.ts*',route=>route.fulfill({contentType:'application/javascript',body:`export const useNotebookStore=()=>({activePage:{title:'Fixture'}});`}));
  const page=await context.newPage(); const errors=[];
  page.setDefaultTimeout(15000);
  const cpuRate=Number(process.env.NOTES_CPU_THROTTLE || 1);
  if(cpuRate>1) await (await context.newCDPSession(page)).send('Emulation.setCPUThrottlingRate',{rate:cpuRate});
  page.on('pageerror',e=>errors.push(e.message));
  await page.goto(server.resolvedUrls.local[0]+'__canvas-test');
  const block=page.locator('.text-block-container'); const content=page.locator('.text-block-content');
  await content.waitFor();
  await page.evaluate(()=>window.store.setState({activeTool:'pen',pressureStrength:1,penWidth:10}));
  const input=await context.newCDPSession(page);
  for(const [type,x,force] of [['mousePressed',100,.1],['mouseMoved',200,.5],['mouseMoved',300,1],['mouseReleased',300,0]]) {
    await input.send('Input.dispatchMouseEvent',{type,x,y:260,pointerType:'pen',button:'left',buttons:force?1:0,force});
  }
  await page.waitForFunction(()=>window.store.getState().strokes.length===1);
  const widths=await page.evaluate(async()=>{
    const s=window.store.getState().strokes[0];
    const {drawStrokeToCanvas}=await import('/src/canvas/stroke/freehand.ts');
    const canvas=document.createElement('canvas');canvas.width=400;canvas.height=40;
    const ctx=canvas.getContext('2d');ctx.translate(600,160);
    drawStrokeToCanvas(ctx,s);
    return [100,200,300].map(x=>{
      const data=ctx.getImageData(x,0,1,40).data;
      return data.filter((a,i)=>i%4===3 && a>=128).length;
    });
  });
  assert.ok(widths[0]<widths[1] && widths[1]<widths[2],JSON.stringify(widths));
  await page.evaluate(()=>{window.stack.undo();window.store.setState({pressureStrength:0,penWidth:1.5});});
  for (const tool of ['shape','pen']) {
    await page.evaluate(tool=>{
      window.store.getState().setShapeType('line');
      window.store.getState().setActiveTool(tool);
    },tool);
    await page.mouse.move(100,200);
    await page.mouse.down();
    await page.mouse.move(700,200,{steps:10});
    await page.mouse.up();
    const counts=()=>page.evaluate(()=>[window.store.getState().shapes.length,window.store.getState().strokes.length]);
    const before=await counts();
    assert.deepEqual(before,tool==='shape'?[1,0]:[0,1]);
    await page.mouse.move(400,200);
    await page.mouse.down({button:'right'});
    await page.mouse.move(450,200,{steps:10});
    // Simulate autosave while the right button is still held.
    await page.evaluate(()=>window.store.getState().flushSave());
    await page.mouse.up({button:'right'});
    await page.evaluate(()=>window.store.getState().flushSave());
    assert.deepEqual(await page.evaluate(()=>window.store.getState().getUnsavedPageIds()),[]);
    assert.deepEqual(await counts(),[0,2]);
    await page.evaluate(()=>window.stack.undo());
    assert.deepEqual(await counts(),before);
    await page.evaluate(()=>window.stack.undo());
    assert.deepEqual(await counts(),[0,0]);
  }
  // The two sample endpoints are both outside the lasso.
  const drag = async (x,y,toX,toY) => {
    await page.mouse.move(x,y); await page.mouse.down();
    await page.mouse.move(toX,toY); await page.mouse.up();
  };
  const selection = () => page.evaluate(()=>{
    const s=window.store.getState();
    return {cuts:s.selectionCuts.length,shapes:s.shapes.length,selected:s.selectedStrokeIds.length,
      strokes:s.strokes.map(stroke=>stroke.points.map(p=>[p.x+600,p.y+400]))};
  });
  for (const tool of ['shape','pen']) {
    await page.evaluate(tool=>window.store.getState().setActiveTool(tool),tool);
    await drag(100,200,700,200);
    const original=await selection();
    const selectMiddle = async mode => {
      await page.evaluate(mode=>{
        window.store.getState().clearSelection();
        window.store.setState({activeTool:'lasso',lassoMode:mode});
      },mode);
      if (mode==='rectangle') return drag(300,170,500,230);
      await page.mouse.move(300,170); await page.mouse.down();
      for (const [x,y] of [[500,170],[500,230],[300,230],[300,170]]) await page.mouse.move(x,y);
      await page.mouse.up();
    };
    await selectMiddle('partial');
    assert.equal((await selection()).cuts,1);
    await page.keyboard.press('Escape');
    assert.deepEqual(await selection(),original);
    await selectMiddle('rectangle');
    await drag(400,200,400,280);
    const moved=await selection();
    assert.deepEqual(moved.strokes,[[[100,200],[300,200]],[[500,200],[700,200]],[[300,280],[500,280]]]);
    await page.keyboard.press('Control+z');
    assert.deepEqual(await selection(),original);
    await page.evaluate(()=>window.stack.redo());
    assert.deepEqual((await selection()).strokes,moved.strokes);
    await page.evaluate(()=>window.stack.undo());
    await selectMiddle('partial');
    await page.keyboard.press('Delete');
    assert.deepEqual((await selection()).strokes,moved.strokes.slice(0,2));
    await page.evaluate(()=>window.stack.undo());
    assert.equal((await selection()).cuts,1);
    await selectMiddle('objects');
    assert.equal((await selection()).cuts,0);
    await drag(400,200,400,280);
    assert.equal(await page.evaluate(()=>{const s=window.store.getState();return (s.shapes[0]?.anchor??s.strokes[0].points[0]).y;}),-120);
    await page.evaluate(()=>{window.stack.undo();window.stack.undo();window.store.getState().clearSelection();});
  }
  await page.evaluate(()=>window.store.getState().setActiveTool('cursor'));
  let rect=await block.boundingBox(); assert.equal(rect.x,700); assert.equal(rect.y,480);
  await content.click(); await page.keyboard.press('End'); await page.keyboard.type(' typed');
  await page.evaluate(()=>{window.originalContent=document.querySelector('.text-block-content');window.store.getState().setCamera({x:50,y:20,zoom:1.5});});
  await page.waitForFunction(()=>document.querySelector('.dom-text-overlay > div').style.transform.includes('1.5'));
  rect=await block.boundingBox(); assert.equal(rect.x,675); assert.equal(rect.y,490);
  assert.ok(await page.evaluate(()=>document.activeElement===window.originalContent && document.querySelector('.text-block-content')===window.originalContent));
  assert.match(await content.textContent(),/Keep this note typed/);
  await page.keyboard.type(' more'); await content.blur();
  assert.match(await page.evaluate(()=>window.store.getState().textBlocks[0].contentHTML),/typed more/);
  // Drag and resize coordinates stay in world units under the shared transform.
  const handle=await page.locator('.text-block-handle').boundingBox();
  await page.mouse.move(handle.x+20,handle.y+5);await page.mouse.down();
  await page.mouse.move(handle.x+80,handle.y+35,{steps:8});await page.mouse.up();
  assert.equal(await page.evaluate(()=>window.store.getState().textBlocks[0].x),140);
  await page.evaluate(()=>window.store.getState().setCamera({x:300,y:20,zoom:1.5}));
  await page.waitForFunction(()=>document.querySelector('.dom-text-overlay > div').style.transform.includes('translate(150px'));
  const resize=await page.locator('.text-block-resize-handle').boundingBox();
  await page.mouse.move(resize.x+resize.width/2,resize.y+resize.height/2);await page.mouse.down();
  await page.mouse.move(resize.x+resize.width/2+90,resize.y+resize.height/2,{steps:8});await page.mouse.up();
  assert.equal(await page.evaluate(()=>window.store.getState().textBlocks[0].width),460);
  await page.evaluate(()=>window.store.getState().setCamera({x:50,y:20,zoom:1.5}));
  await page.waitForFunction(()=>document.querySelector('.dom-text-overlay > div').style.transform.includes('translate(525px'));
  // Drawing and its history use real pointer handlers and real persistence diffs.
  await page.evaluate(()=>window.store.getState().setActiveTool('pen'));
  await page.mouse.move(100,120); await page.mouse.down(); await page.mouse.move(300,220,{steps:30}); await page.mouse.up();
  await page.waitForFunction(()=>window.store.getState().strokes.length===1);
  const points=await page.evaluate(()=>window.store.getState().strokes[0].points.length); assert.ok(points>=30);
  await page.evaluate(async()=>{await window.store.getState().flushAllSaves();window.stack.undo();});
  assert.equal(await page.evaluate(()=>window.store.getState().strokes.length),0);
  await page.evaluate(()=>window.stack.redo());
  assert.equal(await page.evaluate(()=>window.store.getState().strokes[0].points.length),points);
  const matchFullDraw=async()=>{
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    assert.equal(await page.evaluate(async()=>{
      const {drawStrokeToCanvas}=await import('/src/canvas/stroke/freehand.ts');
      const {drawShapeToCanvas}=await import('/src/canvas/stroke/shapes.ts');
      const {Viewport}=await import('/src/canvas/engine/Viewport.ts');
      const {itemTime}=await import('/src/canvas/engine/contentUpdates.ts');
      const actual=document.querySelector('.canvas-content'), reference=document.createElement('canvas');
      reference.width=actual.width;reference.height=actual.height;
      const ctx=reference.getContext('2d'), state=window.store.getState();
      const rect=actual.getBoundingClientRect(), vp={w:rect.width,h:rect.height};
      Viewport.applyTransform(ctx,state.camera,vp,devicePixelRatio);
      const visible=state.spatialIndex.query(Viewport.getVisibleWorldBounds(state.camera,vp,.2));
      const markers=visible.filter(s=>s.tool==='highlighter').sort((a,b)=>(a.createdAt||0)-(b.createdAt||0));
      const main=visible.filter(s=>s.tool!=='highlighter').sort((a,b)=>itemTime(a)-itemTime(b));
      for(const item of [...markers,...main]) 'tool' in item?drawStrokeToCanvas(ctx,item):drawShapeToCanvas(ctx,item);
      const expected=ctx.getImageData(0,0,reference.width,reference.height).data;
      // Repeated getImageData on the live canvas can switch Chromium to CPU
      // rasterization while the fresh reference still uses GPU antialiasing.
      const snapshot=document.createElement('canvas');
      snapshot.width=actual.width; snapshot.height=actual.height;
      const snapshotCtx=snapshot.getContext('2d');
      snapshotCtx.drawImage(actual,0,0);
      const got=snapshotCtx.getImageData(0,0,actual.width,actual.height).data;
      return expected.every((byte,i)=>byte===got[i]);
    }),true,'incremental layer must match a full redraw pixel for pixel');
  };
  await matchFullDraw();
  // Exercise an actual incremental append with distinct, non-overlapping
  // geometry as well as duplicate paths, which require a full redraw on GPU.
  await page.evaluate(()=>{
    const state=window.store.getState(), first=state.strokes[0];
    state.addStroke({...first, id:crypto.randomUUID(), createdAt:Date.now(),
      points:first.points.map(p=>({...p,y:p.y+80})),
      bounds:{...first.bounds,minY:first.bounds.minY+80,maxY:first.bounds.maxY+80}});
  });
  await matchFullDraw();
  await page.evaluate(()=>window.stack.undo());
  await matchFullDraw();
  for(const tool of ['pen','highlighter','pen']) {
    await page.evaluate(tool=>{
      const state=window.store.getState(), last=state.strokes[0];
      state.addStroke({...last,id:crypto.randomUUID(),tool,color:tool==='pen'?'#0000ff':'#ffff00',baseWidth:tool==='pen'?3:30,opacity:tool==='pen'?1:.35,blendMode:tool==='pen'?'source-over':'multiply',createdAt:Date.now()});
    },tool);
    await matchFullDraw();
  }
  await page.evaluate(()=>window.stack.undo()); await matchFullDraw();
  await page.evaluate(()=>window.stack.redo()); await matchFullDraw();
  // Real group movement, erasing and their undo must restore exact stored points.
  const coverage = await page.evaluate(async()=>{
    const {drawMarkers}=await import('/src/canvas/stroke/freehand.ts');
    const canvas=document.createElement('canvas');canvas.width=160;canvas.height=40;
    const ctx=canvas.getContext('2d');
    const line=x=>({markerTip:'flat',opacity:.4,color:'#ffff00',baseWidth:16,points:[{x,y:20},{x:x+90,y:20}]});
    drawMarkers(ctx,[line(20),line(60)]);
    return [16,40,80].map(x=>ctx.getImageData(x,20,1,1).data[3]);
  });
  assert.deepEqual(coverage,[0,102,102]);
  const originalInk=await page.evaluate(()=>structuredClone(window.store.getState().strokes));
  await page.evaluate(()=>{const s=window.store.getState();s.setActiveTool('cursor');s.setSelection([s.strokes[0].id],[],[]);});
  await page.mouse.move(100,120);await page.mouse.down();await page.mouse.move(160,150,{steps:8});await page.mouse.up();
  assert.equal(await page.evaluate(()=>window.store.getState().strokes[0].points[0].x),originalInk[0].points[0].x+40);
  await matchFullDraw();await page.evaluate(()=>window.stack.undo());await matchFullDraw();
  assert.deepEqual(await page.evaluate(()=>window.store.getState().strokes),originalInk);
  await page.evaluate(()=>window.store.getState().setActiveTool('stroke-eraser'));
  await page.mouse.move(100,120);await page.mouse.down();await page.mouse.move(150,145,{steps:5});await page.mouse.up();
  assert.ok(await page.evaluate(()=>window.store.getState().strokes.length)<originalInk.length);
  await page.evaluate(()=>window.stack.undo());await matchFullDraw();
  assert.deepEqual(await page.evaluate(()=>window.store.getState().strokes),originalInk);
  // Marker-only erasing crosses coincident ink in one fast move.
  await page.evaluate(()=>window.store.setState({activeTool:'stroke-eraser',markerOnly:true}));
  await drag(100,50,100,170);
  assert.deepEqual(await page.evaluate(()=>window.store.getState().strokes),originalInk.filter(s=>s.tool!=='highlighter'));
  await page.evaluate(()=>{window.stack.undo();window.store.setState({markerOnly:false});});
  await page.evaluate(()=>window.store.getState().setActiveTool('pen'));
  // Leaving during a held stroke commits it on the original page before loading.
  const committedIds=await page.evaluate(()=>window.store.getState().strokes.map(s=>s.id));
  await page.mouse.move(100,300); await page.mouse.down(); await page.mouse.move(300,350,{steps:12});
  await page.evaluate(()=>window.store.getState().loadPage('other'));
  await page.mouse.up();
  assert.ok(await page.evaluate(ids=>window.writes.some(w=>w.id==='p' && w.diff.strokes?.put?.some(s=>!ids.includes(s.id) && s.points.length>=12)),committedIds));
  assert.equal(await page.evaluate(()=>window.store.getState().currentPageId),'other');
  await page.evaluate(async()=>{
    const canvas=document.createElement('canvas');canvas.width=4;canvas.height=4;
    const ctx=canvas.getContext('2d');ctx.fillStyle='red';ctx.fillRect(0,0,4,4);
    const blob=await new Promise(resolve=>canvas.toBlob(resolve));window.assets.registerAsset('export-image',blob);
    window.store.setState({strokes:[],textBlocks:[{id:'export',pageId:'other',x:0,y:0,width:300,zIndex:10,contentHTML:'<p>Export keeps text<br>and line breaks</p><img data-asset-id="export-image" src="about:blank" style="width:100px;height:100px">'}]});
  });
  // Keep the entire stroke above the text. Verify the actual PNG has two
  // separate blue spans with a gap at the eraser, even after undo/redo.
  await page.evaluate(()=>{
    const state=window.store.getState();
    state.spatialIndex.sync([]);
    state.setActiveTool('shape');state.setShapeType('line');
    state.setShapeWidth(4);state.setShapeColor('#0000ff');
  });
  await drag(400,150,800,150);
  await page.mouse.click(600,150,{button:'right'});
  await page.evaluate(()=>{
    window.stack.undo();window.stack.redo();
    window.ui.getState().setExportOpen(true);
  });
  const download=page.waitForEvent('download');
  await page.getByRole('button',{name:'Экспорт в PNG'}).click();
  const result=await Promise.race([download,page.getByRole('alert').waitFor().then(async()=>{throw new Error(await page.getByRole('alert').textContent());})]);
  assert.match(result.suggestedFilename(),/\.png$/);
  const png=await readFile(await result.path());
  const pixels=await page.evaluate(async base64=>{
    const image=await createImageBitmap(await (await fetch('data:image/png;base64,'+base64)).blob());
    const canvas=document.createElement('canvas');canvas.width=image.width;canvas.height=image.height;
    const ctx=canvas.getContext('2d');ctx.drawImage(image,0,0);image.close();
    const data=ctx.getImageData(0,0,canvas.width,canvas.height).data;let red=0,dark=0;
    for(let i=0;i<data.length;i+=4){if(data[i]>200&&data[i+1]<30&&data[i+2]<30)red++;if(data[i]<100&&data[i+1]<100&&data[i+2]<100)dark++;}
    const columns=new Set();
    for(let i=0;i<data.length;i+=4) if(data[i]<20&&data[i+1]<20&&data[i+2]>230) columns.add((i/4)%canvas.width);
    const spans=[...columns].filter(x=>!columns.has(x-1));
    return {red,dark,blueSpans:spans.length,blueWidth:columns.size};
  },png.toString('base64'));
  assert.ok(pixels.red>20000,`original image must appear in PNG: ${JSON.stringify(pixels)}`);
  assert.equal(pixels.blueSpans,2);
  assert.ok(pixels.blueWidth>700 && pixels.blueWidth<780);
  assert.ok(pixels.dark>100,'text must appear in PNG');
  await page.evaluate(()=>{
    const current=window.store.getState().textBlocks;
    window.store.setState({textBlocks:[...current,{id:'far',pageId:'other',x:0,y:7000,width:100,zIndex:11,contentHTML:'<p>Last line is retained</p>'}]});
    window.ui.getState().setExportOpen(true);
  });
  const archive=page.waitForEvent('download');
  await page.getByRole('button',{name:'Экспорт в PNG'}).click();
  const zip=await archive; assert.match(zip.suggestedFilename(),/\.zip$/);
  const bytes=await readFile(await zip.path()); assert.equal(bytes.readUInt32LE(0),0x04034b50);
  assert.ok(bytes.includes(Buffer.from('layout.json')));
  assert.deepEqual(errors,[]);
  console.log(`Canvas browser (CPU ${cpuRate}x): text/focus/caret, drag/resize, ink/eraser/history, pixel equality, page leave, PNG pixels and tiled ZIP passed.`);
} finally { await browser?.close(); await server.close(); }
