// Regression tests for parameter propagation, localization UI, import, explainability, 3D and report capture.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
const CHROME='C:/Program Files/Google/Chrome/Application/chrome.exe', PORT=9350;
const chrome=spawn(CHROME,['--headless=new','--disable-gpu','--no-sandbox','--hide-scrollbars',`--remote-debugging-port=${PORT}`,'--user-data-dir=D:/shujuwajue/.tmp/chrome-upgrades','--window-size=1680,1250','about:blank'],{stdio:'ignore'});
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function wsUrl(){for(let i=0;i<70;i++){try{const j=await(await fetch(`http://127.0.0.1:${PORT}/json/version`)).json();if(j.webSocketDebuggerUrl)return j.webSocketDebuggerUrl}catch{}await sleep(200)}throw Error('no devtools')}
const ws=new WebSocket(await wsUrl());await new Promise((r,j)=>{ws.onopen=r;ws.onerror=j});
let seq=0;const pending=new Map(),errors=[];
ws.onmessage=e=>{const m=JSON.parse(e.data);if(m.id&&pending.has(m.id)){const p=pending.get(m.id);pending.delete(m.id);m.error?p.j(Error(JSON.stringify(m.error))):p.r(m.result)}else if(m.method==='Log.entryAdded'&&m.params.entry.level==='error')errors.push(m.params.entry.text)};
const send=(method,params={},sessionId)=>new Promise((r,j)=>{const id=++seq;pending.set(id,{r,j});ws.send(JSON.stringify({id,method,params,sessionId}))});
const {targetId}=await send('Target.createTarget',{url:'about:blank'});const {sessionId}=await send('Target.attachToTarget',{targetId,flatten:true});
const S=(m,p)=>send(m,p,sessionId);await S('Page.enable');await S('Runtime.enable');await S('Log.enable');
await S('Page.navigate',{url:'http://127.0.0.1:8080/index.html'});await sleep(6500);
const ev=async expression=>(await S('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true})).result?.value;
const shot=async name=>{const s=await S('Page.captureScreenshot',{format:'png'});fs.writeFileSync(`D:/shujuwajue/.tmp/${name}.png`,Buffer.from(s.data,'base64'))};
const assert=(ok,msg)=>{if(!ok)throw Error(msg);console.log('PASS',msg)};

assert((await ev("document.getElementById('model-status').textContent")).includes('已校验'),'模型 SHA256 已校验');
await ev("document.getElementById('btn-predict').click()");await sleep(3500);
const before=await ev("({type:document.getElementById('r-type').textContent,regions:window.__WO3.state.loc.regions.length,logits:window.__WO3.state.prediction.logits})");
const captures=await ev("window.__WO3.captureImages().map(x=>x.length)");
assert(captures[1]>20000,`报告三维截图非空（dataURL ${captures[1]} 字符）`);

await ev("(()=>{const x=document.getElementById('threshold-input');x.value=2;x.dispatchEvent(new Event('input',{bubbles:true}))})()");await sleep(500);
const low=await ev("window.__WO3.state.loc.regions.length");
await ev("(()=>{const x=document.getElementById('threshold-input');x.value=8;x.dispatchEvent(new Event('input',{bubbles:true}))})()");await sleep(500);
const high=await ev("window.__WO3.state.loc.regions.length");
assert(low>=high,`阈值交互更新区域数（2.0:${low} → 8.0:${high}）`);
assert((await ev("document.getElementById('r-type').textContent"))===before.type,'调整阈值不重新分类');
await ev("(()=>{const x=document.getElementById('threshold-input');x.value=4;x.dispatchEvent(new Event('input',{bubbles:true}))})()");await sleep(500);
const regionCount=await ev("window.__WO3.state.loc.regions.length");
if(regionCount>1){await ev("document.querySelector('[data-region=\"1\"]').click()");await sleep(500);assert((await ev("window.__WO3.state.regionIndex"))===1,'多区域列表可选择');}
await ev("document.getElementById('btn-explain').click()");await sleep(12000);
assert((await ev("document.getElementById('explain-note').textContent")).includes('65 次真实推理'),'遮挡敏感性执行65次真实推理');
assert(await ev("!document.getElementById('explain-canvas').hidden"),'解释热力图已显示');
await shot('upgrade-console');

const csv=['depth_m,angle_deg,dr_inner_mm,dt_wall_mm'];for(let i=0;i<8;i++)for(let j=0;j<8;j++)csv.push(`${1514+i*1.5},${j*45},${i===4&&j===4?1:0},${i===4&&j===4?-2:0}`);
await ev(`(()=>{const f=new File([${JSON.stringify(csv.join('\n'))}], 'import-test.csv',{type:'text/csv'});const d=new DataTransfer();d.items.add(f);const el=document.getElementById('import-file');el.files=d.files;el.dispatchEvent(new Event('change',{bubbles:true}))})()`);await sleep(1500);
assert((await ev("window.__WO3.state.sample.meta.source"))==='import','CSV 数据导入成功');
assert((await ev("window.__WO3.state.sample.meta.label"))===null,'导入数据不携带模拟真值');
await ev("document.getElementById('btn-predict').click()");await sleep(2500);
assert((await ev("document.getElementById('console-status').textContent")).includes('后端'),'导入数据可完成真实识别');

await ev("document.querySelector('#nav button[data-view=three]').click()");await sleep(2000);
const tri0=await ev("window.__WO3.views.full3d.mesh.geometry.index.count");
await ev("document.getElementById('btn-cutaway').click()");await sleep(1000);
const tri1=await ev("window.__WO3.views.full3d.mesh.geometry.index.count");
assert(tri1<tri0,`三维剖切减少外表面面片（${tri0}→${tri1}）`);
await ev("window.__WO3.views.full3d.opts.onSelect({row:20,col:32,angle:90})");await sleep(500);
assert((await ev("window.__WO3.state.selectedRow"))===20,'三维点选可同步二维深度');
await shot('upgrade-three');
await ev("document.querySelector('#nav button[data-view=background]').click()");await sleep(400);
assert(!(await ev("window.__WO3.views.full3d._visible")),'离开三维页面后暂停渲染');

await ev("document.querySelector('#nav button[data-view=eval]').click()");await sleep(4000);
assert((await ev("document.querySelectorAll('#localization-table tr').length"))>=6,'实验页显示定位评价指标');
await shot('upgrade-eval');
console.log('console errors:',errors.length?errors.slice(0,5):'none');
ws.close();chrome.kill();process.exit(0);