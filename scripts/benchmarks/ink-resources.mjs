// Windows, disposable production profile. Chrome CPU includes processing injected input.
import { chromium } from 'playwright';
import { preview } from 'vite';
import { cpus, totalmem } from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { setTimeout as sleep } from 'node:timers/promises';
import { writeFile } from 'node:fs/promises';
import assert from 'node:assert/strict';

if (process.platform !== 'win32') throw Error('Windows Get-Process is required');
const run = promisify(execFile);
const seconds = Number(process.env.NOTES_INK_SECONDS || 180);
const idle = Number(process.env.NOTES_IDLE_SECONDS || 30);
const server = await preview({preview:{host:'127.0.0.1',port:0,open:false}});
let browser;
try {
  browser = await chromium.launch({channel:process.env.NOTES_BROWSER_CHANNEL || 'chrome',
    args:['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1']});
  const page = await browser.newPage({viewport:{width:1366,height:768}});
  const root = await browser.newBrowserCDPSession();
  const cdp = await page.context().newCDPSession(page);
  const errors = [];
  page.on('pageerror', e=>errors.push(e.message));
  await page.goto('http://127.0.0.1:'+server.httpServer.address().port);
  const box = await page.locator('.canvas-content').boundingBox();
  await page.getByTitle('Перо для рукописного ввода',{exact:true}).click();
  await page.waitForFunction(()=>!!navigator.serviceWorker.controller);
  const hw = {chrome:browser.version(),cpu:cpus()[0].model,logical:cpus().length,
    memoryMiB:Math.round(totalmem()/1048576),canvas:box,seconds,idle};
  console.log(hw);
  const samples = [], results = [];
  let strokes = 0, events = 0;
  async function sample(phase) {
    const {processInfo} = await root.send('SystemInfo.getProcessInfo');
    const t = performance.now();
    const counts = {strokes,events};
    const heap = await cdp.send('Runtime.getHeapUsage');
    const ids = processInfo.map(p=>Number(p.id)).join(',');
    const {stdout} = await run('powershell.exe',['-NoProfile','-NonInteractive','-Command',
      // A utility process can exit between CDP enumeration and Get-Process.
      // Serialize the surviving samples separately from the lookup pipeline.
      '$rows = @(Get-Process -Id '+ids+' -ErrorAction SilentlyContinue | Select-Object Id,WorkingSet64,PrivateMemorySize64); ConvertTo-Json -InputObject $rows -Compress'],
      {windowsHide:true});
    const rows = JSON.parse(stdout);
    assert.ok(rows.some(row=>processInfo.some(p=>p.type==='renderer' && Number(p.id)===row.Id)), 'Missing renderer sample');
    const procs = processInfo.map(p=>{
      const row = rows.find(r=>r.Id===p.id);
      return {id:p.id,type:p.type,cpu:p.cpuTime,ws:(row?.WorkingSet64||0)/1048576,private:(row?.PrivateMemorySize64||0)/1048576};
    });
    const data = {phase,t,...counts,procs,heap:heap.usedSize/1048576};
    samples.push(data);
    return data;
  }
  async function phase(name,duration,work) {
    const first = await sample(name);
    const start = performance.now();
    const until = start + duration*1000;
    const series = [first];
    const monitor = (async()=>{
      for(let due=start+5000;due<until-500;due+=5000) {
        await sleep(Math.max(0,due-performance.now()));
        series.push(await sample(name));
      }
    })();
    if(work) await work(until);
    else await sleep(duration*1000);
    await monitor;
    const last = await sample(name);
    series.push(last);
    const sum = (s,key,renderer=false)=>s.procs.reduce((n,p)=>n+(!renderer||p.type==='renderer'?p[key]:0),0);
    const cpu = (a,b,renderer=false)=>100000*b.procs.reduce((n,p)=>{
      const prev=a.procs.find(q=>q.id===p.id);
      return n+(prev&&(!renderer||p.type==='renderer')?p.cpu-prev.cpu:0);
    },0)/(b.t-a.t)/hw.logical;
    const mean = values=>values.reduce((a,b)=>a+b)/values.length;
    const mem = series.map(s=>sum(s,'private'));
    const ws = series.map(s=>sum(s,'ws',true));
    const result = {name,elapsed:(last.t-first.t)/1000,strokes:last.strokes-first.strokes,events:last.events-first.events,
      cpu:cpu(first,last),rendererCPU:cpu(first,last,true),peakSampleCPU:Math.max(...series.slice(1).map((s,i)=>cpu(series[i],s))),
      privateMean:mean(mem),privateMax:Math.max(...mem),privateEnd:mem.at(-1),
      rendererWorkingSetMean:mean(ws),rendererWorkingSetMax:Math.max(...ws),jsHeapEnd:last.heap};
    results.push(result);
    console.log(JSON.stringify(result));
  }
  async function draw(until) {
    let next = performance.now();
    const cols = Math.floor((box.width-70)/23), rows = Math.floor((box.height-60)/33);
    const send = async(type,x,y)=>{
      if(next>performance.now()) await sleep(next-performance.now());
      next = Math.max(next+1000/60,performance.now());
      const up=type==='mouseReleased';
      await cdp.send('Input.dispatchMouseEvent',{type,x,y,pointerType:'pen',button:'left',
        buttons:up?0:1,force:up?0:0.55,clickCount:type==='mouseMoved'?0:1});
      events++;
    };
    while(performance.now()<until) {
      const x=box.x+36+23*(strokes%cols);
      const y=box.y+30+33*(Math.floor(strokes/cols)%rows);
      for(let j=0;j<=22;j++) {
        const angle=j/22*Math.PI*2;
        await send(j?'mouseMoved':'mousePressed',x+6*Math.sin(2*angle),y+11*Math.sin(angle));
      }
      await send('mouseReleased',x,y);
      strokes++;
    }
  }
  async function verify() {
    await page.getByRole('button',{name:'Сохранено на устройстве',exact:true}).waitFor();
    const count = await page.evaluate(async()=>{
      const db = await new Promise((ok,bad)=>{const r=indexedDB.open('onenote_clone_db');r.onsuccess=()=>ok(r.result);r.onerror=()=>bad(r.error);});
      const n = await new Promise((ok,bad)=>{const r=db.transaction('strokes').objectStore('strokes').count();r.onsuccess=()=>ok(r.result);r.onerror=()=>bad(r.error);});
      db.close();
      return n;
    });
    assert.equal(count,strokes);
  }
  await sleep(3000);
  await phase('idle',idle);
  for(let i=1;i<=3;i++) await phase('draw-'+i,seconds/3,draw);
  await phase('rest',idle);
  await verify();
  await page.reload();
  await page.locator('.canvas-content').waitFor();
  await verify();
  await sleep(2500);
  await phase('reopened',idle);
  assert.deepEqual(errors,[]);
  console.log('Persisted strokes after reload:',strokes);
  if(process.env.NOTES_RESOURCE_REPORT) await writeFile(process.env.NOTES_RESOURCE_REPORT,JSON.stringify({hw,results,samples},null,2));
} finally {
  await browser?.close();
  await server.close();
}
