// Headless Chrome CDP smoke test: navigate, click 璇嗗埆, capture screenshot, collect console errors.
import { spawn } from "node:child_process";
import fs from "node:fs";

const CHROME = "C:/Program Files/Google/Chrome/Application/chrome.exe";
const PORT = 9333;
const URL = "http://127.0.0.1:8080/index.html";
const OUT = process.argv[2] || "D:/shujuwajue/.tmp/shot-predicted.png";

const chrome = spawn(CHROME, [
  "--headless=new", "--disable-gpu", "--no-sandbox", "--hide-scrollbars",
  `--remote-debugging-port=${PORT}`, "--user-data-dir=D:/shujuwajue/.tmp/chrome-profile",
  "--window-size=1680,1200", "about:blank",
], { stdio: "ignore" });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getWs() {
  for (let i = 0; i < 50; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/json/version`);
      const j = await r.json();
      if (j.webSocketDebuggerUrl) return j.webSocketDebuggerUrl;
    } catch { }
    await sleep(200);
  }
  throw new Error("chrome devtools not ready");
}

const wsUrl = await getWs();
const ws = new WebSocket(wsUrl);
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });

let seq = 0;
const pending = new Map();
const events = [];
ws.onmessage = (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.id && pending.has(msg.id)) {
    const { res, rej } = pending.get(msg.id);
    pending.delete(msg.id);
    msg.error ? rej(new Error(JSON.stringify(msg.error))) : res(msg.result);
  } else if (msg.method) events.push(msg);
};

function send(method, params = {}, sessionId) {
  const id = ++seq;
  return new Promise((res, rej) => {
    pending.set(id, { res, rej });
    ws.send(JSON.stringify({ id, method, params, sessionId }));
  });
}

const { targetId } = await send("Target.createTarget", { url: "about:blank" });
const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
const sendS = (m, p) => send(m, p, sessionId);

await sendS("Page.enable");
await sendS("Network.enable");
await sendS("Network.setCacheDisabled", { cacheDisabled: true });;
await sendS("Runtime.enable");
await sendS("Log.enable");
await sendS("Page.navigate", { url: URL });
await sleep(6000);

const evalJs = async (expr) => {
  const r = await sendS("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true });
  return r.result?.value;
};

const status = await evalJs("document.getElementById('console-status').textContent");
const backend = await evalJs("document.getElementById('model-status').textContent");
console.log("status before:", status, "| backend:", backend);

await evalJs("document.getElementById('btn-predict').click()");
await sleep(6000);

console.log('ort:', await evalJs("typeof window.ort"));
console.log('ortErr:', await evalJs("window.__ORT_ERROR || ''"));
const after = await evalJs("document.getElementById('console-status').textContent");
const type = await evalJs("document.getElementById('r-type').textContent");
const conf = await evalJs("document.getElementById('r-conf').textContent");
const depth = await evalJs("document.getElementById('r-depth').textContent");
const angle = await evalJs("document.getElementById('r-angle').textContent");
console.log("status after:", after);
console.log("prediction:", type, conf, depth, angle);

const shot = await sendS("Page.captureScreenshot", { format: "png" });
fs.writeFileSync(OUT, Buffer.from(shot.data, "base64"));
console.log("screenshot:", OUT, fs.statSync(OUT).size);

const errors = events
  .filter((e) => e.method === "Log.entryAdded" || e.method === "Runtime.exceptionThrown")
  .map((e) => (e.params.entry ? e.params.entry.text : e.params.exceptionDetails?.text))
  .filter(Boolean);
console.log("errors:", errors.length ? errors.slice(0, 8) : "none");

ws.close();
chrome.kill();
process.exit(0);
