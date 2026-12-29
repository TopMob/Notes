import { chromium } from 'playwright';
import { createServer } from 'vite';
import assert from 'node:assert/strict';

const server = await createServer({
  configFile:false, envFile:false, envPrefix:'NOTES_INK_TEST_',
  cacheDir:'node_modules/.vite-ink-test',
  server:{host:'127.0.0.1',port:0,hmr:false,watch:null},
});
let browser;
try {
  await server.listen();
  browser = await chromium.launch({channel:process.env.NOTES_BROWSER_CHANNEL || 'chrome'});
  const page = await browser.newPage({viewport:{width:1366,height:768}});
  const url = server.resolvedUrls.local[0];
  await page.route('**/*',r=>r.request().url().startsWith(url)?r.continue():r.abort());
  await page.goto(url);
  const {x,y} = await page.locator('.canvas-content').boundingBox();
  const shape = page.getByTitle('Фигуры (линия, стрелка, прямоугольник, эллипс, оси)',{exact:true});
  await shape.click();
  await shape.click();
  await page.getByText('Прямоугольник',{exact:true}).click();
  await page.mouse.move(x+100,y+100);
  await page.mouse.down();
  await page.mouse.move(x+400,y+300,{steps:10});
  await page.mouse.up();
  const count = () => page.evaluate(async () => {
    const {useCanvasStore} = await import('/src/store/useCanvasStore.ts');
    await useCanvasStore.getState().flushAllSaves();
    const db = await (await import('/src/db/idb.ts')).getDB();
    return {tool:useCanvasStore.getState().activeTool,shapes:await db.count('shapes'),strokes:await db.count('strokes')};
  });
  const before = await count();
  assert.equal(before.shapes,1);
  await page.getByTitle('Ластик (ПКМ на холсте также включает быстрый ластик)',{exact:true}).click();
  await page.mouse.click(x+250,y+100);
  const erased = await count();
  assert.deepEqual(erased,{tool:'point-eraser',shapes:0,strokes:1});
  await page.getByTitle('Отменить (Ctrl+Z)',{exact:true}).click();
  const restored = await count();
  assert.equal(restored.shapes,1);
  assert.equal(restored.strokes,0);
  console.log({before,erased,restored});

  await page.getByTitle('Перо для рукописного ввода',{exact:true}).click();
  const width = page.getByTitle('Толщина линии и настройки пера');
  await width.click();
  const menu = page.locator('.width-slider-menu');
  await menu.getByRole('button',{name:'Сохранить',exact:true}).first().click();
  await menu.getByRole('button',{name:'3',exact:true}).click();
  assert.match(await width.innerText(),/3 px/);
  await width.click();
  await menu.getByRole('button',{name:'1.5 px',exact:true}).click();
  assert.match(await width.innerText(),/1.5 px/);
  await page.mouse.move(x+100,y+350);
  await page.mouse.down();
  await page.mouse.move(x+200,y+354);
  await page.mouse.move(x+300,y+350);
  await page.waitForTimeout(650);
  await page.mouse.up();
  const saved = await page.evaluate(async () => (await import('/src/store/useCanvasStore.ts')).useCanvasStore.getState().strokes.at(-1));
  assert.equal(saved.points.length,2);
  assert.equal(saved.baseWidth,1.5);

  // Move just the middle of the rectangle's top edge in the real app.
  const lasso = page.getByTitle(/^Лассо ·/);
  await lasso.click();
  await lasso.click();
  await page.getByRole('button',{name:'Прямоугольник',exact:true}).click();
  await page.mouse.move(x+180,y+70);
  await page.mouse.down();
  await page.mouse.move(x+320,y+130,{steps:5});
  await page.mouse.up();
  await page.mouse.move(x+245,y+100);
  await page.mouse.down();
  await page.mouse.move(x+245,y+160,{steps:5});
  await page.mouse.up();
  const moved = await count();
  assert.equal(moved.shapes,0);
  assert.equal(moved.strokes,3);
  const readPaths = () => page.evaluate(async () => {
    const {useCanvasStore} = await import('/src/store/useCanvasStore.ts');
    return useCanvasStore.getState().strokes.map(s=>[s.id,s.pathMode,s.points]).sort();
  });
  const paths=await readPaths();
  assert.equal(paths.length,3);
  await page.reload();
  await page.locator('.canvas-content').waitFor();
  await page.waitForFunction(async()=> (await import('/src/store/useCanvasStore.ts')).useCanvasStore.getState().strokes.length===3);
  assert.deepEqual(await readPaths(),paths);
  console.log('Partial lasso: exact paths survived IndexedDB reload.');

  const details = await page.evaluate(async () => {
    const {drawStrokeToCanvas} = await import('/src/canvas/stroke/freehand.ts');
    const {smoothPen} = await import('/src/canvas/stroke/pen.ts');
    const side = 40;
    const c = document.createElement('canvas');
    c.width=c.height=side;
    const ctx = c.getContext('2d',{willReadFrequently:true});
    const chart = document.createElement('canvas');
    chart.id = 'samples';
    chart.width=840; chart.height=756;
    const g = chart.getContext('2d');
    g.fillStyle='white'; g.fillRect(0,0,chart.width,chart.height);
    g.imageSmoothingEnabled=false;
    const title = (s,x,y,style='18px Arial')=>{
      g.fillStyle='#252339'; g.font=style; g.fillText(s,x,y);
    };
    title('Мелкие восьмёрки в Notes',26,42,'bold 26px Arial');
    title('Один и тот же жест из 23 точек. Пиксели увеличены в 5 раз.',26,74);
    const sizes = [8,10,12,16,22];
    const variants = ['Прежнее 3 px','Новое 2 px','Новое 1,5 px','Новое 1 px'];
    const results=[];
    for(const [col,h] of sizes.entries()) {
      const px=230+col*131;
      title(h+' px',px-14,116,'bold 17px Arial');
      const points=Array.from({length:23},(_,i)=>{
        const t=i*Math.PI*2/22;
        return {x:20+Math.sin(2*t)*h*6/22,y:20+Math.sin(t)*h/2,pressure:0.55,t:i};
      });
      const row={height:h};
      for(const [idx,label] of variants.entries()) {
        const py=199+idx*146;
        if(!col) title(label,26,py+5);
        ctx.clearRect(0,0,side,side);
        const baseWidth=[3,2,1.5,1][idx];
        drawStrokeToCanvas(ctx,{points:idx?smoothPen(points,40,1):points,pathMode:idx?'polyline':undefined,
          baseWidth,color:'#231b3d',opacity:1,blendMode:'source-over'});
        // Count fully enclosed regions of at least two background pixels at 50% coverage.
        const pixels=ctx.getImageData(0,0,side,side).data;
        const seen=new Set();
        let loops=0;
        for(let i=0;i<side*side;i++) {
          if(seen.has(i)||pixels[i*4+3]>=128) continue;
          let edge=false,area=0;
          const stack=[i];
          while(stack.length) {
            const n=stack.pop();
            if(seen.has(n)||pixels[n*4+3]>=128) continue;
            seen.add(n);area++;
            if(n%side===0||n%side===side-1||n<side||n>=side*(side-1)) {edge=true;continue;}
            stack.push(n+1,n-1,n+side,n-side);
          }
          if(!edge&&area>=2) loops++;
        }
        row[label]=loops;
        g.drawImage(c,10,6,20,28,px-50,py-70,100,140);
      }
      results.push(row);
    }
    title('Новое перо — сглаживание 40%, нажим отключён.',26,736,'16px Arial');
    document.body.replaceChildren(chart);
    return results;
  });
  console.table(details);
  assert.ok(details.every(row=>row['Новое 1,5 px']===2));
  if(process.env.NOTES_INK_CHART) await page.locator('#samples').screenshot({path:process.env.NOTES_INK_CHART});
} finally {
  await browser?.close();
  await server.close();
}
