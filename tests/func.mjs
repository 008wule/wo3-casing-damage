// Functional test: label-driven generation must still be classified by the model from data.
import { spawn } from "node:child_process";

const CHROME = "C:/Program Files/Google/Chrome/Application/chrome.exe";
const PORT = 9336;
const chrome = spawn(CHROME, ["--headless=new", "--disable-gpu", "--no-sandbox",
  `--remote-debugging-port=${PORT}`, "--user-data-dir=D:/shujuwajue/.tmp/chrome-profile4",
  "--window-size=1400,1000", "about:blank"], { stdio: "ignore" });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function wsUrl() {
  for (let i = 0; i < 60; i++) {
    try { const j = await (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json(); if (j.webSocketDebuggerUrl) return j.webSocketDebuggerUrl; } catch { }
    await sleep(200);
  } throw new Error("no devtools");
}
const ws = new WebSocket(await wsUrl());
await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
let id = 0; const pend = new Map();
ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { const p = pend.get(m.id); pend.delete(m.id); m.error ? p.j(new Error(JSON.stringify(m.error))) : p.r(m.result); } };
const send = (method, params = {}, sid) => new Promise((r, j) => { const i = ++id; pend.set(i, { r, j }); ws.send(JSON.stringify({ id: i, method, params, sessionId: sid })); });
const { targetId } = await send("Target.createTarget", { url: "about:blank" });
const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
const S = (m, p) => send(m, p, sessionId);
await S("Page.enable"); await S("Runtime.enable");
await S("Page.navigate", { url: "http://127.0.0.1:8080/index.html" });
await sleep(6000);
const ev = async (expr) => (await S("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true })).result?.value;

async function setLabel(label) {
  await ev(`(() => {
    const sel = document.querySelector('#console-form [data-key=label]');
    sel.value = ${JSON.stringify(label)};
    sel.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await sleep(900);
}

for (const label of ["Normal", "Corrosion", "Deformation", "Crack"]) {
  await setLabel(label);
  const generated = await ev("window.__WO3.state.sample.meta.label");
  await ev("document.getElementById('btn-predict').click()");
  await sleep(2500);
  const predicted = await ev("document.getElementById('r-type').textContent");
  const conf = await ev("document.getElementById('r-conf').textContent");
  const status = await ev("document.getElementById('console-status').textContent");
  console.log(`${label.padEnd(12)} generated=${generated.padEnd(12)} predicted=${predicted.padEnd(8)} conf=${conf.padEnd(8)} ${status}`);
}
ws.close(); chrome.kill(); process.exit(0);