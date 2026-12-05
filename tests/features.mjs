// Verify zoom, baseline table, case images, polar chart
import { spawn } from "node:child_process";
import fs from "node:fs";
const CHROME = "C:/Program Files/Google/Chrome/Application/chrome.exe";
const PORT = 9345;
const chrome = spawn(CHROME, ["--headless=new", "--disable-gpu", "--no-sandbox", "--hide-scrollbars",
  `--remote-debugging-port=${PORT}`, "--user-data-dir=D:/shujuwajue/.tmp/chrome-profileA",
  "--window-size=1680,1250", "about:blank"], { stdio: "ignore" });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function wsUrl() {
  for (let i = 0; i < 60; i++) {
    try { const j = await (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json(); if (j.webSocketDebuggerUrl) return j.webSocketDebuggerUrl; } catch { }
    await sleep(200);
  } throw new Error("no devtools");
}
const ws = new WebSocket(await wsUrl());
await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
let id = 0; const pend = new Map(); const errs = [];
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pend.has(m.id)) { const p = pend.get(m.id); pend.delete(m.id); m.error ? p.j(new Error(JSON.stringify(m.error))) : p.r(m.result); }
  else if (m.method === "Log.entryAdded" && m.params.entry.level === "error") errs.push(m.params.entry.text);
};
const send = (m, p = {}, sid) => new Promise((r, j) => { const i = ++id; pend.set(i, { r, j }); ws.send(JSON.stringify({ id: i, method: m, params: p, sessionId: sid })); });
const { targetId } = await send("Target.createTarget", { url: "about:blank" });
const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
const S = (m, p) => send(m, p, sessionId);
await S("Page.enable"); await S("Runtime.enable"); await S("Log.enable");
await S("Page.navigate", { url: "http://127.0.0.1:8080/index.html" });
await sleep(6500);
const ev = async (expr) => (await S("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true })).result?.value;

await ev("document.getElementById('btn-predict').click()");
await sleep(3000);
await ev("document.getElementById('btn-zoom-region').click()");
await sleep(1200);
console.log("view after zoom:", await ev("JSON.stringify(window.__WO3.state.view)"));
const shot = await S("Page.captureScreenshot", { format: "png" });
fs.writeFileSync("D:/shujuwajue/.tmp/v-zoom.png", Buffer.from(shot.data, "base64"));

await ev("document.querySelector('#nav button[data-view=eval]').click()");
await sleep(3500);
console.log("baseline rows:", await ev("document.querySelectorAll('#baseline-table tbody tr').length"));
console.log("baseline text:", await ev("document.getElementById('baseline-table').innerText.split('\\n').slice(0,4).join(' | ')"));
console.log("case img widths:", await ev("[document.getElementById('img-case-correct').naturalWidth, document.getElementById('img-case-error').naturalWidth].join(',')"));
console.log("case note:", await ev("document.getElementById('case-error-note').textContent.slice(0,60)"));
const shot2 = await S("Page.captureScreenshot", { format: "png" });
fs.writeFileSync("D:/shujuwajue/.tmp/v-eval2.png", Buffer.from(shot2.data, "base64"));

await ev("document.querySelector('#nav button[data-view=three]').click()");
await sleep(2500);
console.log("polar canvas:", await ev("document.querySelectorAll('#polar-chart canvas').length"));
const shot3 = await S("Page.captureScreenshot", { format: "png" });
fs.writeFileSync("D:/shujuwajue/.tmp/v-three2.png", Buffer.from(shot3.data, "base64"));

console.log("errors:", errs.length ? errs.slice(0, 4) : "none");
ws.close(); chrome.kill(); process.exit(0);