// Check the platform demo page standalone
import { spawn } from "node:child_process";
import fs from "node:fs";
const CHROME = "C:/Program Files/Google/Chrome/Application/chrome.exe";
const PORT = 9338;
const chrome = spawn(CHROME, ["--headless=new", "--disable-gpu", "--no-sandbox", "--hide-scrollbars",
  `--remote-debugging-port=${PORT}`, "--user-data-dir=D:/shujuwajue/.tmp/chrome-profile6",
  "--window-size=1200,700", "about:blank"], { stdio: "ignore" });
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
const send = (method, params = {}, sid) => new Promise((r, j) => { const i = ++id; pend.set(i, { r, j }); ws.send(JSON.stringify({ id: i, method, params, sessionId: sid })); });
const { targetId } = await send("Target.createTarget", { url: "about:blank" });
const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
const S = (m, p) => send(m, p, sessionId);
await S("Page.enable"); await S("Runtime.enable"); await S("Log.enable");
await S("Page.navigate", { url: "http://127.0.0.1:8080/platform-package/demo/index.html" });
await sleep(4000);
const ev = async (expr) => (await S("Runtime.evaluate", { expression: expr, returnByValue: true })).result?.value;
console.log("type:", await ev("document.getElementById('w3-type')?.textContent"));
console.log("conf:", await ev("document.getElementById('w3-conf')?.textContent"));
console.log("depth:", await ev("document.getElementById('w3-depth')?.textContent"));
console.log("risk:", await ev("document.getElementById('w3-risk')?.textContent"));
const shot = await S("Page.captureScreenshot", { format: "png" });
fs.writeFileSync("D:/shujuwajue/.tmp/v-package.png", Buffer.from(shot.data, "base64"));
console.log("errors:", errs.length ? errs.slice(0, 4) : "none");
ws.close(); chrome.kill(); process.exit(0);