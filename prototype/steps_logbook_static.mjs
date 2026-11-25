// Static (file://) smoke for the shared logbook drawer: local-pool mode, no API. Verifies the
// real DOM wiring the vm suite cannot see — boot, honest local-mode banner, draft retention,
// blank-not-zero rejection, manual mixed-body save, local persistence across reload — plus the
// chart page booting without exceptions with the drawer integrated.
//   node verify_page.mjs constellation-review.html steps_logbook_static.mjs <out prefix>
const state = () => (typeof state !== "undefined" && state && state.selected) || "";
const ev = id => `document.querySelector('article.event[data-id="${id}"]')`;

export default [
  { until: `(() => window.__logbookReady === true && !!document.querySelector("#ops h2"))()`,
    label: "static boot: drawer rendered", timeout: 30000 },
  { eval: `(() => ({ mode: logSync.state, banner: !!document.querySelector("#ops .syncnote") }))()`,
    label: "static mode: honest local banner", dump: "static-mode" },
  { eval: `(() => {
      const root = document.querySelector("#ops");
      root.querySelector('#kinds [data-kind="symptom"]').click(); // default kind is note; need the symptom form
      root.querySelector("#fnotes").value = "LBTEST-static typed";
      const before = root.querySelector("#when").value;
      root.querySelector('[data-gi-sym] .chip[data-sym="bloating"]').click();
      return { notesKept: root.querySelector("#fnotes").value === "LBTEST-static typed",
        whenKept: root.querySelector("#when").value === before,
        chipOn: !!root.querySelector('[data-gi-sym] .chip[data-sym="bloating"].on') };
    })()`, label: "draft retention across chip re-render", expect: { notesKept: true, whenKept: true, chipOn: true } },
  { eval: `(() => {
      const root = document.querySelector("#ops");
      root.querySelector('#kinds [data-kind="hydration"]').click();
      root.querySelector("#ml").value = ""; // blank means unknown — must NOT become 0
      const n = root.querySelector("#fnotes"); // hydration form has no notes field
      if (n) n.value = "";
      root.querySelector("#logform").requestSubmit();
      return { hint: root.querySelector("#formhint").textContent, poolStillEmpty: events.length === 0 };
    })()`, label: "blank hydration rejected, nothing auto-zeroed",
    expect: { hint: "Add the amount (ml) — blank means unknown, so there is nothing to save yet.", poolStillEmpty: true } },
  { eval: `(() => {
      const root = document.querySelector("#ops");
      root.querySelector('#kinds [data-kind="symptom"]').click();
      root.querySelector('.arearow[data-area="spasticity"] > .chiprow .chip[data-dir="worse"]').click();
      root.querySelector('.arearow[data-area="spasticity"] .region-toggle').click();
      root.querySelector('.arearow[data-area="spasticity"] .rrow[data-region="legs_feet"] .chip[data-dir="worse"]').click();
      root.querySelector('#kinds [data-kind="symptom"]').click(); // kind re-click: same kind, must not wipe draft
      root.querySelector('#logform').requestSubmit();
      const saved = events.find(e => e.kind === "symptom");
      return { saved: !!saved, status: saved && saved.status, source: saved && saved.source,
        regions: saved && JSON.stringify(saved.payload.changes.spasticity.regions),
        notesKept: saved && saved.payload.notes === "LBTEST-static typed",
        draftRendered: !!document.querySelector("#ops .event-list article.event") };
    })()`, label: "manual mixed-body save (local pool)", dump: "static-manual-save" },
  { eval: `(() => { localStorage.setItem("constellation.static.check", "1"); location.reload(); return "reloading"; })()`,
    label: "reload for persistence check" },
  { until: `(() => window.__logbookReady === true && (typeof events !== "undefined" && events.some(e => e.kind === "symptom")))()`,
    label: "local pool persisted across reload", timeout: 30000 },
  { shot: "logbook-static-desktop", w: 1440, h: 900 },
  { shot: "logbook-static-390", w: 390, h: 844, mobile: true },
];
