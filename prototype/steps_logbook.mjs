// Browser steps for the shared logbook drawer, run by verify_page.mjs against the API-served
// review page (window.CONSTELLATION_LOGBOOK_API === true, sandbox store).
//
//   node verify_page.mjs <served review URL> steps_logbook.mjs <out prefix>
//
// Flow: seed legacy localStorage pool -> reload -> migration import -> create assistant
// fixtures INFERRED via POST (never create-confirmed) -> reload -> draft rendering + exclusion
// assertions -> draft retention across chip re-render -> blank-not-zero -> manual mixed-body
// entry -> screenshots (desktop draft/confirmed + 390px) -> confirm the draft THROUGH THE UI,
// which POSTs the same id + revision -> server + marker/numeric re-inclusion checks.
//
// Everything is idempotent (retry-stable fixture ids, import-only migration), so the module can
// be re-run against the same sandbox. For the cross-context check the runner makes a SECOND
// browser invocation with a fresh profile against the same sandbox and runs `crossContextSteps`
// (exported below) — it must see the confirmed marker without any local seeding.
import { markupScan } from "./step_fns.mjs";

// Fixture ids carry the LBTEST label prefix so the parent can identify/clean them.
const seedAndReload = () => {
  const d = (typeof state !== "undefined" && state && state.selected)
    || new Date(Date.now() - 864e5).toISOString().slice(0, 10);
  const legacy = [
    { id: "e_lbtest_leg_note", kind: "note", local_date: d, ts_local: d + "T08:30", ts_utc: null,
      payload: { notes: "LBTEST legacy note" }, extra: {}, source: "web", status: "confirmed", tags: ["LBTEST"] },
    { id: "e_lbtest_leg_hyd", kind: "hydration", local_date: d, ts_local: d + "T11:00", ts_utc: null,
      payload: { ml: 250, kind: "water" }, extra: {}, source: "web", status: "confirmed", tags: ["LBTEST"] },
  ];
  localStorage.setItem("constellation.events.v1", JSON.stringify(legacy));
  localStorage.removeItem("constellation.events.migrated.v1");
  localStorage.removeItem("constellation.events.pending.v1");
  location.reload();
  return "seeded+reloading";
};

const createInferredFixtures = async () => {
  const d = (typeof state !== "undefined" && state && state.selected)
    || new Date(Date.now() - 864e5).toISOString().slice(0, 10);
  const post = body => fetch("/api/events", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Constellation": "events" },
    body: JSON.stringify(body),
  }).then(async r => ({ ok: r.ok, status: r.status, body: await r.json().catch(() => null) }));
  // Assistant creations are ALWAYS status inferred; confirmation happens later as a separate
  // revision POST against the stored event (exercised through the drawer's confirm button).
  const symptom = await post({
    id: "e_lbtest_inf_ms", kind: "symptom", local_date: d, ts_local: d + "T09:00",
    payload: { changes: { spasticity: { overall: "worse", regions: { legs_feet: "worse", hands_arms: "better" } },
      energy: { overall: "better" } }, symptoms: ["bloating"], notes: "LBTEST assistant symptom draft" },
    extra: {}, tags: ["LBTEST"], source: "assistant", status: "inferred",
  });
  const hyd = await post({
    id: "e_lbtest_inf_hyd", kind: "hydration", local_date: d, ts_local: d + "T10:00",
    payload: { ml: 444, kind: "water" }, extra: {}, tags: ["LBTEST"],
    source: "assistant", status: "inferred",
  });
  const rev = r => (r.body && r.body.event && r.body.event.revision) || null;
  return { symptom: { ok: symptom.ok, http: symptom.status, rev: rev(symptom) }, hyd: { ok: hyd.ok, http: hyd.status, rev: rev(hyd) } };
};

const draftsVisible = () => {
  const symptom = document.querySelector('article.event[data-id="e_lbtest_inf_ms"]');
  const hyd = document.querySelector('article.event[data-id="e_lbtest_inf_hyd"]');
  return !!(symptom && symptom.classList.contains("draft") && hyd && hyd.classList.contains("draft")
    && document.querySelector('button[data-confirm="e_lbtest_inf_ms"]'));
};

const inferredExcluded = () => {
  const d = (typeof state !== "undefined" && state && state.selected) || "";
  const leak = loggedMarkers(events).filter(m => m.dates.has(d)).map(m => m.key);
  return { markerLeakOnFixtureDate: leak, numericHasDraft444: numericEvents(d, "hydration_ml").includes(444) };
};

const draftRetention = () => {
  const root = document.querySelector("#ops");
  root.querySelector('#kinds [data-kind="symptom"]').click(); // default kind is note; need the symptom form
  const notes = root.querySelector("#fnotes");
  if (!notes) return { notesKept: false, whenKept: false, chipOn: false };
  notes.value = "LBTEST typed draft note";
  const before = root.querySelector("#when").value;
  root.querySelector('[data-gi-sym] .chip[data-sym="bloating"]').click(); // full drawer re-render
  return {
    notesKept: root.querySelector("#fnotes").value === "LBTEST typed draft note",
    whenKept: root.querySelector("#when").value === before,
    chipOn: !!root.querySelector('[data-gi-sym] .chip[data-sym="bloating"].on'),
  };
};

const blankHydrationRejected = () => {
  const root = document.querySelector("#ops");
  root.querySelector('#kinds [data-kind="hydration"]').click();
  root.querySelector("#ml").value = ""; // blank means unknown — must NOT become 0
  const n = root.querySelector("#fnotes"); // hydration form has no notes field
  if (n) n.value = "";
  root.querySelector("#logform").requestSubmit();
  return { hint: root.querySelector("#formhint").textContent, mlStillBlank: root.querySelector("#ml").value === "" };
};

const logManualMixed = () => {
  const root = document.querySelector("#ops");
  root.querySelector('#kinds [data-kind="symptom"]').click();
  root.querySelector('.arearow[data-area="spasticity"] > .chiprow .chip[data-dir="worse"]').click();
  root.querySelector('.arearow[data-area="spasticity"] .region-toggle').click();
  root.querySelector('.arearow[data-area="spasticity"] .rrow[data-region="legs_feet"] .chip[data-dir="worse"]').click();
  root.querySelector('.arearow[data-area="spasticity"] .rrow[data-region="hands_arms"] .chip[data-dir="better"]').click();
  root.querySelector('.arearow[data-area="energy"] > .chiprow .chip[data-dir="better"]').click();
  root.querySelector('[data-gi-sym] .chip[data-sym="bloating"]').click();
  root.querySelector("#fnotes").value = "LBTEST manual mixed";
  root.querySelector("#logform").requestSubmit();
  return "submitted";
};

const manualMixedOnServer = async () => {
  const d = (typeof state !== "undefined" && state && state.selected) || "";
  const r = await fetch("/api/events?date=" + d, { headers: { "X-Constellation": "events" } });
  const j = await r.json().catch(() => null);
  const ev = j && j.events && j.events.find(e => (e.payload && e.payload.notes || "").includes("LBTEST manual mixed"));
  return ev ? { status: ev.status, source: ev.source, hasRegions: !!(ev.payload.changes.spasticity.regions.legs_feet) } : null;
};

const confirmDraftViaUi = () => {
  const b = document.querySelector('button[data-confirm="e_lbtest_inf_ms"]');
  if (b) b.click();
  return b ? "clicked" : "already-confirmed";
};

const draftConfirmedInDom = () => {
  const a = document.querySelector('article.event[data-id="e_lbtest_inf_ms"]');
  return !!(a && !a.classList.contains("draft") && !a.querySelector("[data-confirm]")
    && a.querySelector(".badge.src-assistant"));
};

const msDraftOnServer = async () => {
  const d = (typeof state !== "undefined" && state && state.selected) || "";
  const r = await fetch("/api/events?date=" + d, { headers: { "X-Constellation": "events" } });
  const j = await r.json().catch(() => null);
  const ev = j && j.events && j.events.find(e => e.id === "e_lbtest_inf_ms");
  return ev ? { status: ev.status, source: ev.source, revision: ev.revision } : null;
};

const confirmedIncluded = () => {
  const d = (typeof state !== "undefined" && state && state.selected) || "";
  const keys = loggedMarkers(events).filter(m => m.dates.has(d)).map(m => m.key);
  return {
    markerWorse: keys.includes("spasticity:worse") && keys.includes("spasticity:legs_feet:worse"),
    markerBetter: keys.includes("energy:better") && keys.includes("spasticity:hands_arms:better"),
    giSymptomMarker: keys.some(k => k.startsWith("symptom:")),
    // the hydration draft deliberately stays inferred: still excluded after the other confirm
    draftStillExcluded: !numericEvents(d, "hydration_ml").includes(444),
  };
};

export default [
  { until: `(() => window.__logbookReady === true && !!document.querySelector('#ops h2'))()`,
    label: "boot: initializeLogbook ran before first render", timeout: 60000 },
  { eval: `(() => (window.CONSTELLATION_LOGBOOK_API === true ? logSync.state : 'not-central'))()`,
    label: "central mode: online", expect: "online" },
  // --- migration: seed legacy pool, reload, import must land on the store and render ---
  { eval: seedAndReload, label: "migration: seeded legacy localStorage pool + reload" },
  { until: `(() => {
      try {
        const m = JSON.parse(localStorage.getItem("constellation.events.migrated.v1") || "null");
        const pool = typeof events !== "undefined" ? events : [];
        return m === 1
          && pool.some(e => e.id === "e_lbtest_leg_note")
          && pool.some(e => e.id === "e_lbtest_leg_hyd" && e.payload.ml === 250)
          && document.body.textContent.includes("LBTEST legacy note");
      } catch (err) { return false; } })()`,
    label: "migration: legacy web pool imported + rendered", timeout: 60000 },
  { eval: async () => {
      const r = await (await fetch("/api/events", { headers: { "X-Constellation": "events" } })).json();
      const ids = new Set((r.events || []).map(e => e.id));
      const cursor = r.next_cursor;
      return { importedNote: ids.has("e_lbtest_leg_note"), importedHyd: ids.has("e_lbtest_leg_hyd"), hasMorePages: !!cursor };
    }, label: "migration: legacy events visible via GET /api/events" },
  {eval:()=>{document.querySelector('[data-edit="e_lbtest_leg_note"]').click();return document.querySelector('#fnotes').value;},label:'editing pre-fills the saved note instead of the old blank form',expect:'LBTEST legacy note'},
  {eval:()=>{document.querySelector('#cancelEdit').click();return true;},expect:true},
  // --- fixtures: assistant creations POSTed inferred (never create-confirmed) ---
  { eval: createInferredFixtures, label: "fixtures: two assistant events created status=inferred",
    expect: { symptom: { ok: true, http: 200, rev: 1 }, hyd: { ok: true, http: 200, rev: 1 } } },
  { eval: `(() => { location.reload(); return 'reloading'; })()`, label: "reload to adopt drafts" },
  { until: draftsVisible,
    label: "drafts: inferred entries render as drafts with confirm affordance", timeout: 60000 },
  // --- inferred excluded from markers + numeric analysis while unconfirmed ---
  { eval: inferredExcluded, label: "exclusion: inferred drafts absent from markers + numeric",
    expect: { markerLeakOnFixtureDate: [], numericHasDraft444: false } },
  // --- form behavior: draft retention, blank-not-zero ---
  { eval: draftRetention, label: "draft retention: typed note/when survive chip re-render",
    expect: { notesKept: true, whenKept: true, chipOn: true } },
  { eval: blankHydrationRejected, label: "blank numeric: empty ml is unknown, not 0 — save rejected",
    expect: { hint: "Add the amount (ml) — blank means unknown, so there is nothing to save yet.", mlStillBlank: true } },
  // --- manual mixed-body entry through the real form ---
  { eval: logManualMixed, label: "manual: mixed-body ms entry submitted" },
  { until: `(() => {
      const pool = typeof events !== "undefined" ? events : [];
      const ev = pool.find(e => (e.payload && e.payload.notes || "").includes("LBTEST manual mixed"));
      return !!(ev && ev.status === "confirmed" && ev.source === "manual"
        && document.querySelector('#ops .event-list article.event:not(.draft)')); })()`,
    label: "manual: confirmed manual event in pool + rendered", timeout: 60000 },
  { eval: manualMixedOnServer, label: "manual: server has it confirmed/manual with regions",
    truthy: true, dump: "manual-on-server" },
  {eval:()=>getComputedStyle(document.querySelector('.regions')).display,label:'unopened region controls stay hidden',expect:'none'},
  // --- screenshots: desktop (draft state), then after confirm, then 390px ---
  { shot: "logbook-desktop-draft", w: 1440, h: 900, label: "shot: desktop, draft + manual mixed visible" },
  { eval: confirmDraftViaUi, label: "confirm: clicked the drawer's confirm button (revision POST)" },
  { until: draftConfirmedInDom,
    label: "confirm: draft promoted, assistant badge retained", timeout: 60000 },
  { eval: msDraftOnServer, label: "confirm: server shows confirmed/assistant/rev>=2",
    truthy: true, dump: "confirm-on-server" },
  { eval: confirmedIncluded, label: "inclusion: confirmed event feeds markers; inferred hydration still excluded",
    expect: { markerWorse: true, markerBetter: true, giSymptomMarker: true, draftStillExcluded: true } },
  {eval:async()=>{
    const ids=[];
    for(const label of ['LBTEST consecutive one','LBTEST consecutive two']){
      document.querySelector('#kinds [data-kind="note"]').click();
      document.querySelector('#fnotes').value=label;
      document.querySelector('#logform').requestSubmit();
      let saved;
      for(let n=0;n<50;n++){saved=events.find(e=>e.payload.notes===label);if(saved)break;await new Promise(r=>setTimeout(r,100));}
      if(!saved)return false;
      ids.push(saved.id);
    }
    const rows=(await (await fetch('/api/events?date='+state.selected)).json()).events;
    return ids[0]!==ids[1] && ids.every(id=>rows.some(e=>e.id===id));
  },label:'successive form saves persist distinct central entries',expect:true},
  {eval:()=>{
    document.querySelector('[data-edit="garmin|event|caffeine|browser_fixture"]').click();
    return document.querySelector('[data-vendor="amount"]').value;
  },label:'Garmin edit pre-fills original amount without a guessed mg field',expect:'2'},
  {eval:()=>{
    document.querySelector('[data-vendor="amount"]').value='3';
    document.querySelector('#fnotes').value='LBTEST Garmin manual override';
    document.querySelector('#logform').requestSubmit();return true;
  },expect:true},
  {until:()=>events.some(e=>e.id==='garmin|event|caffeine|browser_fixture'&&e.manual_edited&&e.payload.amount===3),label:'Garmin manual edit is acknowledged by the API',timeout:10000},
  {eval:()=>{document.querySelector('#kinds [data-kind="note"]').click();return true;},expect:true},
  { shot: "logbook-desktop", w: 1440, h: 900, label: "shot: desktop, mixed body areas + badges" },
  { eval: `(() => { const o = document.querySelector("#ops"); if (o) o.scrollIntoView({ block: "start" }); return "scrolled"; })()`,
    label: "narrow viewport: scroll the bottom-docked drawer into view" },
  { shot: "logbook-390", w: 390, h: 844, mobile: true, label: "shot: 390px mobile sidebar" },
  {eval:()=>{document.querySelector('#ops').scrollIntoView({block:'start'});return document.documentElement.scrollWidth<=innerWidth;},label:'390px sidebar has no horizontal overflow',expect:true},
  {shot:'logbook-390-badges',w:390,h:844,mobile:true,label:'mobile entry and provenance badges'},
  // --- markup regression scan shared with the other step modules ---
  { eval: markupScan, label: "markup scan (review views)", dump: "markup-scan",
    expect: { selfTest: true, leaks: {} } },
];

// Second browser invocation, FRESH profile (no seeded localStorage), same sandbox: everything
// the first invocation saved must arrive purely through the store.
export const crossContextSteps = [
  { until: `(() => window.__logbookReady === true && !!document.querySelector('#ops h2'))()`,
    label: "cross: fresh profile booted from store", timeout: 60000 },
  { eval: async () => {
      const r = await fetch("/api/events", { headers: { "X-Constellation": "events" } });
      const j = await r.json();
      const all = (j.events || []).slice();
      let cursor = j.next_cursor;
      while (cursor) {
        const p = await (await fetch("/api/events?cursor=" + encodeURIComponent(cursor),
          { headers: { "X-Constellation": "events" } })).json();
        all.push(...(p.events || []));
        cursor = p.next_cursor;
      }
      const symptom = all.find(e => e.id === "e_lbtest_inf_ms");
      const hyd = all.find(e => e.id === "e_lbtest_inf_hyd");
      const leg = all.find(e => e.id === "e_lbtest_leg_note");
      return {
        migratedNoteFromStore: !!leg,
        msConfirmed: !!symptom && symptom.status === "confirmed" && symptom.source === "assistant" && symptom.revision >= 2,
        hydStillInferred: !!hyd && hyd.status === "inferred",
      };
    }, label: "cross: first invocation's writes all landed on the store",
    expect: { migratedNoteFromStore: true, msConfirmed: true, hydStillInferred: true } },
  { eval: () => {
      const d = (typeof events !== "undefined" && events.find(e => e.id === "e_lbtest_inf_ms") || {}).local_date || "";
      const keys = loggedMarkers(events).filter(m => m.dates.has(d)).map(m => m.key);
      return { markerWorse: keys.includes("spasticity:worse"),
        noLocalSeed: !JSON.parse(localStorage.getItem("constellation.events.migrated.v1") || "null"),
        draftExcludedHere: !numericEvents(d, "hydration_ml").includes(444) };
    }, label: "cross: fresh profile sees confirmed marker, inferred still excluded",
    expect: { markerWorse: true, noLocalSeed: true, draftExcludedHere: true } },
];
