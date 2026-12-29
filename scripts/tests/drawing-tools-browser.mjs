// Exercise the real ribbon, pointer handlers, local persistence and reload.
// No accounts, user profiles or remote requests.
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {createServer} from 'vite';

const server = await createServer({
  configFile:false,envFile:false,envPrefix:'NOTES_INK_TEST_',cacheDir:'node_modules/.vite-ink-test',
  server:{host:'127.0.0.1',port:0,hmr:false,watch:null},
});
let browser;
try {
  await server.listen();
  browser=await chromium.launch({channel:process.env.NOTES_BROWSER_CHANNEL||undefined});
  const page=await browser.newPage({viewport:{width:1366,height:768},hasTouch:true});
  page.setDefaultTimeout(10000);
  const errors=[];
  page.on('pageerror',err=>errors.push(err.message));
  const origin=server.resolvedUrls.local[0];
  await page.route('**/*',r=>r.request().url().startsWith(origin)?r.continue():r.abort());
  await page.goto(origin);
  const canvas=page.locator('.canvas-content');
  const box=await canvas.boundingBox();
  const x=box.x+box.width/2,y=box.y+box.height/2;
  const tool=title=>page.getByTitle(title,{exact:true});
  const button=name=>page.getByRole('button',{name,exact:true});
  const ink=()=>page.evaluate(async()=>{
    const s=(await import('/src/store/useCanvasStore.ts')).useCanvasStore.getState();
    return {shapes:s.shapes,strokes:s.strokes};
  });
  const drag=async (a,b,c,d)=>{
    await page.mouse.move(a,b);await page.mouse.down();
    await page.mouse.move(c,d,{steps:8});await page.mouse.up();
  };
  const undo=()=>tool('Отменить (Ctrl+Z)').click();
  const guide=async name=>{
    await tool('Линейка, транспортир, циркуль').click();
    await button(name).click();
  };

  await guide('Линейка');
  await drag(x-90,y+4,x+80,y+30);
  const ruled=(await ink()).strokes[0];
  assert.ok(ruled.points.length>=2 && ruled.points.every(p=>p.y===ruled.points[0].y));
  await tool('Убрать инструмент').click();
  await guide('Транспортир');
  await button('Построить').click();
  const angle=(await ink()).shapes[0];
  assert.equal(angle.vertices.length,3);
  await tool('Убрать инструмент').click();
  await guide('Циркуль');
  await button('Построить').click();
  await tool('Убрать инструмент').click();
  const circle=(await ink()).shapes[1];
  assert.equal(circle.type,'ellipse');
  assert.equal(circle.end.x-circle.anchor.x,240);

  const shape=page.getByTitle(/^Фигуры \(/);
  await shape.click();await shape.click();
  await button('Треугольник').click();
  await drag(x-330,y-180,x-210,y-70);
  assert.equal((await ink()).shapes[2].type,'triangle');
  await shape.click();await button('По точкам').click();
  for(const [dx,dy] of [[30,190],[50,250],[190,260],[110,160]])await page.mouse.click(x+dx,y+dy);
  await button('Замкнуть').click();
  assert.equal((await ink()).shapes[3].vertices.length,4);
  await button('Выйти').click();

  await page.mouse.click(x-270,y-180);
  await tool('Изменить выделение').click();
  await button('↷ 90°').click();
  await page.keyboard.press('Escape');
  assert.equal((await ink()).shapes.at(-1).rotation,Math.PI/2);
  await undo();
  const original=(await ink()).shapes.find(s=>s.type==='triangle');
  assert.ok(!original.rotation);
  await page.mouse.click(x-270,y-180);
  const corner=await tool('Изменить размер').last().boundingBox();
  await drag(corner.x+6,corner.y+6,corner.x+46,corner.y+46);
  const scaled=(await ink()).shapes.find(s=>s.type==='triangle');
  assert.ok(scaled.end.x-scaled.anchor.x>130);
  await undo();
  await shape.click();await shape.click();
  await button('Кривая').click();
  await drag(x+150,y-70,x+310,y-70);
  await tool('Выделение и перемещение').click();
  await page.mouse.click(x+230,y-30);
  const mid=await tool('Изменить изгиб').boundingBox();
  await drag(mid.x+6,mid.y+6,x+230,y-110);
  assert.ok((await ink()).shapes.find(s=>s.type==='curve').style.bend<0);
  const end=await tool('Конец линии').boundingBox();
  await drag(end.x+6,end.y+6,x+355,y-70);
  assert.ok((await ink()).shapes.find(s=>s.type==='curve').end.x>ruled.points[0].x+430);
  await undo();await undo();await undo();
  await tool('Добавить место между записями').click();
  await drag(x,y+130,x,y+175);
  const shifted=(await ink()).shapes.find(s=>s.type==='polygon');
  assert.equal(shifted.anchor.y,ruled.points[0].y+205);
  await undo();

  await guide('Лазерная указка');
  const before=await ink();
  await drag(x-100,y-100,x+110,y+120);
  await page.locator('.laser-trail').waitFor();
  await page.locator('.laser-trail').waitFor({state:'detached'});
  assert.deepEqual(await ink(),before);

  await tool('Перо для рукописного ввода').click();
  await tool('Толщина линии и настройки пера').click();
  await page.getByLabel('Распознавать фигуры при удержании').check();
  await page.keyboard.press('Escape');
  await page.mouse.move(x+210,y-190);await page.mouse.down();
  for (const [dx,dy] of [[350,-190],[350,-110],[210,-110],[210,-190]])await page.mouse.move(x+dx,y+dy,{steps:8});
  await page.waitForTimeout(650);
  await page.mouse.up();
  assert.equal((await ink()).shapes.at(-1).type,'rect');

  const marker=page.getByTitle(/^Маркер \(/);
  await marker.click();await marker.click();
  await page.getByLabel('Плоский наконечник').check();
  await page.getByLabel('Прямая линия',{exact:true}).check();
  await page.keyboard.press('Escape');
  await drag(x+170,y+90,x+260,y+96);
  const final=await ink();
  assert.equal(final.strokes.at(-1).markerTip,'flat');
  assert.equal(final.strokes.at(-1).points.length,2);
  await page.evaluate(async()=>(await import('/src/store/useCanvasStore.ts')).useCanvasStore.getState().flushAllSaves());
  await page.reload();await canvas.waitFor();
  await page.waitForFunction(async()=> (await import('/src/store/useCanvasStore.ts')).useCanvasStore.getState().shapes.length>0);
  const loaded=await ink();
  const sort=items=>items.slice().sort((a,b)=>a.id.localeCompare(b.id));
  assert.deepEqual(sort(loaded.shapes),sort(final.shapes));
  assert.deepEqual(sort(loaded.strokes),sort(final.strokes));
  await page.setViewportSize({width:390,height:844});
  await guide('Циркуль');
  const controls=await page.locator('.guide .draft-actions').boundingBox();
  assert.ok(controls.x>=0 && controls.x+controls.width<=390);
  await tool('Убрать инструмент').tap();
  assert.deepEqual(errors,[]);
  console.log('Drawing tools: ruler, protractor, compass, polygons, handles, rotation, space, laser, recognition, marker, reload and mobile controls passed.');
} finally {
  await browser?.close();
  await server.close();
}
