    // Event logbook drawer, shared by both pages.
    //
    // Two modes, decided by window.CONSTELLATION_LOGBOOK_API === true (set only by the API-served
    // page loader): central mode talks to the store's /api/events + /api/field_defs; every other
    // context (static files, file://) stays on the browser-local pool, honestly labeled as such.
    // A page draws the drawer with renderLogbook(root, { date, top, onSaved }) and awaits
    // initializeLogbook() once at boot before the first render.
    const LS_EVENTS = "constellation.events.v1";
    const LS_FIELDS = "constellation.field_defs.v1";
    const LS_PENDING = "constellation.events.pending.v1";
    const LS_CACHE = "constellation.events.cache.v1";
    const LS_MIGRATED = "constellation.events.migrated.v1";

    const KINDS = [
      { id: "symptom", label: "symptom", cls: "symptom" },
      { id: "gi_symptom", label: "GI", cls: "gi" },
      { id: "meal", label: "Meal", cls: "meal" },
      { id: "hydration", label: "Hydration", cls: "env" },
      { id: "caffeine", label: "Caffeine", cls: "meal" },
      { id: "environment", label: "Indoor T/H", cls: "env" },
      { id: "note", label: "Note", cls: "note" },
      { id: "custom", label: "Custom", cls: "note" }
    ];
    // Legacy kind: still rendered, editable and interpretable, but no longer offered for new
    // entries (gi_symptom has the presence chips + optional Bristol now).
    const LEGACY_KINDS = [{ id: "bowel_movement", label: "Bowel (legacy)", cls: "gi" }];
    const kindMeta = id => KINDS.concat(LEGACY_KINDS).find(k => k.id === id) || { id, label: id, cls: "note" };
    const DEFAULT_FIELDS = [
      { key: "custom.value", label: "Custom value", type: "number", unit: "", kinds: ["custom"] }
    ];

    // Approved low-friction vocabulary: optional per-area better/same/worse (never preselected),
    // optional per-region refinement, GI presence chips. Blank means unknown/unchanged, never 0.
    const SYMPTOM_AREAS = ["energy", "numbness", "proprioception", "spasticity", "fog", "pain", "gi"];
    const SYMPTOM_REGIONS = ["legs_feet", "hands_arms", "trunk_back"];
    const REGION_LABEL = { legs_feet: "legs/feet", hands_arms: "hands/arms", trunk_back: "trunk/back" };
    const SYMPTOM_DIRECTIONS = ["better", "same", "worse"];
    const GI_SYMPTOMS = ["bloating", "nausea", "constipation", "diarrhea", "reflux", "cramping"];

    const centralMode = () => typeof window !== "undefined" && window.CONSTELLATION_LOGBOOK_API === true;

    let events = loadJSON(centralMode() ? LS_CACHE : LS_EVENTS, loadJSON(LS_EVENTS, []));
    let extraFields = loadJSON(LS_FIELDS, DEFAULT_FIELDS);

    // Form state, kept across drawer re-renders (kind switch, chip clicks, async loads).
    // `values` mirrors text/number/select fields by id (custom extras as "x:" + key); chip and
    // segment state lives in bristol/ease/symptom/gi. Nothing is ever preselected for symptoms.
    const logForm = {
      kind: "note", edit: null, values: {}, bristol: 3, ease: 3,
      symptom: { changes: {}, symptoms: [] }, gi: { symptoms: [], bristol: 0 }, symptomRegionsOpen: {}
    };
    function logbookForm() { return logForm; }
    let discardOldForm = false;
    function resetLogForm(kind) {
      discardOldForm = true;
      logForm.pendingId = null;
      logForm.saving = false;
      logForm.kind = kind || "note";
      logForm.edit = null;
      logForm.values = {};
      logForm.tempcPrefill = null;
      logForm.bristol = 3;
      logForm.ease = 3;
      logForm.symptom = { changes: {}, symptoms: [] };
      logForm.gi = { symptoms: [], bristol: 0 };
      logForm.symptomRegionsOpen = {};
    }

    // ------------------------------------------------------------- shared guards
    // Unconfirmed assistant drafts are excluded from every numeric aggregate and chart marker.
    // Legacy events without a status are manual and always count.
    function eventIsConfirmed(e) {
      return !!e && !e.deleted_at && e.status !== "inferred"
        && (e.source !== "assistant" || e.status === "confirmed");
    }
    function normalizeSource(s) { return s === "assistant" || s === "garmin" ? s : "manual"; }
    // Blank/unknown numerics must never silently become zero.
    function numGuard(v) {
      if (v == null || v === "") return null;
      const n = Number(v);
      return Number.isFinite(n) ? n : null;
    }

    // Naive Eastern wall time ("YYYY-MM-DDTHH:MM") -> aware UTC ISO string via the DST table in
    // core.js (the machine's own zone is never consulted).
    function wallToUTC(when) {
      const text = String(when || "");
      if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(text)) return null;
      const wall = Date.parse(text + "Z");
      if (!Number.isFinite(wall) || new Date(wall).toISOString().slice(0, 16) !== text) return null;
      // Try both legal ET offsets and round-trip them. Spring gaps have no candidate;
      // a repeated fall-back time chooses the earlier occurrence, matching the server.
      for (const offset of [-4, -5]) {
        const utc = wall - offset * 3600000;
        if (etOffset(utc / 1000) === offset) return new Date(utc).toISOString();
      }
      return null;
    }

    // Mirrors the store's "a note or at least one observation" rule.
    const emptyVal = v => v == null || v === "" || (Array.isArray(v) && !v.length) ||
      (typeof v === "object" && v !== null && !Array.isArray(v) && !Object.keys(v).length);
    function hasEventContent(payload, extra) {
      if (extra && Object.keys(extra).length) return true;
      return Object.values(payload || {}).some(v => !emptyVal(v));
    }

    // ------------------------------------------------------------- payload collection
    // The form shows °F and the payload stores °C. A prefilled edit that still shows its original text
    // keeps the stored °C exactly, so re-saving an untouched entry changes nothing.
    function envTempC(text) {
      const pre = logForm.tempcPrefill;
      if (pre && text === pre.text) return pre.c;
      return fToC(numGuard(text));
    }
    function collectPayload(kind, root) {
      const val = id => {
        const n = root.querySelector("#" + id);
        return n ? n.value : "";
      };
      const vendor = logForm.edit && events.find(e => e.id === logForm.edit.id && e.source === "garmin");
      if (vendor) {
        const payload = { ...vendor.payload, notes: val("fnotes") };
        root.querySelectorAll("[data-vendor]").forEach(input => {
          const key = input.dataset.vendor, old = vendor.payload[key];
          payload[key] = typeof old === "number" ? numGuard(input.value)
            : typeof old === "boolean" ? input.value === "true" : input.value;
        });
        return payload;
      }
      if (kind === "bowel_movement") return {
        bristol: logForm.bristol, ease: logForm.ease, complete: val("complete") === "true", notes: val("fnotes")
      };
      if (kind === "gi_symptom") {
        const p = { symptoms: logForm.gi.symptoms.slice() };
        if (logForm.gi.bristol) p.bristol = logForm.gi.bristol;
        p.notes = val("fnotes");
        return p;
      }
      if (kind === "symptom") {
        const changes = {};
        for (const area of SYMPTOM_AREAS) {
          const sel = logForm.symptom.changes[area];
          if (!sel) continue;
          const entry = {};
          if (sel.overall) entry.overall = sel.overall;
          const regions = {};
          for (const r of SYMPTOM_REGIONS) if (sel.regions && sel.regions[r]) regions[r] = sel.regions[r];
          if (Object.keys(regions).length) entry.regions = regions;
          if (Object.keys(entry).length) changes[area] = entry;
        }
        const p = { changes };
        if (logForm.symptom.symptoms.length) p.symptoms = logForm.symptom.symptoms.slice();
        p.notes = val("fnotes");
        return p;
      }
      if (kind === "meal") return { what: val("mealwhat"), keto: val("keto"), notes: val("fnotes") };
      if (kind === "hydration") return { ml: numGuard(val("ml")), kind: val("hkind") };
      if (kind === "caffeine") return { mg: numGuard(val("mg")), source: val("csource") };
      if (kind === "environment") return { temp_c: envTempC(val("tempc")), humidity: numGuard(val("humid")), notes: val("fnotes") };
      if (kind === "custom") {
        const extra = {};
        root.querySelectorAll("[data-extra]").forEach(inp => {
          if (inp.value !== "") extra[inp.dataset.extra] = inp.value;
        });
        return { label: val("clabel"), notes: val("fnotes"), extra };
      }
      return { notes: val("fnotes") };
    }

    // ------------------------------------------------------------- form markup
    function segButtons(id, n, from, cur) {
      return `<div class="seg" id="${id}">${Array.from({ length: n }, (_, i) => i + from).map(v =>
        `<button type="button" data-v="${v}" class="${cur === v ? "on" : ""}">${v}</button>`).join("")}</div>`;
    }
    function dirChips(cur) {
      return `<span class="chiprow">${SYMPTOM_DIRECTIONS.map(d =>
        `<button type="button" data-dir="${d}" class="chip ${cur === d ? "on" : ""}">${d}</button>`).join("")}</span>`;
    }

    function msForm() {
      const areas = SYMPTOM_AREAS.map(a => {
        const sel = logForm.symptom.changes[a] || {};
        const open = logForm.symptomRegionsOpen[a];
        const regions = SYMPTOM_REGIONS.map(r => `<div class="rrow" data-region="${r}"><span class="rlabel">${REGION_LABEL[r]}</span>${dirChips((sel.regions || {})[r])}</div>`).join("");
        return `<div class="arearow" data-area="${a}">
          <span class="alabel" title="Optional: better / same / worse since your baseline. Blank means unknown or unchanged.">${a}</span>
          ${dirChips(sel.overall)}
          <button type="button" class="linkbtn region-toggle" data-area="${a}" aria-expanded="${!!open}">${open ? "− regions" : "+ regions"}</button>
          <div class="regions" ${open ? "" : "hidden"}>${regions}</div>
        </div>`;
      }).join("");
      const gi = `<div class="kicker">GI symptoms (any)</div>
        <div class="chiprow" data-gi-sym>${GI_SYMPTOMS.map(s =>
          `<button type="button" class="chip ${logForm.symptom.symptoms.includes(s) ? "on" : ""}" data-sym="${s}">${s}</button>`).join("")}</div>`;
      return `<label>Notes <textarea id="fnotes" placeholder="what happened — optional"></textarea></label>
        <div class="kicker">Since baseline — optional, blank = unknown</div>
        ${areas}
        ${gi}`;
    }

    function vendorForm(ev) {
      const fields = Object.entries(ev.payload || {}).filter(([key]) => !["notes", "garmin_original", "garmin_latest"].includes(key));
      return `<label>Notes <textarea id="fnotes"></textarea></label><details open><summary>Garmin fields · original units, no conversion</summary>
        ${fields.map(([key, value]) => {
          if (value !== null && typeof value === "object") return `<label>${esc(key)}<pre class="vendor-json">${esc(JSON.stringify(value))}</pre></label>`;
          const attr = `data-vendor="${esc(key)}"`;
          const input = typeof value === "boolean" ? `<select ${attr}><option value="true">true</option><option value="false">false</option></select>`
            : typeof value === "string" && value.length > 80 ? `<textarea ${attr}></textarea>`
            : `<input ${attr} type="${typeof value === "number" ? "number" : "text"}" ${typeof value === "number" ? 'step="any"' : ""} />`;
          return `<label>${esc(key)}${input}</label>`;
        }).join("")}</details>`;
    }
    function kindForm(kind) {
      const vendor = logForm.edit && events.find(e => e.id === logForm.edit.id && e.source === "garmin");
      if (vendor) return vendorForm(vendor);
      if (kind === "symptom") return msForm();
      if (kind === "gi_symptom") return `
          <label>Notes <textarea id="fnotes"></textarea></label>
          <div class="kicker" title="Presence chips: tap what you have. Untapped means not reported.">Symptoms (any)</div>
          <div class="chiprow" data-gi-sym>${GI_SYMPTOMS.map(s =>
            `<button type="button" class="chip ${logForm.gi.symptoms.includes(s) ? "on" : ""}" data-sym="${s}">${s}</button>`).join("")}</div>
          <div class="kicker" title="Bristol stool scale: 1 = hard lumps, 4 = smooth sausage, 7 = entirely liquid. Optional.">Bristol (optional)</div>
          ${segButtons("gbristol", 7, 1, logForm.gi.bristol)}`;
      if (kind === "bowel_movement") {
        return `
          <div class="kicker" title="Bristol stool scale: 1 = hard lumps, 4 = smooth sausage, 7 = entirely liquid.">Bristol</div>
          ${segButtons("bristol", 7, 1, logForm.bristol)}
          <div class="kicker" title="How easily it passed: 1 = strained, 5 = effortless.">Ease</div>
          ${segButtons("ease", 5, 1, logForm.ease)}
          <label>Complete <select id="complete" title="Whether the bowel movement felt complete."><option value="true">yes</option><option value="false">no</option></select></label>
          <label>Notes <textarea id="fnotes"></textarea></label>`;
      }
      if (kind === "meal") {
        return `
          <label>What <input id="mealwhat" /></label>
          <label>Keto-ok <select id="keto" title="Whether the meal kept you inside your keto target."><option value="true">yes</option><option value="false">no</option><option value="">unknown</option></select></label>
          <label>Notes <textarea id="fnotes"></textarea></label>`;
      }
      if (kind === "hydration") {
        return `
          <label>ml <input id="ml" type="number" min="0" step="50" placeholder="blank = unknown" inputmode="numeric" /></label>
          <label>Kind <select id="hkind" title="Electrolytes count differently from plain water for symptom management."><option>water</option><option>electrolyte</option><option>other</option></select></label>`;
      }
      if (kind === "caffeine") {
        return `
          <label>mg <input id="mg" type="number" min="0" step="10" placeholder="blank = unknown" inputmode="numeric" title="Caffeine dose. Timing matters: late doses show up in arousal and that night's sleep." /></label>
          <label>Source <input id="csource" placeholder="coffee, tea, …" /></label>`;
      }
      if (kind === "environment") {
        return `
          <label>Indoor °F <input id="tempc" type="number" step="0.1" inputmode="decimal" /></label>
          <label>Humidity % <input id="humid" type="number" min="0" max="100" step="1" title="Indoor humidity; heat + humidity is the heat-sensitivity combo to correlate against symptoms." /></label>
          <label>Notes <textarea id="fnotes"></textarea></label>`;
      }
      if (kind === "custom") {
        const extras = extraFields.map(f => `<label>${esc(f.label)}${f.unit ? " (" + esc(f.unit) + ")" : ""} <input data-extra="${esc(f.key)}" /></label>`).join("");
        return `<label>Label <input id="clabel" placeholder="what is this" /></label>${extras}<label>Notes <textarea id="fnotes"></textarea></label>`;
      }
      return `<label>Note <textarea id="fnotes"></textarea></label>`;
    }

    // ------------------------------------------------------------- event summary
    const dirArrow = { better: "↓ better", same: "= same", worse: "↑ worse" };
    function summarizeEvent(e) {
      const p = e.payload || {};
      const bits = [];
      if (e.source === "garmin") {
        const rows = Object.entries(p).filter(([k]) => !["notes", "garmin_original", "garmin_latest"].includes(k))
          .map(([k, v]) => `${k}: ${v == null ? "unknown" : typeof v === "object" ? JSON.stringify(v) : String(v)}`);
        return rows.map(s => `<div>${esc(s.length > 180 ? s.slice(0, 180) + "…" : s)}</div>`).join("")
          + (p.notes ? `<div class="evnotes">${esc(p.notes)}</div>` : "")
          + (p.garmin_latest ? `<details><summary>Latest Garmin value (your edit is kept)</summary><pre class="vendor-json">${esc(JSON.stringify(p.garmin_latest, null, 2))}</pre></details>` : "");
      }
      if (e.kind === "symptom") {
        for (const [area, sel] of Object.entries(p.changes || {})) {
          if (!sel || typeof sel !== "object") continue;
          let s = area + (sel.overall ? " " + dirArrow[sel.overall] : "");
          const regs = Object.entries(sel.regions || {}).map(([r, d]) => REGION_LABEL[r] + " " + dirArrow[d]).join(", ");
          if (regs) s += ` (${regs})`;
          bits.push(s);
        }
        // Legacy numeric symptom logs (energy: 5, …) stay interpretable alongside the new chips.
        Object.entries(p).forEach(([k, v]) => {
          if (k === "changes" || k === "symptoms" || k === "notes") return;
          if (typeof v === "number") bits.push(`${k} ${v}`);
        });
        if (p.symptoms && p.symptoms.length) bits.push("GI: " + p.symptoms.join(", "));
      } else if (e.kind === "gi_symptom") {
        if (p.symptoms && p.symptoms.length) bits.push(p.symptoms.join(", "));
        if (p.bristol) bits.push("Bristol " + p.bristol);
      } else if (e.kind === "bowel_movement") {
        bits.push("Bristol " + p.bristol, "ease " + p.ease, p.complete ? "complete" : "incomplete");
      } else if (e.kind === "hydration") {
        bits.push((p.ml == null ? "?" : p.ml) + " ml " + (p.kind || ""));
      } else if (e.kind === "caffeine") {
        bits.push((p.mg == null ? "?" : p.mg) + " mg" + (p.source ? " " + p.source : ""));
      } else if (e.kind === "environment") {
        bits.push((tempFText(p.temp_c)) + "°F " + (p.humidity == null ? "?" : p.humidity) + "%");
      } else if (e.kind === "meal") {
        if (p.what) bits.push(p.what);
        if (p.keto) bits.push("keto " + p.keto);
      } else if (e.kind === "custom" && p.label) {
        bits.push(p.label);
      }
      Object.entries(e.extra || {}).forEach(([k, v]) => bits.push(`${k} ${v}`));
      const body = bits.join(" · ");
      const notes = p.notes ? String(p.notes) : "";
      return (body ? `<div>${esc(body)}</div>` : "") + (notes ? `<div class="evnotes">${esc(notes)}</div>` : "");
    }

    function eventBadges(e) {
      const src = normalizeSource(e.source);
      const out = [`<span class="badge src-${src}" title="provenance: ${src}">${src}</span>`];
      if (e.status === "inferred") out.push(`<span class="badge status-draft" title="assistant inference, not confirmed">draft</span>`);
      if (e.manual_edited) out.push(`<span class="badge status-edited" title="a vendor entry edited by hand">edited</span>`);
      return out.join("");
    }

    function eventTimeLabel(e) {
      return esc(String(e.ts_local || "").slice(11, 16));
    }

    // ------------------------------------------------------------- draft capture/restore
    function fieldKeyOf(el) {
      if (el.dataset && el.dataset.vendor) return "v:" + el.dataset.vendor;
      return el.dataset && el.dataset.extra ? "x:" + el.dataset.extra : el.id;
    }
    function captureFormDraft(root) {
      root.querySelectorAll("#logform input, #logform select, #logform textarea").forEach(el => {
        if (!el.id && !el.dataset.extra && !el.dataset.vendor) return;
        logForm.values[fieldKeyOf(el)] = el.value;
      });
    }
    function restoreFormDraft(root) {
      Object.entries(logForm.values).forEach(([k, v]) => {
        const el = k.startsWith("v:")
          ? [...root.querySelectorAll("[data-vendor]")].find(n => n.dataset.vendor === k.slice(2))
          : k.startsWith("x:") ? root.querySelector(`#logform [data-extra="${k.slice(2)}"]`)
          : root.querySelector("#" + k);
        if (el) el.value = v;
      });
    }

    function easternNow() { return new Date(etShift(Date.now() / 1000) * 1000).toISOString().slice(0, 16); }
    function defaultWhen(date) {
      const nowStr = easternNow(), cand = `${date}T${nowStr.slice(11)}`;
      return cand > nowStr ? nowStr : cand;
    }

    // ------------------------------------------------------------- pool persistence (local mode)
    function persistLocal() { saveJSON(centralMode() ? LS_CACHE : LS_EVENTS, events); }

    // Change notification: pages register invalidate/rebuild callbacks so one shared drawer can
    // tell both pages their derived series are stale.
    const logbookListeners = [];
    function onLogbookChange(cb) { if (cb) logbookListeners.push(cb); }
    function notifyLogbookChange() { logbookListeners.forEach(cb => { try { cb(); } catch {} }); }

    // ------------------------------------------------------------- sync banner
    // Central-mode state; local mode reports itself honestly.
    const logSync = { state: "local", queued: 0, error: "" };
    function logSyncBanner() {
      if (!centralMode()) return `<p class="syncnote">Local pool — this browser only (static page; store not connected).</p>`;
      if (logSync.state === "offline") {
        return `<p class="syncnote err">Not synced to the store. ${esc(logSync.error || "Check the connection.")} Unsaved form drafts stay in this browser.
          <button type="button" class="linkbtn" id="syncRetry">reload store</button></p>`;
      }
      if (logSync.queued) return `<p class="syncnote">Saving to store… ${logSync.queued} pending.</p>`;
      return `<p class="syncnote ok">Store-backed (Mongo events + field_defs).</p>`;
    }

    function startEditEvent(id) {
      const ev = events.find(x => x.id === id);
      if (!ev) return;
      const p = ev.payload || {};
      resetLogForm(ev.kind);
      logForm.edit = { id, revision: ev.revision };
      logForm.values.when = String(ev.ts_local || "").slice(0, 16);
      logForm.values.fnotes = p.notes != null ? String(p.notes) : "";
      if (ev.source === "garmin") Object.entries(p).forEach(([key, value]) => {
        if (!["notes", "garmin_original", "garmin_latest"].includes(key) && (value === null || typeof value !== "object")) {
          logForm.values["v:" + key] = value == null ? "" : String(value);
        }
      });
      if (ev.kind === "bowel_movement") {
        logForm.bristol = p.bristol != null ? p.bristol : 3;
        logForm.ease = p.ease != null ? p.ease : 3;
        logForm.values.complete = p.complete ? "true" : "false";
      }
      if (ev.kind === "gi_symptom") {
        logForm.gi.symptoms = Array.isArray(p.symptoms) ? p.symptoms.slice() : [];
        logForm.gi.bristol = p.bristol || 0;
      }
      if (ev.kind === "symptom") {
        logForm.symptom.changes = JSON.parse(JSON.stringify(p.changes || {}));
        logForm.symptom.symptoms = Array.isArray(p.symptoms) ? p.symptoms.slice() : [];
      }
      if (ev.kind === "meal") { logForm.values.mealwhat = p.what || ""; logForm.values.keto = p.keto || ""; }
      if (ev.kind === "hydration") { logForm.values.ml = p.ml != null ? String(p.ml) : ""; logForm.values.hkind = p.kind || "water"; }
      if (ev.kind === "caffeine") { logForm.values.mg = p.mg != null ? String(p.mg) : ""; logForm.values.csource = p.source || ""; }
      if (ev.kind === "environment") {
        // Shown in °F; the stored °C survives untouched unless the field changes (see envTempC).
        const shownF = cToF(p.temp_c);
        logForm.values.tempc = shownF == null ? "" : shownF.toFixed(1);
        logForm.tempcPrefill = shownF == null ? null : { text: logForm.values.tempc, c: p.temp_c };
        logForm.values.humid = p.humidity != null ? String(p.humidity) : "";
      }
      if (ev.kind === "custom") {
        logForm.values.clabel = p.label || "";
        Object.entries(ev.extra || {}).forEach(([k, v]) => { logForm.values["x:" + k] = String(v); });
      }
    }

    async function saveFieldDefinition(field) {
      const saved = centralMode()
        ? (await apiCall(API_FIELDS, { method: "POST", body: JSON.stringify(field) })).field : field;
      extraFields = [...new Map([...extraFields, saved].map(f => [f.key, f])).values()];
      saveJSON(LS_FIELDS, extraFields);
      return saved;
    }

    // ------------------------------------------------------------- save
    async function submitEvent(root, hintEl) {
      captureFormDraft(root);
      if (logForm.saving) return false;
      const kind = logForm.kind, payload = collectPayload(kind, root);
      const extra = payload.extra || {};
      delete payload.extra;
      if (!hasEventContent(payload, extra)) {
        hintEl.textContent = "Add a note or at least one observation before saving.";
        return false;
      }
      if (kind === "hydration" && payload.ml == null) {
        hintEl.textContent = "Add the amount (ml) — blank means unknown, so there is nothing to save yet.";
        return false;
      }
      const when = logForm.values.when || defaultWhen(root.dataset.date);
      if (!wallToUTC(when)) { hintEl.textContent = "Pick a valid Eastern time."; return false; }
      if (when > easternNow()) { hintEl.textContent = "Events cannot be logged for a future time."; return false; }
      const old = logForm.edit && events.find(x => x.id === logForm.edit.id);
      if (logForm.edit && !old) { hintEl.textContent = "Entry changed; reload before editing."; return false; }
      const ev = old ? { ...old, payload: { ...old.payload, ...payload }, extra: { ...old.extra, ...extra } } : {
        id: logForm.pendingId || (logForm.pendingId = "e_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8)),
        kind, payload, extra, source: "manual", status: "confirmed", tags: [kind]
      };
      // An unchanged time input must preserve an existing event's seconds and DST offset.
      if (!old || when !== String(old.ts_local || "").slice(0, 16)) {
        ev.ts_local = when; ev.ts_utc = wallToUTC(when); ev.local_date = when.slice(0, 10);
      }
      if (old && old.status === "inferred") ev.status = "confirmed";
      if (old) ev.manual_edited = true;
      hintEl.textContent = centralMode() ? "Saving…" : "";
      if (centralMode()) {
        logForm.saving = true;
        try {
          const r = await apiCall(API_EVENTS, { method: "POST", body: JSON.stringify(canonicalPostBody(ev)) });
          applyServerEvent(r.event);
          logSync.state = "online";
        } catch (err) {
          logSync.state = "offline";
          logSync.error = err.message;
          saveJSON("constellation.logbook.draft.v1", { ...logForm, saving: false });
          hintEl.textContent = "Not verified as saved. Your form draft is kept in this browser. " + err.message;
          return false;
        } finally { logForm.saving = false; }
      } else {
        const i = events.findIndex(x => x.id === ev.id);
        if (i < 0) events.push(ev); else events[i] = ev;
        persistLocal();
      }
      const keepKind = logForm.kind;
      resetLogForm(keepKind);
      logForm.values.when = when;
      localStorage.removeItem("constellation.logbook.draft.v1");
      return true;
    }

    // ------------------------------------------------------------- boot + cross-tab
    let logbookBooted = false;
    // Fetches store data (central), migrates the local pool once, then lets the pages render.
    // Local mode: nothing to fetch, resolves immediately. Called once per page load, awaited.
    async function initializeLogbook() {
      if (logbookBooted) return;
      logbookBooted = true;
      const draft = loadJSON("constellation.logbook.draft.v1", null);
      if (draft && typeof draft === "object" && draft.values && KINDS.some(k => k.id === draft.kind)) {
        Object.assign(logForm, draft, { saving: false });
        discardOldForm = true;
      }
      if (centralMode()) {
        await logbookSyncInit(); // defined by the store client layer
      }
      if (typeof window !== "undefined") {
        window.__logbookReady = true;
        // Cross-tab refresh without polling: another tab's localStorage write re-reads the pool
        // (local mode) or re-fetches from the store (central mode; the writer already saved there).
        window.addEventListener("storage", ev => {
          if (![LS_EVENTS, LS_CACHE, LS_FIELDS].includes(ev.key)) return;
          if (!centralMode()) {
            events = loadJSON(LS_EVENTS, []);
            extraFields = loadJSON(LS_FIELDS, DEFAULT_FIELDS);
          } else {
            logbookRefetch(); // event-driven, never a polling loop
          }
        });
      }
    }

    // ------------------------------------------------------------- drawer render
    let logbookDrawer = null; // {root, opts} of the last render, for async banner/list updates
    function renderLogbook(root, opts) {
      const { date, top = "", onSaved } = opts;
      if (!discardOldForm) captureFormDraft(root); // capture only the current draft, not a replaced form
      discardOldForm = false;
      const focusId = typeof document !== "undefined" && document.activeElement && root.contains(document.activeElement)
        ? (document.activeElement.id || "") : "";
      const focusPos = focusId && document.activeElement.selectionStart != null ? document.activeElement.selectionStart : null;
      root.dataset.date = date;
      logbookDrawer = { root, opts };
      const again = () => renderLogbook(root, opts);
      const changed = () => { if (onSaved) onSaved(); else again(); };
      const dayEvents = events.filter(e => e.local_date === date).slice().reverse();
      const extraList = extraFields.map(f => `${f.key} · ${f.type}`).join("\n") || "(none yet)";
      const editing = logForm.edit ? events.find(e => e.id === logForm.edit.id) : null;
      root.innerHTML = `${top}
        <h2>Log on ${esc(date)}</h2>
        ${logSyncBanner()}
        ${editing ? `<div class="editbar">Editing ${esc(kindMeta(editing.kind).label)} · rev ${esc(String(editing.revision != null ? editing.revision : "?"))}
          <button type="button" class="linkbtn" id="cancelEdit">cancel</button></div>` : ""}
        <div class="kinds" id="kinds">
          ${KINDS.map(k => `<button type="button" data-kind="${k.id}" class="${logForm.kind === k.id ? "on" : ""}">${k.label}</button>`).join("")}
        </div>
        <form class="form" id="logform">
          <label>When (ET)
            <input id="when" type="datetime-local" title="Eastern time" />
          </label>
          ${kindForm(logForm.kind)}
          <p class="hint" id="formhint" role="status"></p>
          <button class="primary" type="submit">${editing ? "Save edit" : centralMode() ? "Save entry" : "Save to pool (this browser)"}</button>
        </form>
        <h2>This day</h2>
        <div class="event-list">
          ${dayEvents.length ? dayEvents.map(e => `
            <article class="event ${e.status === "inferred" ? "draft" : ""}" data-id="${esc(e.id)}">
              <header>
                <span class="kind">${esc(kindMeta(e.kind).label)}</span>
                <span class="etime" title="Eastern time">${eventTimeLabel(e)}</span>
                <span class="badges">${eventBadges(e)}</span>
                <span class="ev-actions">
                  ${e.status === "inferred" ? `<button type="button" class="linkbtn" data-confirm="${esc(e.id)}" title="Keep this assistant entry in the log.">confirm</button>` : ""}
                  <button type="button" class="linkbtn" data-edit="${esc(e.id)}">edit</button>
                  <button type="button" class="linkbtn" data-del="${esc(e.id)}" title="Soft delete; reversible on the store.">delete</button>
                </span>
              </header>
              <div class="ev-body">${summarizeEvent(e)}</div>
            </article>`).join("") : `<p class="empty">Nothing logged. Blank means unknown — nothing is auto-zeroed.</p>`}
        </div>
        <h2>Add a field</h2>
        <form class="form" id="fieldform">
          <div class="add-field">
            <label>Key <input id="fkey" placeholder="gi.blood" required /></label>
            <label>Label <input id="flabel" placeholder="Blood in stool" /></label>
            <label>Type
              <select id="ftype">
                <option>number</option>
                <option>text</option>
                <option>bool</option>
                <option>scale10</option>
              </select>
            </label>
            <label>Unit <input id="funit" placeholder="mg, °C, …" /></label>
          </div>
          <p id="fieldhint" class="hint" role="status"></p>
          <button type="submit">Add field definition</button>
        </form>
        <p class="empty">Field defs: ${esc(extraList)}</p>
      `;
      const whenEl = root.querySelector("#when");
      whenEl.value = logForm.values.when || defaultWhen(date);
      restoreFormDraft(root);
      if (focusId) {
        const el = root.querySelector("#" + focusId);
        if (el) { try { el.focus(); if (focusPos != null && el.setSelectionRange) el.setSelectionRange(focusPos, focusPos); } catch {} }
      }
      root.querySelectorAll("#kinds [data-kind]").forEach(b => b.addEventListener("click", () => {
        captureFormDraft(root);
        logForm.kind = b.dataset.kind;
        logForm.edit = null;
        again();
      }));
      root.querySelectorAll("#bristol button, #ease button").forEach(b => b.addEventListener("click", () => {
        const seg = b.closest(".seg");
        logForm[seg.id === "bristol" ? "bristol" : "ease"] = Number(b.dataset.v);
        again();
      }));
      const gb = root.querySelector("#gbristol");
      if (gb) gb.querySelectorAll("button").forEach(b => b.addEventListener("click", () => {
        logForm.gi.bristol = logForm.gi.bristol === Number(b.dataset.v) ? 0 : Number(b.dataset.v);
        again();
      }));
      // symptom/GI chips: tapping the active chip clears it; nothing is preselected.
      root.querySelectorAll(".arearow .chip, .chiprow[data-gi-sym] .chip").forEach(b => {
        b.addEventListener("click", () => {
          captureFormDraft(root);
          const areaRow = b.closest(".arearow");
          if (areaRow) {
            const area = areaRow.dataset.area;
            const rrow = b.closest(".rrow");
            const cur = logForm.symptom.changes[area] || (logForm.symptom.changes[area] = {});
            if (rrow) {
              cur.regions = cur.regions || {};
              const r = rrow.dataset.region;
              if (cur.regions[r] === b.dataset.dir) delete cur.regions[r]; else cur.regions[r] = b.dataset.dir;
            } else {
              if (cur.overall === b.dataset.dir) delete cur.overall; else cur.overall = b.dataset.dir;
            }
          } else {
            const sym = b.dataset.sym;
            const list = logForm.kind === "symptom" ? logForm.symptom.symptoms : logForm.gi.symptoms;
            const i = list.indexOf(sym);
            if (i >= 0) list.splice(i, 1); else list.push(sym);
          }
          again();
        });
      });
      root.querySelectorAll(".region-toggle").forEach(b => b.addEventListener("click", () => {
        captureFormDraft(root);
        const a = b.dataset.area;
        logForm.symptomRegionsOpen[a] = !logForm.symptomRegionsOpen[a];
        again();
      }));
      const cancel = root.querySelector("#cancelEdit");
      if (cancel) cancel.addEventListener("click", () => {
        captureFormDraft(root);
        resetLogForm("note");
        localStorage.removeItem("constellation.logbook.draft.v1");
        again();
      });
      root.querySelectorAll("[data-confirm]").forEach(b => b.addEventListener("click", () => confirmEventAction(b.dataset.confirm, changed)));
      root.querySelectorAll("[data-edit]").forEach(b => b.addEventListener("click", () => {
        captureFormDraft(root);
        startEditEvent(b.dataset.edit);
        again();
      }));
      root.querySelectorAll("[data-del]").forEach(b => b.addEventListener("click", () => deleteEventAction(b.dataset.del, changed)));
      const retry = root.querySelector("#syncRetry");
      if (retry) retry.addEventListener("click", () => { flushPendingWrites().then(() => { logbookRefetch(); again(); }); });
      root.querySelector("#logform").addEventListener("submit", async e => {
        e.preventDefault();
        if (await submitEvent(root, root.querySelector("#formhint"))) changed();
      });
      root.querySelector("#fieldform").addEventListener("submit", async e => {
        e.preventDefault();
        const key = root.querySelector("#fkey").value.trim();
        if (!key) return;
        try {
          await saveFieldDefinition({ key, label: root.querySelector("#flabel").value.trim() || key,
            type: root.querySelector("#ftype").value, unit: root.querySelector("#funit").value.trim(), kinds: ["custom"] });
          logForm.kind = "custom";
          again();
        } catch (err) {
          root.querySelector("#fieldhint").textContent = "Field not saved. " + err.message;
        }
      });
    }

    // Local-mode defaults for the store-client actions; the central client block (appended after
    // this file in the built page, same shared scope) rebinds these to store-backed versions.
    let confirmEventAction = (id, done) => {
      const ev = events.find(x => x.id === id);
      if (ev) { ev.status = "confirmed"; persistLocal(); }
      done();
    };
    let deleteEventAction = (id, done) => {
      events = events.filter(x => x.id !== id);
      persistLocal();
      done();
    };
    let logbookSyncInit = async () => {};
    let logbookRefetch = async () => {
      if (logbookDrawer) renderLogbook(logbookDrawer.root, logbookDrawer.opts);
      notifyLogbookChange();
    };
    let flushPendingWrites = async () => {};

    // ------------------------------------------------------------- central store client
    // Rebinds the local-mode defaults above to store-backed versions. Installed only when the
    // API-served page loader set window.CONSTELLATION_LOGBOOK_API === true; every other context
    // (static files, file://, tests) keeps the honest browser-local pool.
    const API_EVENTS = "/api/events";
    const API_FIELDS = "/api/field_defs";
    const apiHeaders = { "Content-Type": "application/json", "X-Constellation": "events" };

    function loadPending() { return loadJSON(LS_PENDING, []); }
    function savePending(p) { saveJSON(LS_PENDING, p); }

    async function apiCall(url, opts = {}) {
      const res = await fetch(url, Object.assign({ headers: apiHeaders }, opts));
      if (!res.ok) throw new Error(`${opts.method || "GET"} ${url} -> ${res.status}`);
      return res.json();
    }

    async function fetchAllEvents() {
      const out = [];
      let cursor = null;
      do {
        const page = await apiCall(API_EVENTS + (cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""));
        out.push(...(page.events || []));
        cursor = page.next_cursor;
      } while (cursor);
      return out;
    }

    function applyServerEvent(ev) {
      if (!ev) return;
      const i = events.findIndex(x => x.id === ev.id);
      if (i >= 0) events[i] = ev; else events.push(ev);
      persistLocal();
    }

    function mergeFieldDefs(serverDefs) {
      const byKey = new Map();
      for (const f of serverDefs) byKey.set(f.key, f);
      for (const f of extraFields) if (!byKey.has(f.key)) byKey.set(f.key, f);
      return Array.from(byKey.values());
    }

    // Retry-stable POST body. ts_local is sent naive (server interprets ET and derives ts_utc),
    // so a stale ts_utc from a previous read can never ride along on an edit.
    function canonicalPostBody(ev, over = {}) {
      const body = {
        id: ev.id,
        kind: ev.kind,
        local_date: ev.local_date || String(ev.ts_local || "").slice(0, 10),
        ts_local: String(ev.ts_local || ""),
        payload: ev.payload || {},
        extra: ev.extra || {},
        tags: ev.tags || [],
        source: normalizeSource(ev.source),
        status: ev.status === "inferred" ? "inferred" : "confirmed"
      };
      if (ev.revision != null) body.revision = ev.revision;
      return Object.assign(body, over);
    }

    function queuePending(op) {
      const p = loadPending();
      p.push(op);
      savePending(p);
      logSync.queued = p.length;
    }

    // One-time legacy migration: upload the local pool insert-only, then custom field defs with
    // GET-first key dedup. LS_MIGRATED is set only after every batch succeeded; on failure the
    // original localStorage pool stays untouched and the drawer keeps working off it.
    async function migrateLocalPool() {
      if (loadJSON(LS_MIGRATED, null)) return;
      const local = loadJSON(LS_EVENTS, []);
      let i = 0;
      while (i < local.length) {
        const batch = [];
        let size = 0;
        while (i < local.length && batch.length < 100) {
          const s = JSON.stringify(local[i]).length;
          if (batch.length && size + s > 48000) break; // stay well under the 64 KiB body cap
          batch.push(local[i]); size += s; i++;
        }
        await apiCall(API_EVENTS + "/import", { method: "POST", body: JSON.stringify({ events: batch }) });
      }
      const remote = (await apiCall(API_FIELDS)).field_defs || [];
      const remoteKeys = new Set(remote.map(f => f.key));
      for (const f of extraFields) {
        if (f.key !== "custom.value" && !remoteKeys.has(f.key)) {
          await apiCall(API_FIELDS, { method: "POST", body: JSON.stringify(f) });
        }
      }
      saveJSON(LS_MIGRATED, 1);
    }

    function installCentralClient() {
      logbookSyncInit = async () => {
        try {
          await migrateLocalPool();
          const [serverEvents, serverFields] = await Promise.all([fetchAllEvents(), apiCall(API_FIELDS)]);
          events = serverEvents;
          extraFields = mergeFieldDefs(serverFields.field_defs || []);
          persistLocal(); // localStorage is a cache; the store is the pool of record
          logSync.state = "online";
        } catch (err) {
          logSync.state = "offline";
          logSync.error = String((err && err.message) || err);
        }
        await flushPendingWrites();
      };

      flushPendingWrites = async () => {
        const pending = loadPending();
        const still = [];
        let failed = false;
        for (const op of pending) {
          if (failed) { still.push(op); continue; }
          try {
            if (op.op === "delete") {
              await apiCall(`${API_EVENTS}/${encodeURIComponent(op.id)}?revision=${op.revision}`, { method: "DELETE" });
              events = events.filter(x => x.id !== op.id);
              persistLocal();
            } else {
              const r = await apiCall(API_EVENTS, { method: "POST", body: JSON.stringify(op.event) });
              applyServerEvent(r.event);
            }
          } catch (err) {
            failed = true;
            still.push(op);
          }
        }
        savePending(still);
        logSync.queued = still.length;
        // Only a write we actually made proves the store is reachable; an empty queue must not
        // flip a failed boot back to "online".
        logSync.state = failed ? "offline" : (pending.length ? "online" : logSync.state);
        if (still.length !== pending.length && logbookDrawer) {
          renderLogbook(logbookDrawer.root, logbookDrawer.opts);
        }
        notifyLogbookChange();
      };

      // Keep the last canonical state visible until a write is acknowledged. A failed
      // confirmation must not turn an inference into analysis input on this browser.
      confirmEventAction = async (id, done) => {
        const ev = events.find(x => x.id === id);
        if (!ev) return done();
        try {
          const r = await apiCall(API_EVENTS, { method: "POST", body: JSON.stringify(canonicalPostBody(ev, { status: "confirmed" })) });
          applyServerEvent(r.event);
          logSync.state = "online"; logSync.error = "";
        } catch (err) {
          logSync.state = "offline"; logSync.error = "Confirmation not verified. " + err.message;
        }
        done();
      };

      deleteEventAction = async (id, done) => {
        const ev = events.find(x => x.id === id);
        if (!ev) return done();
        try {
          if (ev.revision == null) throw new Error("Finish legacy migration before deleting this entry.");
          await apiCall(`${API_EVENTS}/${encodeURIComponent(id)}?revision=${ev.revision}`, { method: "DELETE" });
          events = events.filter(x => x.id !== id);
          persistLocal();
          logSync.state = "online"; logSync.error = "";
        } catch (err) {
          logSync.state = "offline"; logSync.error = "Deletion not verified. " + err.message;
        }
        done();
      };

      logbookRefetch = async () => {
        try {
          await migrateLocalPool();
          const fresh = await fetchAllEvents();
          events = fresh;
          extraFields = mergeFieldDefs((await apiCall(API_FIELDS)).field_defs || []);
          persistLocal();
          logSync.state = "online";
        } catch (err) {
          logSync.state = "offline";
        }
        if (logbookDrawer) renderLogbook(logbookDrawer.root, logbookDrawer.opts);
        notifyLogbookChange();
      };
    }
    if (centralMode()) installCentralClient();
