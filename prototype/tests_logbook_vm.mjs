// Unit tests for the shared logbook frontend (shared/logbook.js and its consumers), run with
// Node's built-in test runner + vm — no browser, no network:
//   node --test tests_logbook_vm.mjs
// The page scripts are classic scripts sharing one scope (build.py inlines them in order), so we
// load the same sources into one vm context with localStorage/fetch stubs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const HERE = dirname(fileURLToPath(import.meta.url));
const src = f => readFileSync(join(HERE, f), "utf8");

const LS_EVENTS = "constellation.events.v1";
const LS_PENDING = "constellation.events.pending.v1";
const LS_MIGRATED = "constellation.events.migrated.v1";

function makeCtx({ storage = new Map(), fetchImpl, central = false } = {}) {
  const calls = [];
  const fetch = fetchImpl || (async () => { throw new TypeError("network down"); });
  const ctx = {
    localStorage: {
      getItem: k => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: k => storage.delete(k),
      clear: () => storage.clear(),
    },
    fetch: (url, opts) => { calls.push({ url, opts }); return fetch(url, opts); },
    fetchCalls: calls,
    location: { protocol: "file:", pathname: "/constellation-review.html" },
    window: { addEventListener() {} },
    console, Date, JSON, Math, Promise,
  };
  if (central) ctx.window.CONSTELLATION_LOGBOOK_API = true;
  vm.createContext(ctx);
  vm.runInContext(src("shared/core.js"), ctx, { filename: "core.js" });
  vm.runInContext(src("shared/logbook.js"), ctx, { filename: "logbook.js" });
  return ctx;
}

// collectPayload reads form fields by id; a fake root stands in for the DOM.
function fakeRoot(values = {}, extras = {}) {
  return {
    querySelector: sel => (sel in values ? { value: values[sel] } : { value: "" }),
    querySelectorAll: () => [],
  };
}

// vm-realm objects fail deepStrictEqual on prototype identity; round-trip through JSON.
const plain = x => JSON.parse(JSON.stringify(x));
const boot = ctx => vm.runInContext("initializeLogbook()", ctx);

// ---------------------------------------------------------------- helpers

test("eventIsConfirmed: legacy events without status count as confirmed", () => {
  const ctx = makeCtx();
  assert.equal(ctx.eventIsConfirmed({ kind: "note", payload: {} }), true);
  assert.equal(ctx.eventIsConfirmed({ status: "confirmed" }), true);
  assert.equal(ctx.eventIsConfirmed({ status: "inferred" }), false);
  assert.equal(ctx.eventIsConfirmed(null), false);
  assert.equal(ctx.eventIsConfirmed({source:'assistant'}), false, 'missing draft status is not confirmation');
});

test("normalizeSource: legacy web maps to manual", () => {
  const ctx = makeCtx();
  assert.equal(ctx.normalizeSource("web"), "manual");
  assert.equal(ctx.normalizeSource("manual"), "manual");
  assert.equal(ctx.normalizeSource("assistant"), "assistant");
  assert.equal(ctx.normalizeSource("garmin"), "garmin");
  assert.equal(ctx.normalizeSource(undefined), "manual");
});

test("numGuard: blank/NaN numerics become null, never zero", () => {
  const ctx = makeCtx();
  assert.equal(ctx.numGuard(""), null);
  assert.equal(ctx.numGuard(null), null);
  assert.equal(ctx.numGuard(undefined), null);
  assert.equal(ctx.numGuard("abc"), null);
  assert.equal(ctx.numGuard(NaN), null);
  assert.equal(ctx.numGuard("50"), 50);
  assert.equal(ctx.numGuard(50), 50);
  assert.equal(ctx.numGuard("3.5"), 3.5);
});

// ---------------------------------------------------------------- payloads

test("symptom payload: nothing selected -> empty changes, no preselected severity", () => {
  const ctx = makeCtx();
  ctx.resetLogForm("symptom");
  const p = plain(ctx.collectPayload("symptom", fakeRoot({ "#fnotes": "" })));
  assert.deepEqual(p, { changes: {}, notes: "" });
  assert.equal(ctx.hasEventContent(p, {}), false);
});

test("symptom payload: area overall + regions + gi presence chips", () => {
  const ctx = makeCtx();
  ctx.resetLogForm("symptom");
  const lf = ctx.logbookForm();
  lf.symptom.changes.spasticity = { overall: "worse", regions: { legs_feet: "worse", hands_arms: "better" } };
  lf.symptom.changes.energy = { overall: "better" };
  lf.symptom.symptoms = ["bloating", "nausea"];
  const p = plain(ctx.collectPayload("symptom", fakeRoot({ "#fnotes": "hot afternoon" })));
  assert.deepEqual(p, {
    changes: {
      spasticity: { overall: "worse", regions: { legs_feet: "worse", hands_arms: "better" } },
      energy: { overall: "better" },
    },
    symptoms: ["bloating", "nausea"],
    notes: "hot afternoon",
  });
  assert.equal(ctx.hasEventContent(p, {}), true);
});

test("symptom payload: a region-only area omits overall", () => {
  const ctx = makeCtx();
  ctx.resetLogForm("symptom");
  ctx.logbookForm().symptom.changes.numbness = { regions: { trunk_back: "worse" } };
  const p = plain(ctx.collectPayload("symptom", fakeRoot({})));
  assert.deepEqual(p.changes, { numbness: { regions: { trunk_back: "worse" } } });
});

test("gi_symptom payload: presence chips + optional bristol (no default)", () => {
  const ctx = makeCtx();
  ctx.resetLogForm("gi_symptom");
  const lf = ctx.logbookForm();
  lf.gi.symptoms = ["reflux"];
  let p = plain(ctx.collectPayload("gi_symptom", fakeRoot({ "#fnotes": "" })));
  assert.deepEqual(p, { symptoms: ["reflux"], notes: "" });
  lf.gi.bristol = 6;
  p = plain(ctx.collectPayload("gi_symptom", fakeRoot({ "#fnotes": "after dinner" })));
  assert.deepEqual(p, { symptoms: ["reflux"], bristol: 6, notes: "after dinner" });
  assert.equal(ctx.hasEventContent(p, {}), true);
});

test("gi_symptom with nothing ticked has no content", () => {
  const ctx = makeCtx();
  ctx.resetLogForm("gi_symptom");
  const p = plain(ctx.collectPayload("gi_symptom", fakeRoot({ "#fnotes": "" })));
  assert.equal(ctx.hasEventContent(p, {}), false);
});

test("hydration/caffeine/environment: blank numeric input stays null, not 0", () => {
  const ctx = makeCtx();
  assert.deepEqual(plain(ctx.collectPayload("hydration", fakeRoot({ "#ml": "", "#hkind": "water" }))), { ml: null, kind: "water" });
  assert.deepEqual(plain(ctx.collectPayload("hydration", fakeRoot({ "#ml": "300", "#hkind": "electrolyte" }))), { ml: 300, kind: "electrolyte" });
  assert.deepEqual(plain(ctx.collectPayload("caffeine", fakeRoot({ "#mg": "", "#csource": "tea" }))), { mg: null, source: "tea" });
  assert.deepEqual(plain(ctx.collectPayload("environment", fakeRoot({ "#tempc": "", "#humid": "" }))), { temp_c: null, humidity: null, notes: "" });
  assert.deepEqual(plain(ctx.collectPayload("environment", fakeRoot({ "#tempc": "72.5", "#humid": "48" }))), { temp_c: 22.5, humidity: 48, notes: "" });
});

test("environment edit: the form shows °F, and an untouched re-save keeps the stored °C exactly", () => {
  const ctx = makeCtx();
  const stored = { id: "e1", kind: "environment", ts_local: "2026-07-01T09:00", local_date: "2026-07-01",
    source: "manual", revision: 1, payload: { temp_c: 21.37, humidity: 40 } };
  vm.runInContext(`events.push(${JSON.stringify(stored)})`, ctx);
  ctx.startEditEvent("e1");
  assert.equal(ctx.logbookForm().values.tempc, "70.5");
  assert.equal(ctx.collectPayload("environment", fakeRoot({ "#tempc": "70.5" })).temp_c, 21.37);
  assert.equal(ctx.collectPayload("environment", fakeRoot({ "#tempc": "71" })).temp_c, 21.67);
});

test("legacy bowel form still collects bristol/ease/complete", () => {
  const ctx = makeCtx();
  ctx.resetLogForm("bowel_movement");
  const lf = ctx.logbookForm();
  lf.bristol = 4; lf.ease = 2;
  const p = plain(ctx.collectPayload("bowel_movement", fakeRoot({ "#complete": "false", "#fnotes": "n" })));
  assert.deepEqual(p, { bristol: 4, ease: 2, complete: false, notes: "n" });
});

test("symptom area keys are exactly the approved seven", () => {
  const ctx = makeCtx();
  // vm-realm arrays fail deepStrictEqual on prototype identity; compare content.
  assert.equal(vm.runInContext("SYMPTOM_AREAS.join()", ctx), "energy,numbness,proprioception,spasticity,fog,pain,gi");
  assert.equal(vm.runInContext("SYMPTOM_REGIONS.join()", ctx), "legs_feet,hands_arms,trunk_back");
});

test("wallToUTC: naive Eastern wall time -> aware UTC ISO, DST-aware", () => {
  const ctx = makeCtx();
  assert.equal(ctx.wallToUTC("2026-11-05T09:00"), "2026-11-05T14:00:00.000Z"); // EST (UTC-5)
  assert.equal(ctx.wallToUTC("2026-07-01T09:00"), "2026-07-01T13:00:00.000Z"); // EDT (UTC-4)
  assert.equal(ctx.wallToUTC(""), null);
  assert.equal(ctx.wallToUTC("bogus"), null);
  assert.equal(ctx.wallToUTC("2026-03-08T03:30"), "2026-03-08T07:30:00.000Z");
  assert.equal(ctx.wallToUTC("2026-03-08T02:30"), null);
  assert.equal(ctx.wallToUTC("2026-11-01T01:30"), "2026-11-01T05:30:00.000Z");
  assert.equal(ctx.wallToUTC("2026-02-30T09:00"), null);
});

// ---------------------------------------------------------------- central mode

const ok = body => ({ ok: true, json: async () => body });

test("central boot: migrates the seeded local pool insert-only, then adopts server events", async () => {
  const legacy = [
    { id: "e_leg1", kind: "note", local_date: "2026-11-01", ts_local: "2026-11-01T09:00", ts_utc: "2026-11-01T14:00:00.000Z", payload: { notes: "legacy one" }, extra: {}, source: "web", tags: ["note"] },
    { id: "e_leg2", kind: "hydration", local_date: "2026-11-02", ts_local: "2026-11-02T10:00", ts_utc: "2026-11-02T15:00:00.000Z", payload: { ml: 300, kind: "water" }, extra: {}, source: "web", tags: ["hydration"] },
  ];
  const storage = new Map([[LS_EVENTS, JSON.stringify(legacy)]]);
  const canonical = legacy.map(e => Object.assign({ status: "confirmed", revision: 1 }, e));
  const fetchImpl = async (url, opts = {}) => {
    if (url === "/api/events/import" && opts.method === "POST") return ok({ events: canonical, imported: 2 });
    if (url === "/api/events") return ok({ events: canonical, next_cursor: null });
    if (url === "/api/field_defs") return ok({ field_defs: [] });
    throw new Error("unexpected " + url);
  };
  const ctx = makeCtx({ storage, fetchImpl, central: true });
  await boot(ctx);
  const importCall = ctx.fetchCalls.find(c => c.url === "/api/events/import");
  assert.ok(importCall, "import endpoint called");
  assert.equal(importCall.opts.headers["X-Constellation"], "events");
  const body = JSON.parse(importCall.opts.body);
  assert.equal(body.events.length, 2, "both legacy events in one batch");
  assert.equal(JSON.parse(storage.get(LS_MIGRATED)), 1, "migration marked done only after success");
  assert.equal(vm.runInContext("events.length", ctx), 2);
  assert.equal(vm.runInContext("events[0].revision", ctx), 1, "server canonical events adopted");
  assert.equal(vm.runInContext("logSync.state", ctx), "online");
});

test("central boot unreachable store: honest offline state, local pool backup untouched", async () => {
  const legacy = [{ id: "e_leg1", kind: "note", local_date: "2026-11-01", ts_local: "2026-11-01T09:00", ts_utc: "2026-11-01T14:00:00.000Z", payload: { notes: "legacy one" }, extra: {}, source: "web", tags: [] }];
  const storage = new Map([[LS_EVENTS, JSON.stringify(legacy)]]);
  const ctx = makeCtx({ storage, central: true }); // default fetch throws
  await boot(ctx);
  assert.equal(vm.runInContext("logSync.state", ctx), "offline");
  assert.equal(JSON.parse(storage.get(LS_EVENTS)).length, 1, "backup pool still there");
  assert.equal(storage.has(LS_MIGRATED), false, "migration not marked done on failure");
});

test("confirm action: POSTs same id + revision with status confirmed, keeps source assistant", async () => {
  const inferred = {
    id: "e_draft1", kind: "symptom", local_date: "2026-11-05", ts_local: "2026-11-05T09:00:00-05:00",
    ts_utc: "2026-11-05T14:00:00.000Z", payload: { changes: { energy: { overall: "worse" } } }, extra: {},
    source: "assistant", status: "inferred", revision: 2, tags: ["symptom"],
  };
  const storage = new Map([
    [LS_EVENTS, JSON.stringify([inferred])],
    [LS_MIGRATED, "1"],
  ]);
  let posted = null;
  const fetchImpl = async (url, opts = {}) => {
    if (url === "/api/events" && opts.method === "POST") { posted = JSON.parse(opts.body); return ok({ event: Object.assign({}, inferred, { status: "confirmed", revision: 3 }) }); }
    if (url === "/api/events") return ok({ events: [inferred], next_cursor: null });
    if (url === "/api/field_defs") return ok({ field_defs: [] });
    throw new Error("unexpected " + url);
  };
  const ctx = makeCtx({ storage, fetchImpl, central: true });
  await boot(ctx);
  await vm.runInContext("new Promise(res => confirmEventAction('e_draft1', res))", ctx);
  assert.ok(posted, "confirm POST went out");
  assert.equal(posted.id, "e_draft1");
  assert.equal(posted.revision, 2, "same revision the store last gave us");
  assert.equal(posted.status, "confirmed");
  assert.equal(posted.source, "assistant", "source retained");
  assert.ok(!("ts_utc" in posted), "no stale ts_utc rides along");
  assert.equal(posted.ts_local, inferred.ts_local, 'confirmation must not change event precision or offset');
  assert.equal(vm.runInContext("events[0].revision", ctx), 3, "server canonical adopted");
});

test("local mode (no CONSTELLATION_LOGBOOK_API flag): zero network calls at boot", async () => {
  const ctx = makeCtx(); // window.CONSTELLATION_LOGBOOK_API unset
  await boot(ctx);
  assert.equal(ctx.fetchCalls.length, 0);
  assert.equal(vm.runInContext("logSync.state", ctx), "local");
});

test("pending queue survives a failed flush and drains on a later successful one", async () => {
  const inferred = {
    id: "e_draft1", kind: "gi_symptom", local_date: "2026-11-05", ts_local: "2026-11-05T08:00:00-05:00",
    ts_utc: "2026-11-05T13:00:00.000Z", payload: { symptoms: ["bloating"] }, extra: {},
    source: "assistant", status: "inferred", revision: 1, tags: ["gi_symptom"],
  };
  const storage = new Map([
    [LS_EVENTS, JSON.stringify([inferred])],
    [LS_MIGRATED, "1"],
    [LS_PENDING, JSON.stringify([{ op: "confirm", event: Object.assign({}, inferred, { status: "confirmed" }) }])],
  ]);
  let online = false;
  const fetchImpl = async (url, opts = {}) => {
    if (!online) throw new TypeError("network down");
    if (url === "/api/events" && opts.method === "POST") return ok({ event: Object.assign({}, inferred, { status: "confirmed", revision: 2 }) });
    if (url === "/api/events") return ok({ events: [inferred], next_cursor: null });
    if (url === "/api/field_defs") return ok({ field_defs: [] });
    throw new Error("unexpected " + url);
  };
  const ctx = makeCtx({ storage, fetchImpl, central: true });
  await boot(ctx); // store unreachable: boot ends offline, op stays queued
  assert.equal(vm.runInContext("logSync.state", ctx), "offline");
  assert.equal(JSON.parse(storage.get(LS_PENDING)).length, 1, "op still queued");
  online = true;
  await vm.runInContext("flushPendingWrites()", ctx);
  assert.equal(JSON.parse(storage.get(LS_PENDING)).length, 0, "queue drained");
  assert.equal(vm.runInContext("logSync.state", ctx), "online");
  assert.equal(vm.runInContext("events.find(e => e.id === 'e_draft1').status", ctx), "confirmed");
});

test('failed central save keeps a durable form draft, never pretends the event was saved', async () => {
  const ctx = makeCtx({central:true});
  ctx.resetLogForm('note');
  const fields = [{id:'when',dataset:{},value:'2026-07-01T12:00'}, {id:'fnotes',dataset:{},value:'synthetic draft'}];
  const root = {dataset:{date:'2026-07-01'},querySelector:s=>fields.find(f=>s==='#'+f.id)||null,querySelectorAll:()=>fields};
  const hint = {textContent:''};
  const result = await ctx.submitEvent(root,hint);
  assert.equal(result,false);
  assert.equal(vm.runInContext('events.length',ctx),0);
  assert.equal(ctx.logbookForm().values.fnotes,'synthetic draft');
  assert.ok(ctx.localStorage.getItem('constellation.logbook.draft.v1'));
  assert.match(hint.textContent,/not.*saved|not.*verified/i);
});

test('failed confirmation or deletion keeps the canonical draft visible', async () => {
  const draft={id:'e_failed_action',kind:'note',source:'assistant',status:'inferred',revision:1,local_date:'2026-07-01',ts_local:'2026-07-01T12:00:00-04:00',payload:{notes:'fixture'}};
  const ctx=makeCtx({central:true,storage:new Map([[LS_EVENTS,JSON.stringify([draft])],[LS_MIGRATED,'1']])});
  await boot(ctx);
  await vm.runInContext("new Promise(res=>confirmEventAction('e_failed_action',res))",ctx);
  assert.equal(vm.runInContext('events[0].status',ctx),'inferred');
  await vm.runInContext("new Promise(res=>deleteEventAction('e_failed_action',res))",ctx);
  assert.equal(vm.runInContext('events.length',ctx),1);
});

test('successful consecutive creations use different retry-stable ids', async () => {
  const ctx=makeCtx();
  ctx.resetLogForm('note');
  const fields=[{id:'when',dataset:{},value:'2026-07-01T12:00'},{id:'fnotes',dataset:{},value:'first fixture'}];
  const root={dataset:{date:'2026-07-01'},querySelector:s=>fields.find(f=>s==='#'+f.id)||null,querySelectorAll:()=>fields};
  assert.equal(await ctx.submitEvent(root,{textContent:''}),true);
  fields[1].value='second fixture';
  assert.equal(await ctx.submitEvent(root,{textContent:''}),true);
  assert.equal(vm.runInContext('events.length',ctx),2);
  assert.notEqual(vm.runInContext('events[0].id',ctx),vm.runInContext('events[1].id',ctx));
});

test('retry after a failed migration imports the original entries before adopting server data', async () => {
  const legacy={id:'e_retry_migration',kind:'note',source:'web',local_date:'2026-07-01',ts_local:'2026-07-01T12:00',payload:{notes:'fixture'}};
  const storage=new Map([[LS_EVENTS,JSON.stringify([legacy])]]);
  let online=false, imported=false;
  const ctx=makeCtx({central:true,storage,fetchImpl:async(url,opts={})=>{
    if(!online) throw new Error('offline');
    if(url==='/api/events/import'){imported=true;return ok({events:[legacy],imported:1});}
    if(url==='/api/events') return ok({events:imported?[{...legacy,source:'manual',revision:1}]:[],next_cursor:null});
    if(url==='/api/field_defs') return ok({field_defs:[]});
    throw new Error('unexpected request');
  }});
  await boot(ctx); online=true;
  await vm.runInContext('logbookRefetch()',ctx);
  assert.equal(imported,true);
  assert.equal(vm.runInContext('events.length',ctx),1);
  assert.equal(JSON.parse(storage.get(LS_EVENTS))[0].source,'web','original backup remains unchanged');
});

test('custom fields migrate even with no legacy events', async()=>{
  const storage=new Map([['constellation.field_defs.v1',JSON.stringify([{key:'custom.example',label:'Example',type:'number',unit:'',kinds:['custom']}])]]);
  let posted=false;
  const ctx=makeCtx({central:true,storage,fetchImpl:async(url,opts={})=>{
    if(url==='/api/field_defs'&&opts.method==='POST'){posted=true;return ok({field:JSON.parse(opts.body)});}
    if(url==='/api/field_defs')return ok({field_defs:[]});
    if(url==='/api/events')return ok({events:[],next_cursor:null});
    throw new Error('unexpected request');
  }});
  await boot(ctx);
  assert.equal(posted,true);
});

test('an unsaved form draft restores after reopening the page',async()=>{
  const draft={kind:'note',edit:null,pendingId:'e_retry_draft',values:{when:'2026-07-01T12:00',fnotes:'restored fixture'},symptom:{changes:{},symptoms:[]},gi:{symptoms:[],bristol:0},symptomRegionsOpen:{}};
  const ctx=makeCtx({storage:new Map([['constellation.logbook.draft.v1',JSON.stringify(draft)]])});
  await boot(ctx);
  assert.equal(ctx.logbookForm().values.fnotes,'restored fixture');
  assert.equal(ctx.logbookForm().pendingId,'e_retry_draft');
});

test('Garmin caffeine is shown and edited in its original units, never guessed mg',()=>{
  const source={id:'garmin|event|caffeine|fixture',kind:'caffeine',source:'garmin',revision:0,local_date:'2026-07-01',ts_local:'2026-07-01T12:00:00-04:00',payload:{amount:2,sub_type_name:'COFFEE',category:'STIMULANT'}};
  const ctx=makeCtx({storage:new Map([[LS_EVENTS,JSON.stringify([source])]])});
  assert.match(ctx.summarizeEvent(source),/amount.*2/);
  assert.match(ctx.summarizeEvent(source),/COFFEE/);
  assert.doesNotMatch(ctx.summarizeEvent(source),/mg/);
  ctx.startEditEvent(source.id);
  assert.match(ctx.kindForm('caffeine'),/data-vendor="amount"/);
  assert.doesNotMatch(ctx.kindForm('caffeine'),/id="mg"/);
  const fields=[{dataset:{vendor:'amount'},value:'3'}];
  const root={querySelector:s=>s==='#fnotes'?{value:'fixture edit'}:null,querySelectorAll:()=>fields};
  const payload=plain(ctx.collectPayload('caffeine',root));
  assert.equal(payload.amount,3);
  assert.equal(payload.sub_type_name,'COFFEE');
  assert.equal(payload.notes,'fixture edit');
  assert.equal(payload.mg,undefined);
});

test('field definitions are acknowledged centrally and deduplicated; a failed write stays unsaved',async()=>{
  const field={key:'custom.fixture',label:'Fixture',type:'number',unit:'',kinds:['custom']};
  let online=false;
  const ctx=makeCtx({central:true,fetchImpl:async()=>{if(!online)throw new Error('offline');return ok({field});}});
  await assert.rejects(()=>ctx.saveFieldDefinition(field));
  assert.equal(vm.runInContext('extraFields.some(f=>f.key==="custom.fixture")',ctx),false);
  online=true;
  await ctx.saveFieldDefinition(field);
  await ctx.saveFieldDefinition(field);
  assert.equal(vm.runInContext('extraFields.filter(f=>f.key==="custom.fixture").length',ctx),1);
});
