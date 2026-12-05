// DOM geometry / overflow checks (replacement for vision when API is flaky)
import { spawn } from 'node:child_process';
const CHROME='C:/Program Files/Google/Chrome/Application/chrome.exe', PORT=9354;
const chrome=spawn(CHROME,['--headless=new','--disable-gpu','--no-sandbox','--hide-scrollbars',`--remote-debugging-port=${PORT}`,'--user-data-dir=D:/shujuwajue/.tmp/chrome-geom','--window-size=1680,1250','about:blank'],{stdio:'ignore'});
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function wsUrl(){for(let i=0;i<70;i++){try{const j=await(await fetch(`http://127.0.0.1:${PORT}/json/version`)).json();if(j.webSocketDebuggerUrl)return j.webSocketDebuggerUrl}catch{}await sleep(200)}throw Error('no devtools')}
const ws=new WebSocket(await wsUrl());await new Promise((r,j)=>{ws.onopen=r;ws.onerror=j});
let seq=0;const pend=new Map();
ws.addEventListener('message',e=>{let m;try{m=JSON.parse(e.data)}catch{return}if(m.id&&pend.has(m.id)){const p=pend.get(m.id);pend.delete(m.id);m.error?p.reject(Error(JSON.stringify(m.error))):p.resolve(m.result)}});
const send=(method,params={},sessionId)=>new Promise((resolve,reject)=>{const id=++seq;pend.set(id,{resolve,reject});ws.send(JSON.stringify({id,method,params,sessionId}))});
const {targetId}=await send('Target.createTarget',{url:'about:blank'});const {sessionId}=await send('Target.attachToTarget',{targetId,flatten:true});
const S=(m,p)=>send(m,p,sessionId);await S('Page.enable');await S('Runtime.enable');
await S('Page.navigate',{url:'http://127.0.0.1:8080/index.html'});await sleep(6500);
const ev=async expression=>{const r=await S('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});return r.exceptionDetails?'ERR:'+r.exceptionDetails.text:r.result?.value};
const report=(name,val)=>console.log(name,JSON.stringify(val));

report('viewport/console', await ev(`(()=>{
  const g=document.querySelector('.console-grid').getBoundingClientRect();
  const rc=document.querySelector('.result-card').getBoundingClientRect();
  const list=document.getElementById('region-list').getBoundingClientRect();
  const ex=document.getElementById('explain-canvas').getBoundingClientRect();
  const adv=document.getElementById('threshold-input').getBoundingClientRect();
  return {gridW:Math.round(g.width),resultW:Math.round(rc.width),listH:Math.round(list.height),explainW:Math.round(ex.width),explainH:Math.round(ex.height),thresholdVisible:adv.width>0,overflowX:document.documentElement.scrollWidth-window.innerWidth};
})()`));
await ev("document.querySelector('#nav button[data-view=sim]').click()");await sleep(1000);
report('sim', await ev(`(()=>{
  const b=document.querySelector('label[for=import-file]').getBoundingClientRect();
  const t=document.getElementById('btn-import-template').getBoundingClientRect();
  return {importBtnW:Math.round(b.width),importBtnH:Math.round(b.height),templateVisible:t.width>0,overflowX:document.documentElement.scrollWidth-window.innerWidth};
})()`));
await ev("document.querySelector('#nav button[data-view=eval]').click()");await sleep(4000);
report('eval', await ev(`(()=>{
  const card=[...document.querySelectorAll('.card')].find(c=>c.textContent.includes('定位性能与阈值选择'));
  const img=document.getElementById('img-localization-pr');
  const r=card.getBoundingClientRect();
  return {cardW:Math.round(r.width),rows:document.querySelectorAll('#localization-table tr').length,imgNatural:img.naturalWidth,imgShown:Math.round(img.getBoundingClientRect().width),overflowX:document.documentElement.scrollWidth-window.innerWidth};
})()`));
await ev("document.querySelector('#nav button[data-view=three]').click()");await sleep(1500);
report('three', await ev(`(()=>{
  const box=document.getElementById('c3d-full').getBoundingClientRect();
  const polar=document.getElementById('polar-chart').getBoundingClientRect();
  return {boxW:Math.round(box.width),boxH:Math.round(box.height),polarW:Math.round(polar.width),overflowX:document.documentElement.scrollWidth-window.innerWidth};
})()`));
ws.close();chrome.kill();process.exit(0);