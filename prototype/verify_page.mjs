// Headless page verifier: isolated Chrome profile, CDP over Node's built-in WebSocket.
// usage: node verify_page.mjs <html path | http URL> <steps.mjs | steps.json> <out prefix>
// steps (an .mjs default-exporting the array, or a JSON array for quick probes):
//   {eval, label, expect} | {shot: "name", w: 1440, h: 900} | {wait: ms}
//   | {until, timeout: ms}   (until: re-evaluates every second; survives page reloads)
//   | {hover}                (returns {x, y} viewport px; real pointer move via Input.dispatchMouseEvent)
//   | {drag, moves: 12}      (returns {from: {x, y}, to: {x, y}}; left button pressed at from, moved in steps, released at to)
//   | {wheel, times: 1}      (returns {x, y, deltaY}; that many native wheel steps at the point)
//   | {tap: "selector"}      (native touch start/end on a visible, enabled element)
//   | {key: "Enter"|"Tab"|"Escape", shift: false} (native keyboard input)
// eval / until / hover / drag / wheel are functions or JS source strings. Functions run IN THE PAGE as `(${fn})()`,
// so they cannot close over anything in the steps module.
import { spawn } from "node:child_process";
import { readFileSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { pathToFileURL } from "node:url";

const [, , htmlPath, stepsPath, outPrefix] = process.argv;
const CODE = ["eval", "until", "hover", "drag", "wheel"];
const rawSteps = stepsPath.endsWith(".mjs")
  ? (await import(pathToFileURL(stepsPath).href)).default
  : JSON.parse(readFileSync(stepsPath, "utf8"));
const steps = rawSteps.map(s => Object.fromEntries(Object.entries(s).map(([k, v]) =>
  [k, CODE.includes(k) && typeof v === "function" ? `(${v.toString()})()` : v])));
const port = 9300 + Math.floor(Math.random() * 500);
const profile = (process.env.TMPDIR || ".") + "/chrome-verify-" + port;
mkdirSync(profile, { recursive: true });
const chrome = spawn("C:/Program Files/Google/Chrome/Application/chrome.exe", [
  "--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
  "--user-data-dir=" + profile, "--remote-debugging-port=" + port, "--window-size=1440,900", "about:blank"
], { stdio: "ignore" });
const sleep = ms => new Promise(r => setTimeout(r, ms));
let target;
for (let i = 0; i < 60 && !target; i++) {
  await sleep(250);
  try {
    const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    target = list.find(t => t.type === "page");
  } catch {}
}
if (!target) { console.log("FAIL no CDP target"); chrome.kill(); process.exit(2); }
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise(r => ws.addEventListener("open", r, { once: true }));
let id = 0;
const pending = new Map();
const logs = [];
let cur = "load";
ws.addEventListener("message", ev => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); return; }
  if (m.method === "Runtime.exceptionThrown") {
    const d = m.params.exceptionDetails;
    logs.push("[" + cur + "] EXCEPTION " + ((d.exception && d.exception.description) || d.text).split("\n").slice(0, 3).join(" | ") + " @" + d.lineNumber + ":" + d.columnNumber);
  }
  if (m.method === "Runtime.consoleAPICalled" && ["error", "warning", "assert"].includes(m.params.type)) {
    logs.push("[" + cur + "] CONSOLE." + m.params.type + " " + m.params.args.map(a => a.value ?? a.description ?? "").join(" ").slice(0, 400));
  }
  if (m.method === "Log.entryAdded" && m.params.entry.level === "error") logs.push("[" + cur + "] LOG " + m.params.entry.text.slice(0, 300));
});
const send = (method, params = {}) => new Promise(r => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
let fails = 0;
try {
await send("Runtime.enable");
await send("Log.enable");
await send("Page.enable");
await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
await send("Page.navigate", { url: /^https?:\/\//.test(htmlPath) ? htmlPath : pathToFileURL(htmlPath).href });
await sleep(2500);
for (const s of steps) {
  cur = s.label || s.shot || "wait";
  if (s.wait) { await sleep(s.wait); continue; }
  if (s.until) {
    const t0 = Date.now();
    let val, ok = false;
    while (Date.now() - t0 < (s.timeout || 60000)) {
      const r = await send("Runtime.evaluate", { expression: s.until, returnByValue: true });
      val = r.result && r.result.result ? r.result.result.value : undefined;
      if (!(r.result && r.result.exceptionDetails) && val) { ok = true; break; }
      await sleep(1000);
    }
    if (!ok) fails++;
    console.log((ok ? "OK   " : "FAIL ") + (s.label || s.until.slice(0, 60)) + " => " + JSON.stringify(val) + " after " + Math.round((Date.now() - t0) / 1000) + "s");
    continue;
  }
  if (s.key) {
    const vk = { Enter: 13, Tab: 9, Escape: 27, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40 }[s.key];
    if (!vk) throw new Error("Unsupported verification key: " + s.key);
    const text = s.key === "Enter" ? "\r" : "";
    const down = await send("Input.dispatchKeyEvent", { type: text ? "keyDown" : "rawKeyDown", key: s.key, code: s.key, windowsVirtualKeyCode: vk, modifiers: (s.shift ? 8 : 0) | (s.ctrl ? 2 : 0) | (s.alt ? 1 : 0) | (s.meta ? 4 : 0), text, unmodifiedText: text });
    const up = await send("Input.dispatchKeyEvent", { type: "keyUp", key: s.key, code: s.key, windowsVirtualKeyCode: vk, modifiers: 0 });
    const ok = !down.error && !up.error;
    if (!ok) fails++;
    await sleep(50);
    console.log((ok ? "OK   " : "FAIL ") + (s.label || "native " + s.key) + " => " + ok);
    continue;
  }
  if (s.tap) {
    const expression = `(async()=>{await document.fonts.ready;const b=document.querySelector(${JSON.stringify(s.tap)});if(!b||b.disabled)return null;b.scrollIntoView({block:'center'});const r=b.getBoundingClientRect();return r.width>0&&r.height>0?{x:r.left+r.width/2,y:r.top+r.height/2}:null})()`;
    const r = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    const p = r.result && r.result.result ? r.result.result.value : null;
    let ok = !r.error && !(r.result && r.result.exceptionDetails) && p && Number.isFinite(p.x) && Number.isFinite(p.y);
    if (ok) {
      const enabled = await send("Emulation.setTouchEmulationEnabled", { enabled: true });
      const start = await send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ ...p, radiusX: 1, radiusY: 1, force: 1, id: 0 }] });
      const end = await send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      ok = !enabled.error && !start.error && !end.error;
    }
    if (!ok) fails++;
    console.log((ok ? "OK   " : "FAIL ") + (s.label || "native touch") + " => " + !!ok);
    continue;
  }
  if (s.hover) {
    const r = await send("Runtime.evaluate", { expression: s.hover, returnByValue: true, awaitPromise: true });
    const ex = r.result && r.result.exceptionDetails;
    const p = r.result && r.result.result ? r.result.result.value : undefined;
    const ok = !ex && p && Number.isFinite(p.x) && Number.isFinite(p.y);
    if (!ok) { fails++; console.log("FAIL " + (s.label || "hover") + " => bad point " + (ex ? "THROW " + (ex.exception && ex.exception.description || ex.text) : JSON.stringify(p)).slice(0, 400)); continue; }
    await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: Math.round(p.x), y: Math.round(p.y) });
    await sleep(s.after || 300);
    console.log("HOVER " + (s.label || "") + " @ " + Math.round(p.x) + "," + Math.round(p.y));
    continue;
  }
  if (s.drag || s.wheel) {
    const kind = s.drag ? "drag" : "wheel";
    const r = await send("Runtime.evaluate", { expression: s.drag || s.wheel, returnByValue: true, awaitPromise: true });
    const ex = r.result && r.result.exceptionDetails;
    const p = r.result && r.result.result ? r.result.result.value : undefined;
    const nums = !p ? [NaN] : s.drag ? [p.from && p.from.x, p.from && p.from.y, p.to && p.to.x, p.to && p.to.y] : [p.x, p.y, p.deltaY];
    if (ex || !nums.every(Number.isFinite)) { fails++; console.log("FAIL " + (s.label || kind) + " => bad point " + (ex ? "THROW " + (ex.exception && ex.exception.description || ex.text) : JSON.stringify(p)).slice(0, 400)); continue; }
    const mouse = (type, x, y, more) => send("Input.dispatchMouseEvent", Object.assign({ type, x: Math.round(x), y: Math.round(y) }, more));
    if (s.drag) {
      const n = s.moves || 12;
      await mouse("mouseMoved", p.from.x, p.from.y);
      await mouse("mousePressed", p.from.x, p.from.y, { button: "left", buttons: 1, clickCount: 1 });
      for (let i = 1; i <= n; i++) {
        await mouse("mouseMoved", p.from.x + (p.to.x - p.from.x) * i / n, p.from.y + (p.to.y - p.from.y) * i / n, { button: "left", buttons: 1 });
        await sleep(20);
      }
      await mouse("mouseReleased", p.to.x, p.to.y, { button: "left", buttons: 0, clickCount: 1 });
      console.log("DRAG " + (s.label || "") + " @ " + Math.round(p.from.x) + "," + Math.round(p.from.y) + " -> " + Math.round(p.to.x) + "," + Math.round(p.to.y));
    } else {
      await mouse("mouseMoved", p.x, p.y);
      for (let i = 0; i < (s.times || 1); i++) {
        await mouse("mouseWheel", p.x, p.y, { deltaX: 0, deltaY: p.deltaY });
        await sleep(20);
      }
      console.log("WHEEL " + (s.label || "") + " @ " + Math.round(p.x) + "," + Math.round(p.y) + " x" + (s.times || 1) + " deltaY " + p.deltaY);
    }
    await sleep(s.after || 800);
    continue;
  }
  if (s.shot) {
    await send("Emulation.setDeviceMetricsOverride", { width: s.w || 1440, height: s.h || 900, deviceScaleFactor: 1, mobile: !!s.mobile });
    await sleep(s.settle || 900);
    const r = await send("Page.captureScreenshot", { format: "png" });
    const f = outPrefix + "-" + s.shot + ".png";
    writeFileSync(f, Buffer.from(r.result.data, "base64"));
    console.log("SHOT", f);
    continue;
  }
  const r = await send("Runtime.evaluate", { expression: s.eval, returnByValue: true, awaitPromise: true });
  const ex = r.result && r.result.exceptionDetails;
  const val = r.result && r.result.result ? r.result.result.value : undefined;
  const ok = !ex && (s.expect === undefined || JSON.stringify(val) === JSON.stringify(s.expect)) && (!s.truthy || !!val);
  if (!ok) fails++;
  if (s.dump && val !== undefined) { writeFileSync(outPrefix + "-" + s.dump + ".json", JSON.stringify(val)); console.log("DUMP", outPrefix + "-" + s.dump + ".json"); }
  console.log((ok ? "OK   " : "FAIL ") + (s.label || s.eval.slice(0, 60)) + " => " +
    (ex ? "THROW " + (ex.exception && ex.exception.description || ex.text) : s.dump ? "(dumped)" : JSON.stringify(val)).slice(0, 900));
  if (s.after) await sleep(s.after);
}
console.log("--- page errors:", logs.length);
logs.forEach(l => console.log(l));
} finally {
ws.close();
chrome.kill();
await sleep(500);
try { rmSync(profile, { recursive: true, force: true }); } catch {}
}
process.exit(fails || logs.some(l => l.includes("EXCEPTION")) ? 1 : 0);
