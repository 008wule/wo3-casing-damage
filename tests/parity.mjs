// Browser ONNX parity test against Python golden logits/probs
import { spawn } from "node:child_process";
import fs from "node:fs";

const CHROME = "C:/Program Files/Google/Chrome/Application/chrome.exe";
const PORT = 9335;
const chrome = spawn(CHROME, [
  "--headless=new", "--disable-gpu", "--no-sandbox",
  `--remote-debugging-port=${PORT}`, "--user-data-dir=D:/shujuwajue/.tmp/chrome-profile3",
  "--window-size=1280,900", "about:blank",
], { stdio: "ignore" });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function wsUrl() {
  for (let i = 0; i < 60; i++) {
    try { const j = await (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json(); if (j.webSocketDebuggerUrl) return j.webSocketDebuggerUrl; } catch { }
    await sleep(200);
  }
  throw new Error("no devtools");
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

const golden = JSON.parse(fs.readFileSync("D:/shujuwajue/models/onnx_parity.json", "utf8")).golden[0];
const res = await ev(`(async () => {
  const b64 = ${JSON.stringify(golden.input_b64)};
  const bin = atob(b64); const bytes = new Uint8Array(bin.length);
  for (let i=0;i<bin.length;i++) bytes[i]=bin.charCodeAt(i);
  const input = new Float32Array(bytes.buffer);
  const p = await window.__WO3.inf.predict(input);
  return { backend: p.backend, logits: p.logits, probs: p.probs };
})()`);
const expected = golden.probs;
const diff = Math.max(...res.probs.map((v, i) => Math.abs(v - expected[i])));
const cls = (a) => a.indexOf(Math.max(...a));
console.log("backend:", res.backend);
console.log("browser probs:", res.probs.map((v) => v.toFixed(6)).join(", "));
console.log("python  probs:", expected.map((v) => v.toFixed(6)).join(", "));
console.log("max prob diff:", diff.toExponential(3), "| class match:", cls(res.probs) === cls(expected));
console.log("parity pass:", diff < 2e-4 && cls(res.probs) === cls(expected));
ws.close(); chrome.kill(); process.exit(0);