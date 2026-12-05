// Visual verification for new UI blocks (defensive, full-page screenshots)
import { spawn } from 'node:child_process';
import fs from 'node:fs';
const CHROME='C:/Program Files/Google/Chrome/Application/chrome.exe', PORT=9353;
const chrome=spawn(CHROME,['--headless=new','--disable-gpu','--no-sandbox','--hide-scrollbars',`--remote-debugging-port=${PORT}`,'--user-data-dir=D:/shujuwajue/.tmp/chrome-visual2','--window-size=1680,1250','about:blank'],{stdio:'ignore'});
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function wsUrl(){for(let i=0;i<70;i++){try{const j=await(await fetch(`http://127.0.0.1:${PORT}/json/version`)).json();if(j.webSocketDebuggerUrl)return j.webSocketDebuggerUrl}catch{}await sleep(200)}throw Error('no devtools')}
const ws=new WebSocket(await wsUrl());
await new Promise((r,j)=>{ws.onopen=r;ws.onerror=j});
let seq=0;const pend=new Map(),errs=[];
ws.addEventListener('message',ev=>{
  let m; try{m=JSON.parse(ev.data)}catch{return}
  if(m.id&&pend.has(m.id)){
    const p=pend.get(m.id);pend.delete(m.id);
    if(m.error)p.reject(new Error(JSON.stringify(m.error)));else p.resolve(m.result);
  } else if(m.method==='Log.entryAdded'&&m.params.entry.level==='error'){errs.push(m.params.entry.text)}
});
const send=(method,params={},sessionId)=>new Promise((resolve,reject)=>{const id=++seq;pend.set(id,{resolve,reject});ws.send(JSON.stringify({id,method,params,sessionId}))});
const {targetId}=await send('Target.createTarget',{url:'about:blank'});
const {sessionId}=await send('Target.attachToTarget',{targetId,flatten:true});
const S=(m,p)=>send(m,p,sessionId);
await S('Page.enable');await S('Runtime.enable');await S('Log.enable');
await S('Page.navigate',{url:'http://127.0.0.1:8080/index.html'});
await sleep(6500);
async function ev(expression){
  const r=await S('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});
  if(r.exceptionDetails) return 'ERR:'+r.exceptionDetails.text;
  return r.result?.value;
}
async function shot(name){
  const s=await S('Page.captureScreenshot',{format:'png'});
  fs.writeFileSync(`D:/shujuwajue/.tmp/${name}.png`,Buffer.from(s.data,'base64'));
  console.log('shot',name);
}
try{
  await ev("document.getElementById('btn-predict').click()");await sleep(3500);
  await ev("document.getElementById('btn-explain').click()");await sleep(14000);
  console.log('explain:', await ev(`(()=>{const c=document.getElementById('explain-canvas');if(c.hidden)return 'hidden';const d=c.getContext('2d').getImageData(0,0,c.width,c.height).data;let bright=0;for(let i=0;i<d.length;i+=4){if(d[i]+d[i+1]+d[i+2]>240)bright++}return JSON.stringify({w:c.width,h:c.height,bright})})()`));
  console.log('regions:', await ev("document.querySelectorAll('#region-list .region-item').length"));
  console.log('advance panel:', await ev("!!document.getElementById('threshold-input')"));
  await shot('visual-console');
  await ev("document.querySelector('#nav button[data-view=sim]').click()");await sleep(1200);
  console.log('import panel:', await ev("!!document.getElementById('import-file')"));
  await shot('visual-sim');
  await ev("document.querySelector('#nav button[data-view=eval]').click()");await sleep(4500);
  await ev("window.scrollTo(0, 1150)");await sleep(900);
  await shot('visual-eval');
  console.log('localization rows:', await ev("document.querySelectorAll('#localization-table tr').length"));
  console.log('errors:', errs.length?errs.slice(0,4):'none');
}catch(e){console.error('FAILED',e.message)}
ws.close();chrome.kill();process.exit(0);