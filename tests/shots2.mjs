// Scrolled eval + 3D polar screenshots
import { spawn } from "node:child_process";
import fs from "node:fs";
const CHROME = "C:/Program Files/Google/Chrome/Application/chrome.exe";
const PORT = 9346;
const chrome = spawn(CHROME, ["--headless=new", "--disable-gpu", "--no-sandbox", "--hide-scrollbars",
  `--remote-debugging-port=${PORT}`, "--user-data-dir=D:/shujuwajue/.tmp/chrome-profileB",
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
let id = 0; const pend = new Map();
ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { const p = pend.get(m.id); pend.delete(m.id); m.error ? p.j(new Error(JSON.stringify(m.error))) : p.r(m.result); } };
const send = (m, p = {}, sid) => new Promise((r, j) => { const i = ++id; pend.set(i, { r, j }); ws.send(JSON.stringify({ id: i, method: m, params: p, sessionId: sid })); });
const { targetId } = await send("Target.createTarget", { url: "about:blank" });
const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
const S = (m, p) => send(m, p, sessionId);
await S("Page.enable"); await S("Runtime.enable");
await S("Page.navigate", { url: "http://127.0.0.1:8080/index.html" });
await sleep(6500);
const ev = async (expr) => (await S("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true })).result?.value;

await ev("document.querySelector('#nav button[data-view=eval]').click()");
await sleep(3500);
await ev("window.scrollTo(0, 760)");
await sleep(1200);
const s1 = await S("Page.captureScreenshot", { format: "png" });
fs.writeFileSync("D:/shujuwajue/.tmp/v-eval-scrolled.png", Buffer.from(s1.data, "base64"));
console.log("eval scrolled saved");

await ev("document.querySelector('#nav button[data-view=three]').click()");
await sleep(2500);
const rect = JSON.parse(await ev("JSON.stringify(document.querySelector('.polar-box').getBoundingClientRect())"));
const s2 = await S("Page.captureScreenshot", { format: "png", clip: { x: rect.x, y: rect.y, width: rect.width, height: rect.height, scale: 1 } });
fs.writeFileSync("D:/shujuwajue/.tmp/v-polar.png", Buffer.from(s2.data, "base64"));
console.log("polar crop saved", rect.width, rect.height);
ws.close(); chrome.kill(); process.exit(0);