// Flow board verification
import { spawn } from 'node:child_process';
import fs from 'node:fs';
const CHROME='C:/Program Files/Google/Chrome/Application/chrome.exe', PORT=9356;
const chrome=spawn(CHROME,['--headless=new','--disable-gpu','--no-sandbox','--hide-scrollbars',`--remote-debugging-port=${PORT}`,'--user-data-dir=D:/shujuwajue/.tmp/chrome-flow','--window-size=1680,1250','about:blank'],{stdio:'ignore'});
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function wsUrl(){for(let i=0;i<70;i++){try{const j=await(await fetch(`http://127.0.0.1:${PORT}/json/version`)).json();if(j.webSocketDebuggerUrl)return j.webSocketDebuggerUrl}catch{}await sleep(200)}throw Error('no devtools')}
const ws=new WebSocket(await wsUrl());await new Promise((r,j)=>{ws.onopen=r;ws.onerror=j});
let seq=0;const pend=new Map(),errs=[];
ws.addEventListener('message',e=>{let m;try{m=JSON.parse(e.data)}catch{return}
  if(m.id&&pend.has(m.id)){const p=pend.get(m.id);pend.delete(m.id);m.error?p.reject(Error(JSON.stringify(m.error))):p.resolve(m.result)}
  else if(m.method==='Log.entryAdded'&&m.params.entry.level==='error')errs.push(m.params.entry.text)});
const send=(method,params={},sessionId)=>new Promise((resolve,reject)=>{const id=++seq;pend.set(id,{resolve,reject});ws.send(JSON.stringify({id,method,params,sessionId}))});
const {targetId}=await send('Target.createTarget',{url:'about:blank'});const {sessionId}=await send('Target.attachToTarget',{targetId,flatten:true});
const S=(m,p)=>send(m,p,sessionId);await S('Page.enable');await S('Runtime.enable');await S('Log.enable');
await S('Page.navigate',{url:'http://127.0.0.1:8080/index.html#/flow'});await sleep(7000);
const ev=async expression=>{const r=await S('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});return r.exceptionDetails?'ERR:'+r.exceptionDetails.text:r.result?.value};
console.log('nodes:', await ev("document.querySelectorAll('#view-flow .flow-node').length"));
console.log('phases:', await ev("[...document.querySelectorAll('.phase-cards')].map(b=>b.children.length).join('/')"));
console.log('metrics:', await ev("document.querySelectorAll('.flow-metric').length"));
console.log('detail title:', await ev("document.querySelector('#flow-detail h3')?.textContent"));
console.log('canvas px:', await ev(`(()=>{const c=document.getElementById('flow-canvas');if(!c)return 'none';const d=c.getContext('2d').getImageData(0,0,c.width,c.height).data;let n=0;for(let i=0;i<d.length;i+=4){if(d[i]+d[i+1]+d[i+2]>200)n++}return n})()`));
console.log('overflowX:', await ev("document.documentElement.scrollWidth-window.innerWidth"));
console.log('board height:', await ev("Math.round(document.querySelector('.flow-board').getBoundingClientRect().height)"));
// click 异常提取 node (step 4) then check mask overlay note
await ev("document.querySelectorAll('#view-flow .flow-node')[4].click()");await sleep(900);
console.log('after click:', await ev("document.querySelector('#flow-detail h3')?.textContent + ' | ' + document.getElementById('flow-visual-tag').textContent"));
const s=await S('Page.captureScreenshot',{format:'png'});
fs.writeFileSync('D:/shujuwajue/.tmp/flow-board.png',Buffer.from(s.data,'base64'));
console.log('errors:', errs.length?errs.slice(0,3):'none');
ws.close();chrome.kill();process.exit(0);