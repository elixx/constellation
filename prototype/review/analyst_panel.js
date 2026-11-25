// AI analyst panel. Self-contained: its script may run after deferred page data.
(() => {
  "use strict";
  try {
    function init() {
      const root = document.getElementById("analyst");
      const trigger = document.getElementById("btnAnalyst");
      if (!root || !trigger) return;
      const CHOICE_KEY = "constellation.analyst.choice";
      const NOT_SETUP = "The analyst isn't set up on this server yet.";
      const NETWORK = "Could not reach the Constellation server. Check the connection and try again.";
      const INVALID = "The server returned an invalid analyst response. Try again.";
      const MODE_EXPLAIN = "Explain · answers come from Constellation's docs, not your data";
      const MODE_PAGE = "Page · explains this section with the values it shows";
      const MODE_INSIGHTS = "Insights · a one-click digest of what stands out in your own data";
      const PLACEHOLDER_EXPLAIN = "Ask about Constellation's metrics or methods";
      const PLACEHOLDER_PAGE = "Ask about this section or its controls";
      const PLACEHOLDER_INSIGHTS = "Ask a follow-up about your data";
      const QUESTION_INSIGHTS = "What stands out?";
      const INSIGHTS_LOCAL = "Insights are only available with local providers. Choose a local provider and try again.";
      const INSIGHTS_LOCAL_PICK = "Insights are only available with local providers. Choose a local provider.";
      const INSIGHTS_UNAVAILABLE = "The insights digest isn't available on this page.";
      const INSIGHTS_NO_CONTEXT = "Could not build the insights digest right now. Try again.";
      const ERRORS = {
        bad_request: "The question or conversation is not valid. Use a question of 1–2000 characters.",
        unsupported_mode: "This server does not support Explain mode.",
        unknown_provider: "That provider is no longer configured. Reopen the page to refresh the picker.",
        unknown_model: "That model is no longer available. Choose another model.",
        busy: "Another question is being answered; try again in a moment.",
        provider_error: "The selected provider could not answer. Try again in a moment.",
        bad_answer: "The selected model did not return a usable answer. Try again.",
        disabled: NOT_SETUP,
        timeout: "The answer took too long. Try again; the model may still be loading.",
        not_implemented: NOT_SETUP,
        local_only: "Page mode is only available with local providers. Choose a local provider and try again."
      };
      let offered = [], serverDefault = null, providersReady = null;
      let enabled = false, pending = false, turns = [], savedCount = 0;
      let picking = false, currentSelection = null, drawerHiddenForPick = false, hoveredRoot = null;
      let currentInsights = null, insightsBuilding = false;
      let status;

      function hasAnalystSections() {
        return typeof window !== "undefined" && !!window.AnalystSections && typeof window.AnalystSections.list === "function";
      }
      function hasAnalystInsights() {
        return typeof window !== "undefined" && !!window.AnalystInsights && typeof window.AnalystInsights.build === "function";
      }
      function isNarrowScreen() {
        try {
          if (typeof window !== "undefined") {
            if (typeof window.innerWidth === "number" && window.innerWidth <= 480) return true;
            if (window.matchMedia && window.matchMedia("(max-width: 480px)").matches) return true;
          }
        } catch (_) {}
        return false;
      }

      function node(tag, text, parent, id, cls) {
        const el = document.createElement(tag);
        if (text !== null) el.textContent = text;
        if (id) el.id = id;
        if (cls) el.className = cls;
        if (parent) parent.appendChild(el);
        return el;
      }
      function button(text, parent, id) {
        const el = node("button", text, parent, id);
        el.setAttribute("type", "button");
        return el;
      }
      function announce(text) { status.textContent = text; }
      // Contain synchronous events and rejected promises, without logging questions or replies.
      function safe(fn) {
        return (...args) => {
          try {
            const result = fn(...args);
            if (result && typeof result.catch === "function") result.catch(failed);
          } catch (_) { failed(); }
        };
      }
      function failed() {
        try { announce("The analyst panel could not complete that action. Try again."); } catch (_) { /* isolated panel */ }
      }
      const heading = node("div", null, root, null, "analyst-heading");
      node("h2", "Ask the analyst", heading, "analystTitle");
      const close = button("Close", heading, "analystClose");
      close.setAttribute("aria-label", "Close analyst panel");
      root.setAttribute("aria-labelledby", "analystTitle");
      trigger.setAttribute("aria-expanded", String(!root.hidden));
      const modeEl = node("p", MODE_EXPLAIN, root, "analystMode", "analyst-mode");
      node("p", "Exploratory, not medical advice. The analyst explains Constellation's metrics and methods; it can't forecast symptoms or relapses.", root, "analystNote", "analyst-note");
      const picker = node("div", null, root, null, "analyst-picker");
      function select(label, id) {
        const lab = node("label", label, picker);
        const el = node("select", null, lab, id);
        lab.setAttribute("for", id);
        return el;
      }
      const provider = select("Provider", "analystProvider");
      const model = select("Model", "analystModel");

      // Pick mode & section controls; "What stands out?" insights digest
      const pickSection = node("div", null, root, "analystPickSection", "analyst-pick-section");
      const pickButtons = node("div", null, pickSection, "analystPickButtons", "analyst-pick-buttons");
      const pickBtn = button("Explain a section", pickButtons, "analystPick");
      pickBtn.setAttribute("aria-label", "Explain a section: outline a section on the page to explain");
      const insightsBtn = button("What stands out?", pickButtons, "analystInsights");
      insightsBtn.setAttribute("aria-label", "What stands out?: a digest of notable patterns in your own data");
      const keyboardPick = node("div", null, pickSection, "analystPickKeyboard", "analyst-pick-keyboard");
      const selectLabel = node("label", "Or choose a section", keyboardPick, null, "analyst-section-select-label");
      selectLabel.setAttribute("for", "analystSectionSelect");
      const sectionSelect = node("select", null, keyboardPick, "analystSectionSelect");
      const selectBtn = button("Select", keyboardPick, "analystSectionSelectBtn");

      const selectionChip = node("div", null, root, "analystSelection", "analyst-selection");
      selectionChip.hidden = true;
      const chipTitle = node("span", "", selectionChip, "analystSelectionTitle", "analyst-selection-title");
      const clearSelectionBtn = button("Clear", selectionChip, "analystSelectionClear");
      clearSelectionBtn.setAttribute("aria-label", "Clear selection");

      const privacyNote = node("p", "", root, "analystSelectionPrivacy", "analyst-selection-privacy");
      privacyNote.hidden = true;

      // Insights chip: the active digest's scope, exclusive with the section selection.
      const insightsChip = node("div", null, root, "analystInsightsChip", "analyst-insights-chip");
      insightsChip.hidden = true;
      const insightsChipTitle = node("span", "", insightsChip, "analystInsightsChipTitle", "analyst-insights-chip-title");
      const insightsClearBtn = button("Clear", insightsChip, "analystInsightsClear");
      insightsClearBtn.setAttribute("aria-label", "Clear the insights digest");
      const insightsPrivacy = node("p", "", root, "analystInsightsPrivacy", "analyst-selection-privacy");
      insightsPrivacy.hidden = true;

      const explainThisBtn = button("Explain this", root, "analystExplainThis");
      explainThisBtn.hidden = true;

      const transcript = node("div", null, root, "analystTurns", "analyst-turns");
      transcript.setAttribute("role", "region");
      transcript.setAttribute("aria-label", "Analyst conversation");
      const questionLabel = node("label", "Question", root, null, "analyst-question-label");
      questionLabel.setAttribute("for", "analystQuestion");
      const question = node("textarea", null, questionLabel, "analystQuestion");
      question.setAttribute("rows", "3");
      question.setAttribute("maxlength", "2000");
      question.setAttribute("placeholder", PLACEHOLDER_EXPLAIN);
      question.setAttribute("aria-describedby", "analystShortcut");
      node("p", "Ctrl+Enter or Cmd+Enter to send", root, "analystShortcut", "analyst-shortcut");
      const send = button("Send", root, "analystSend");
      status = node("div", "", root, "analystStatus", "analyst-status");
      status.setAttribute("role", "status");
      status.setAttribute("aria-live", "polite");
      status.setAttribute("aria-atomic", "true");
      const actions = node("div", null, root, null, "analyst-actions");
      const markdown = button("Export Markdown", actions, "analystExportMarkdown");
      const json = button("Export JSON", actions, "analystExportJSON");
      const clear = button("Clear", actions, "analystClear");
      const served = window.CONSTELLATION_SERVED === true;

      function currentProvider() {
        return offered.find(p => p.id === provider.value && p.status === "ok" && p.models.length);
      }
      function isProviderLocal() {
        const p = currentProvider();
        return !!(p && p.local === true);
      }
      function controls() {
        const p = currentProvider();
        const available = enabled && !!p && p.models.includes(model.value);
        const local = isProviderLocal();
        const pageModeBlocked = !!currentSelection && !local;
        const insightsBlocked = !!currentInsights && !local;

        provider.disabled = !enabled || pending;
        model.disabled = !available || pending;
        question.disabled = !available || pageModeBlocked || insightsBlocked;
        question.readOnly = pending;
        if (pending && document.activeElement === send && !question.disabled) question.focus();
        send.disabled = !available || pending || pageModeBlocked || insightsBlocked;
        explainThisBtn.disabled = !available || pending || pageModeBlocked;
        clear.disabled = pending || !turns.length;
        markdown.disabled = json.disabled = pending || !turns.length;

        const sectionsOk = enabled && hasAnalystSections();
        pickBtn.disabled = !sectionsOk || pending;
        sectionSelect.disabled = !sectionsOk || pending;
        selectBtn.disabled = !sectionsOk || pending;
        insightsBtn.disabled = !enabled || pending;
      }
      function disable() { enabled = false; controls(); }
      function httpError(r, body, mode) {
        const code = body && body.code;
        if (code === "disabled" || code === "not_implemented") disable();
        let message = null;
        if (code === "local_only" && mode === "insights") message = INSIGHTS_LOCAL;
        announce(r.status === 403
          ? "The server refused this request. Reload the served Constellation page and try again."
          : message || (Object.prototype.hasOwnProperty.call(ERRORS, code) ? ERRORS[code]
            : "The analyst could not answer. Try again in a moment."));
      }
      async function request(url, options, mode) {
        let r, body;
        try { r = await window.fetch(url, options); }
        catch (_) { announce(NETWORK); return null; }
        try { body = await r.json(); }
        catch (_) { announce(INVALID); return null; }
        if (!r.ok) { httpError(r, body, mode); return null; }
        if (!body || typeof body !== "object" || Array.isArray(body)) { announce(INVALID); return null; }
        return body;
      }
      function remembered() {
        try { return JSON.parse(window.localStorage.getItem(CHOICE_KEY)); }
        catch (_) { return null; }
      }
      function saveChoice() {
        try { window.localStorage.setItem(CHOICE_KEY, JSON.stringify({ provider: provider.value, model: model.value })); }
        catch (_) { /* Storage may be blocked; the choice still works in page memory. */ }
      }
      function pickModels(preferred) {
        const p = currentProvider();
        model.textContent = "";
        if (p) {
          p.models.forEach(name => { const o = node("option", name, model); o.value = name; });
          const candidates = [preferred, serverDefault && serverDefault.provider === p.id ? serverDefault.model : null, p.default_model];
          model.value = candidates.find(name => p.models.includes(name)) || p.models[0];
        }
        controls();
      }
      // Ask the server to load the chosen model and read the docs prompt now, so the first answer
      // doesn't wait a minute for both. Fire-and-forget: a failed warm-up changes nothing visible.
      let warmed = "";
      function warm() {
        const p = currentProvider();
        if (!enabled || !p || !p.models.includes(model.value)) return;
        const key = provider.value + "\n" + model.value;
        if (key === warmed) return;
        warmed = key;
        try {
          const sent = window.fetch("/api/analyst/warm", {
            method: "POST", headers: { "Content-Type": "application/json", "X-Constellation": "analyst" },
            body: JSON.stringify({ provider: provider.value, model: model.value })
          });
          if (sent && typeof sent.catch === "function") sent.catch(() => {});
        } catch (_) { /* warming is optional */ }
      }
      async function loadProviders() {
        announce("Loading analyst providers…");
        const data = await request("/api/analyst/providers", { method: "GET", cache: "no-store" });
        if (!data) return;
        if (data.enabled === false) { announce(NOT_SETUP); return; }
        if (data.enabled !== true || !Array.isArray(data.providers)) { announce(INVALID); return; }
        offered = data.providers.filter(p => p && typeof p.id === "string" && typeof p.label === "string" &&
          ["ok", "unreachable"].includes(p.status) && Array.isArray(p.models) && p.models.every(m => typeof m === "string" && m.length));
        serverDefault = data.default;
        provider.textContent = "";
        offered.forEach(p => {
          const o = node("option", p.label + (p.status === "unreachable" ? " (unreachable)" : ""), provider);
          o.value = p.id;
          o.disabled = p.status !== "ok" || !p.models.length;
        });
        const available = offered.filter(p => p.status === "ok" && p.models.length);
        const stored = remembered();
        const restored = stored && available.find(p => p.id === stored.provider && p.models.includes(stored.model));
        const chosen = restored || available.find(p => serverDefault && p.id === serverDefault.provider) || available[0];
        if (!chosen) { announce("No analyst providers with available models. Try again after a provider is reachable."); return; }
        provider.value = chosen.id;
        enabled = true;
        pickModels(restored ? stored.model : null);
        updateSectionList();
        announce("Ready for a question.");
        warm();
      }
      function hide() {
        stopPickMode();
        root.hidden = true;
        trigger.setAttribute("aria-expanded", "false");
        trigger.focus();
      }
      async function toggle() {
        if (!root.hidden) { hide(); return; }
        root.hidden = false;
        trigger.setAttribute("aria-expanded", "true");
        if (question.disabled) close.focus(); else question.focus();
        if (served && !providersReady) providersReady = loadProviders();
        if (providersReady) await providersReady;
        updateSectionList();
        if (!root.hidden && !question.disabled && document.activeElement === close) question.focus();
      }
      const pad = n => String(n).padStart(2, "0");
      // History text for a turn. An insights reply carries its digest too, so a follow-up
      // question sees the stand-outs and suggestions it refers to, not just the one-line overview.
      function historyContent(t) {
        if (t.role !== "assistant" || !t.insights) return t.content;
        const lines = [t.content];
        const tag = (label, cites) => "(" + label + (cites && cites.length ? "; " + cites.join(", ") : "") + ")";
        if (t.insights.stands_out.length) {
          lines.push("Stands out:");
          t.insights.stands_out.forEach(s => lines.push("- " + tag(s.strength, s.cites) + " " + s.text));
        }
        if (t.insights.suggestions.length) {
          lines.push("Suggestions:");
          t.insights.suggestions.forEach(g => lines.push("- " + tag(g.kind, g.cites) + " " + g.text));
        }
        return lines.join("\n");
      }

      // Local ISO 8601 with its actual offset; filenames use that same local clock.
      function timestamp(d = new Date()) {
        const offset = -d.getTimezoneOffset();
        return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}` +
          `${offset < 0 ? "-" : "+"}${pad(Math.floor(Math.abs(offset) / 60))}:${pad(Math.abs(offset) % 60)}`;
      }
      function citationText(c) {
        if (c.source === "page") return "This section";
        return `${c.id} · ${c.title} (${c.source})`;
      }
      // The page shows a short local clock time; the <time> element keeps the full ISO time.
      function shortTime(iso) {
        const d = new Date(iso);
        return Number.isFinite(d.getTime()) ? `${pad(d.getHours())}:${pad(d.getMinutes())}` : iso;
      }
      // Scroll a live element into view and highlight it briefly (refs, "Show me").
      function reveal(el) {
        if (typeof el.scrollIntoView === "function") {
          try { el.scrollIntoView({ behavior: "smooth", block: "nearest" }); }
          catch (_) { try { el.scrollIntoView(); } catch (__) {} }
        }
        try {
          el.classList.add("analyst-ref-highlight");
          window.setTimeout(safe(() => {
            try { el.classList.remove("analyst-ref-highlight"); } catch (_) {}
          }), 3000);
        } catch (_) {}
      }
      function showControl(sectionId, refId) {
        if (!sectionId || !refId || !hasAnalystSections() || typeof window.AnalystSections.resolveRef !== "function") {
          announce("That control isn't on the page right now.");
          return;
        }
        let el = null;
        try {
          el = window.AnalystSections.resolveRef(sectionId, refId);
        } catch (_) {}
        if (!el) {
          announce("That control isn't on the page right now.");
          return;
        }
        reveal(el);
      }
      // "Show me" for a digest target: the item's element inside its section, or the section
      // root when the element is gone. Locating never clicks or changes the page's own controls.
      function showInsightTarget(target) {
        if (!target || !target.section || !hasAnalystSections()) {
          announce("That section isn't on the page right now.");
          return;
        }
        let sectionRoot = null;
        try {
          const list = window.AnalystSections.list();
          const match = Array.isArray(list) ? list.find(s => s && s.id === target.section) : null;
          sectionRoot = match ? match.root : null;
        } catch (_) {}
        if (!sectionRoot) {
          announce("That section isn't on the page right now.");
          return;
        }
        let el = sectionRoot;
        if (target.element) {
          let inner = null;
          try { inner = document.getElementById(target.element); } catch (_) {}
          if (inner && sectionRoot.contains(inner)) el = inner;
        }
        reveal(el);
      }
      function appendTurn(turn, unverified = []) {
        const article = node("article", null, transcript, null,
          "analyst-turn" + (turn.role === "user" ? " analyst-user" : turn.abstain ? " analyst-decline" : ""));
        const meta = node("div", null, article, null, "analyst-turn-meta");
        node("strong", turn.role === "user" ? "You" : turn.abstain ? "Analyst · Declined" : "Analyst", meta);
        const time = node("time", shortTime(turn.at), meta);
        time.setAttribute("datetime", turn.at);
        node("p", turn.content, article, null, "analyst-text");
        if (turn.role === "assistant") {
          node("p", `Provider: ${turn.provider} · Model: ${turn.model}`, article, null, "analyst-provenance");
          if (turn.citations.length) {
            const list = node("ul", null, article, null, "analyst-citations");
            turn.citations.forEach(c => node("li", citationText(c), list));
          }
          if (turn.insights) {
            // Insights digest: text-only rows; "Show me" only where a cited item has a target.
            const digest = node("div", null, article, null, "analyst-insights-digest");
            const targets = new Map(turn.insights.targets.map(t => [t.id, t]));
            turn.insights.stands_out.forEach(s => {
              const row = node("div", null, digest, null, "analyst-standout");
              node("span", s.strength, row, null, "analyst-standout-strength analyst-strength-" + s.strength);
              node("span", s.text, row, null, "analyst-standout-text");
              let target = null;
              for (const id of s.cites) {
                if (targets.has(id)) { target = targets.get(id); break; }
              }
              if (target) {
                const btn = button("Show me", row, null);
                btn.className = "analyst-show-btn";
                btn.setAttribute("aria-label", "Show me: " + target.label);
                btn.addEventListener("click", safe(() => showInsightTarget(target)));
              }
            });
            turn.insights.suggestions.forEach(g => {
              const row = node("div", null, digest, null, "analyst-suggestion");
              node("span", g.kind === "app" ? "In the app" : "Worth trying or watching", row, null, "analyst-suggestion-kind");
              node("span", g.text, row, null, "analyst-suggestion-text");
            });
          }
          if (turn.ui_refs && turn.ui_refs.length) {
            const refBox = node("div", null, article, null, "analyst-ui-refs");
            turn.ui_refs.forEach(r => {
              const btn = button(`Show me: ${r.label}`, refBox, null);
              btn.className = "analyst-ref-btn";
              btn.addEventListener("click", safe(() => {
                showControl(turn.selection && turn.selection.id, r.id);
              }));
            });
          }
          if (!turn.verified) node("p", "Caution: the docs did not verify all values or citations." +
            (unverified.length ? " Unverified: " + unverified.join(", ") + "." : ""), article, null, "analyst-caution");
        }
      }
      function validAnswer(data) {
        if (!(data && ["explain", "page", "insights"].includes(data.mode) && typeof data.answer === "string" &&
          typeof data.provider === "string" && typeof data.model === "string" &&
          typeof data.abstain === "boolean" && typeof data.verified === "boolean" &&
          typeof data.answered_at === "string" && Number.isFinite(Date.parse(data.answered_at)) &&
          Array.isArray(data.unverified) && data.unverified.every(v => typeof v === "string") &&
          Array.isArray(data.citations) && data.citations.every(c => c &&
            ["id", "title", "source"].every(k => typeof c[k] === "string")) &&
          (!data.ui_refs || (Array.isArray(data.ui_refs) && data.ui_refs.every(r => r &&
            typeof r.id === "string" && typeof r.label === "string"))))) return false;
        // Insights digest: optional but validated when present, like ui_refs.
        if (data.stands_out !== undefined && !(Array.isArray(data.stands_out) && data.stands_out.every(s =>
          s && typeof s.text === "string" && ["strong", "moderate", "weak"].includes(s.strength) &&
          Array.isArray(s.cites) && s.cites.every(c => typeof c === "string")))) return false;
        if (data.suggestions !== undefined && !(Array.isArray(data.suggestions) && data.suggestions.every(g =>
          g && typeof g.text === "string" && ["app", "habit"].includes(g.kind) &&
          Array.isArray(g.cites) && g.cites.every(c => typeof c === "string")))) return false;
        if (data.targets !== undefined && !(Array.isArray(data.targets) && data.targets.every(t =>
          t && typeof t.id === "string" && typeof t.label === "string" && typeof t.section === "string" &&
          (t.element === null || typeof t.element === "string")))) return false;
        return true;
      }

      function updateSectionList() {
        sectionSelect.textContent = "";
        const def = node("option", "Choose a section…", sectionSelect);
        def.value = "";
        if (!hasAnalystSections()) {
          sectionSelect.disabled = true;
          selectBtn.disabled = true;
          pickBtn.disabled = true;
          return;
        }
        try {
          const list = window.AnalystSections.list();
          if (!Array.isArray(list) || !list.length) {
            sectionSelect.disabled = true;
            selectBtn.disabled = true;
            return;
          }
          list.forEach(s => {
            const o = node("option", s.title, sectionSelect);
            o.value = s.id;
          });
          sectionSelect.disabled = !enabled || pending;
          selectBtn.disabled = !enabled || pending;
          pickBtn.disabled = !enabled || pending;
        } catch (_) {
          sectionSelect.disabled = true;
          selectBtn.disabled = true;
          pickBtn.disabled = true;
        }
      }

      function renderSelection() {
        // The section selection and the insights chip are exclusive; neither wins here.
        if (currentSelection) {
          selectionChip.hidden = false;
          chipTitle.textContent = "Selected: " + currentSelection.title;
          privacyNote.hidden = false;
          explainThisBtn.hidden = false;
          const p = currentProvider();
          if (isProviderLocal()) {
            privacyNote.textContent = `Page mode sends this section's values to ${p ? p.label : "the selected provider"}.`;
          } else {
            privacyNote.textContent = "Page mode is only available with local providers. Choose a local provider.";
          }
          modeEl.textContent = MODE_PAGE;
          question.setAttribute("placeholder", PLACEHOLDER_PAGE);
        } else {
          selectionChip.hidden = true;
          chipTitle.textContent = "";
          privacyNote.hidden = true;
          privacyNote.textContent = "";
          explainThisBtn.hidden = true;
        }
        if (currentInsights) {
          insightsChip.hidden = false;
          insightsChipTitle.textContent = currentInsights.title;
          insightsPrivacy.hidden = false;
          const p = currentProvider();
          if (isProviderLocal()) {
            insightsPrivacy.textContent = `These values go to ${p ? p.label : "the selected provider"}.`;
          } else {
            insightsPrivacy.textContent = INSIGHTS_LOCAL_PICK;
          }
          modeEl.textContent = MODE_INSIGHTS;
          question.setAttribute("placeholder", PLACEHOLDER_INSIGHTS);
        } else {
          insightsChip.hidden = true;
          insightsChipTitle.textContent = "";
          insightsPrivacy.hidden = true;
          insightsPrivacy.textContent = "";
        }
        if (!currentSelection && !currentInsights) {
          modeEl.textContent = MODE_EXPLAIN;
          question.setAttribute("placeholder", PLACEHOLDER_EXPLAIN);
        }
        controls();
      }

      function selectSection(item) {
        stopPickMode();
        currentSelection = { id: item.id, title: item.title };
        currentInsights = null;
        renderSelection();
        announce(`Selected: ${item.title}. Ready to explain.`);
        if (isProviderLocal()) {
          explainThisBtn.focus();
        } else {
          announce("Page mode is only available with local providers.");
        }
      }

      function clearSelection() {
        currentSelection = null;
        renderSelection();
        announce("Selection cleared.");
        pickBtn.focus();
      }

      // Insights digest: one click builds the bundle, pins it as this conversation's
      // context, and asks the fixed question. Follow-ups reuse the bundle until the chip is cleared.
      function insightsChipTitleFor(context) {
        return `Insights: last ${context.range_days} nights · ${Array.isArray(context.items) ? context.items.length : 0} items`;
      }
      async function runInsights() {
        if (pending || insightsBuilding || insightsBtn.disabled) return;
        stopPickMode();
        if (!isProviderLocal()) { announce(INSIGHTS_LOCAL); return; }
        if (!hasAnalystInsights()) { announce(INSIGHTS_UNAVAILABLE); return; }
        insightsBuilding = true;
        try {
          let built = null;
          try { built = await window.AnalystInsights.build(); }
          catch (_) { built = null; }
          const context = built && typeof built === "object" ? built.context : null;
          if (!context || typeof context !== "object") { announce(INSIGHTS_NO_CONTEXT); return; }
          currentSelection = null;
          currentInsights = { context, title: insightsChipTitleFor(context) };
          renderSelection();
          await ask(QUESTION_INSIGHTS);
        } finally {
          insightsBuilding = false;
        }
      }
      function clearInsights() {
        currentInsights = null;
        renderSelection();
        announce("Insights digest cleared.");
        if (insightsBtn && !insightsBtn.disabled) insightsBtn.focus();
      }

      function onPointerMove(ev) {
        if (!picking) return;
        if (root.contains(ev.target)) {
          if (hoveredRoot) {
            try { hoveredRoot.classList.remove("analyst-pick-highlight"); } catch (_) {}
            hoveredRoot = null;
          }
          return;
        }
        let hit = null;
        try {
          hit = window.AnalystSections && window.AnalystSections.fromElement ? window.AnalystSections.fromElement(ev.target) : null;
        } catch (_) {}
        const newRoot = hit ? hit.root : null;
        if (newRoot !== hoveredRoot) {
          if (hoveredRoot) {
            try { hoveredRoot.classList.remove("analyst-pick-highlight"); } catch (_) {}
          }
          hoveredRoot = newRoot;
          if (hoveredRoot) {
            try { hoveredRoot.classList.add("analyst-pick-highlight"); } catch (_) {}
          }
        }
      }

      function onPickClick(ev) {
        if (!picking) return;
        if (root.contains(ev.target)) return;
        ev.preventDefault();
        ev.stopPropagation();
        if (typeof ev.stopImmediatePropagation === "function") ev.stopImmediatePropagation();
        let hit = null;
        try {
          hit = window.AnalystSections && window.AnalystSections.fromElement ? window.AnalystSections.fromElement(ev.target) : null;
        } catch (_) {}
        if (hit) {
          selectSection(hit);
        }
      }

      function onPickTouch(ev) {
        if (!picking) return;
        if (root.contains(ev.target)) return;
        ev.preventDefault();
        ev.stopPropagation();
        if (typeof ev.stopImmediatePropagation === "function") ev.stopImmediatePropagation();
        let hit = null;
        try {
          hit = window.AnalystSections && window.AnalystSections.fromElement ? window.AnalystSections.fromElement(ev.target) : null;
        } catch (_) {}
        if (hit) {
          selectSection(hit);
        }
      }

      function startPickMode() {
        if (!hasAnalystSections() || typeof window.AnalystSections.fromElement !== "function") {
          announce("Section picking is unavailable.");
          return;
        }
        picking = true;
        updateSectionList();
        if (isNarrowScreen()) {
          root.hidden = true;
          trigger.setAttribute("aria-expanded", "false");
          drawerHiddenForPick = true;
        }
        announce("Pick mode active: move pointer over the page and click a section to select it. Press Escape to cancel.");
        document.addEventListener("pointermove", onPointerMove, true);
        document.addEventListener("mousemove", onPointerMove, true);
        document.addEventListener("click", onPickClick, true);
        document.addEventListener("touchend", onPickTouch, true);
      }

      function stopPickMode() {
        picking = false;
        if (hoveredRoot) {
          try { hoveredRoot.classList.remove("analyst-pick-highlight"); } catch (_) {}
          hoveredRoot = null;
        }
        if (typeof document.removeEventListener === "function") {
          try {
            document.removeEventListener("pointermove", onPointerMove, true);
            document.removeEventListener("mousemove", onPointerMove, true);
            document.removeEventListener("click", onPickClick, true);
            document.removeEventListener("touchend", onPickTouch, true);
          } catch (_) {}
        }
        if (drawerHiddenForPick) {
          root.hidden = false;
          trigger.setAttribute("aria-expanded", "true");
          drawerHiddenForPick = false;
        }
      }

      function cancelPick() {
        stopPickMode();
        announce("Section picking cancelled.");
        if (pickBtn && !pickBtn.disabled) pickBtn.focus();
      }

      async function ask(customQuestion) {
        if (pending || question.disabled) return;
        const isPage = !!currentSelection;
        const isInsights = !!currentInsights;
        if (isPage && !isProviderLocal()) {
          announce("Page mode is only available with local providers.");
          return;
        }
        if (isInsights && !isProviderLocal()) {
          announce(INSIGHTS_LOCAL);
          return;
        }
        const content = typeof customQuestion === "string" ? customQuestion.trim() : question.value.trim();
        if (!content) { announce("Enter a question first."); question.focus(); return; }
        if (content.length > 2000) { announce("Keep the question to 2000 characters or fewer."); question.focus(); return; }

        let context = undefined;
        let activeSelection = null;
        if (isPage) {
          if (!hasAnalystSections() || typeof window.AnalystSections.capture !== "function") {
            announce("Section picking is unavailable.");
            return;
          }
          let rootEl = null;
          try {
            const list = window.AnalystSections.list ? window.AnalystSections.list() : [];
            const match = list.find(s => s.id === currentSelection.id);
            rootEl = match ? match.root : null;
          } catch (_) {}
          let highlighted = "";
          try {
            if (typeof window.AnalystSections.highlightedText === "function") {
              highlighted = window.AnalystSections.highlightedText(rootEl);
            }
          } catch (_) {}
          let captured;
          try {
            captured = window.AnalystSections.capture(currentSelection.id, { highlightedText: highlighted });
          } catch (_) {
            announce("This section couldn't be described.");
            return;
          }
          if (!captured || captured.error) {
            announce((captured && captured.error) || "That section isn't on the page any more.");
            return;
          }
          activeSelection = { id: currentSelection.id, title: currentSelection.title };
          try {
            context = window.AnalystSections.pageContext(captured.selection);
          } catch (_) {
            announce("Could not build page context for this section.");
            return;
          }
        }
        if (isInsights) {
          context = currentInsights.context;
        }

        const user = { role: "user", content, at: timestamp() };
        const body = {
          mode: isPage ? "page" : isInsights ? "insights" : "explain",
          provider: provider.value,
          model: model.value,
          question: content,
          history: turns.slice(-12).map(t => ({ role: t.role, content: historyContent(t).slice(0, 4000) }))
        };
        if (context !== undefined) {
          body.context = context;
        }

        pending = true;
        controls();
        const started = Date.now();
        const thinking = () => {
          const seconds = Math.floor((Date.now() - started) / 1000);
          announce(`Thinking… ${seconds}s` + (seconds >= 10 ? " · The first answer after the model loads can take a minute or two." : ""));
        };
        let timer;
        try {
          thinking();
          timer = window.setInterval(safe(thinking), 1000);
          const data = await request("/api/analyst/ask", {
            method: "POST", headers: { "Content-Type": "application/json", "X-Constellation": "analyst" },
            body: JSON.stringify(body)
          }, body.mode);
          if (!data) return;
          if (!validAnswer(data)) { announce(INVALID); return; }
          const reply = {
            role: "assistant", content: data.answer, at: data.answered_at,
            provider: data.provider, model: data.model, abstain: data.abstain, verified: data.verified,
            citations: data.citations.map(c => ({ id: c.id, title: c.title, source: c.source }))
          };
          if (isPage && activeSelection) {
            reply.selection = { id: activeSelection.id, title: activeSelection.title };
          }
          if (isInsights) {
            // The digest travels with the turn; exports keep it, never the bundle itself.
            reply.insights = {
              title: currentInsights.title,
              stands_out: (Array.isArray(data.stands_out) ? data.stands_out : [])
                .map(s => ({ text: s.text, strength: s.strength, cites: s.cites.slice() })),
              suggestions: (Array.isArray(data.suggestions) ? data.suggestions : [])
                .map(g => ({ text: g.text, kind: g.kind, cites: g.cites.slice() })),
              targets: (Array.isArray(data.targets) ? data.targets : [])
                .map(t => ({ id: t.id, label: t.label, section: t.section, element: t.element === null ? null : t.element }))
            };
          }
          if (Array.isArray(data.ui_refs)) {
            reply.ui_refs = data.ui_refs.map(r => ({ id: r.id, label: r.label }));
          }
          // Only completed pairs enter history. A failed question stays in the box for retry,
          // never producing consecutive user messages or silently re-sending failed questions.
          turns.push(user, reply);
          appendTurn(user);
          appendTurn(reply, data.unverified);
          question.value = "";
          announce(data.abstain ? "The analyst declined this question." : "Answer ready.");
        } finally {
          if (timer !== undefined) window.clearInterval(timer);
          pending = false;
          controls();
        }
      }
      function dirty() { return turns.length > savedCount; }
      function exportConversation(kind) {
        if (pending || !turns.length) return;
        const now = new Date();
        const name = `constellation-analyst-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}.${kind}`;
        let text;
        if (kind === "json") {
          const jsonTurns = turns.map(t => {
            const out = { role: t.role, content: t.content, at: t.at };
            if (t.role === "assistant") {
              out.provider = t.provider;
              out.model = t.model;
              out.abstain = t.abstain;
              out.verified = t.verified;
              out.citations = t.citations;
              if (t.selection) {
                out.selection = { id: t.selection.id, title: t.selection.title };
              }
              if (t.insights) {
                // The digest's shape, not the raw bundle: values and notes stay in the browser.
                out.insights = {
                  title: t.insights.title,
                  stands_out: t.insights.stands_out.map(s => ({ text: s.text, strength: s.strength })),
                  suggestions: t.insights.suggestions.map(g => ({ text: g.text, kind: g.kind }))
                };
              }
            }
            return out;
          });
          text = JSON.stringify({ format: "constellation-analyst-conversation", version: 1,
            exported_at: timestamp(now), turns: jsonTurns }, null, 2) + "\n";
        } else {
          const lines = ["# Constellation analyst conversation", "", "Exported: " + timestamp(now), ""];
          turns.forEach(t => {
            lines.push(`## ${t.role === "user" ? "You" : "Analyst"} · ${t.at}`, "", t.content, "");
            if (t.role === "assistant") {
              lines.push(`Provider: ${t.provider} · Model: ${t.model}`, `Abstain: ${t.abstain} · Verified: ${t.verified}`);
              if (t.selection) lines.push(`Selection: ${t.selection.title}`);
              if (t.insights) {
                lines.push(t.insights.title);
                if (t.insights.stands_out.length) {
                  lines.push("", "Stand-outs:", ...t.insights.stands_out.map(s => `- [${s.strength}] ${s.text}`));
                }
                if (t.insights.suggestions.length) {
                  lines.push("", "Suggestions:", ...t.insights.suggestions.map(g => `- [${g.kind}] ${g.text}`));
                }
              }
              lines.push("");
              if (t.citations.length) lines.push("Citations:", ...t.citations.map(c => "- " + citationText(c)), "");
            }
          });
          text = lines.join("\n");
        }
        let url, link;
        try {
          const blob = new window.Blob([text], { type: kind === "json" ? "application/json;charset=utf-8" : "text/markdown;charset=utf-8" });
          url = window.URL.createObjectURL(blob);
          link = node("a", null, root);
          link.href = url;
          link.download = name;
          link.hidden = true;
          link.click();
          savedCount = turns.length;
          announce("Conversation exported. New answers will need another export.");
        } catch (_) {
          announce("Could not export the conversation. Check browser downloads and try again.");
        } finally {
          if (link) link.remove();
          // Let the browser start consuming the Blob before releasing its URL.
          if (url) window.setTimeout(safe(() => window.URL.revokeObjectURL(url)), 1000);
        }
      }
      function clearConversation() {
        if (pending || !turns.length) return;
        if (dirty() && !window.confirm("Clear this conversation? Unexported turns will be lost.")) return;
        turns = [];
        savedCount = 0;
        transcript.textContent = "";
        controls();
        announce("Conversation cleared.");
        if (!question.disabled) question.focus();
      }
      trigger.addEventListener("click", safe(toggle));
      close.addEventListener("click", safe(hide));
      document.addEventListener("keydown", safe(ev => {
        if (ev.key === "Escape") {
          if (picking) {
            ev.preventDefault();
            ev.stopPropagation();
            cancelPick();
            return;
          }
          if (!root.hidden) {
            ev.preventDefault();
            hide();
            return;
          }
        }
      }));
      provider.addEventListener("change", safe(() => { pickModels(); saveChoice(); warm(); renderSelection(); }));
      model.addEventListener("change", safe(() => { controls(); saveChoice(); warm(); }));
      send.addEventListener("click", safe(() => ask()));
      question.addEventListener("keydown", safe(ev => {
        if (ev.key === "Enter" && (ev.ctrlKey || ev.metaKey) && !ev.isComposing) { ev.preventDefault(); return ask(); }
      }));
      pickBtn.addEventListener("click", safe(startPickMode));
      insightsBtn.addEventListener("click", safe(runInsights));
      insightsClearBtn.addEventListener("click", safe(clearInsights));
      selectBtn.addEventListener("click", safe(() => {
        const chosenId = sectionSelect.value;
        if (!chosenId) {
          announce("Choose a section from the list first.");
          sectionSelect.focus();
          return;
        }
        const list = hasAnalystSections() ? window.AnalystSections.list() : [];
        const match = list.find(s => s.id === chosenId);
        if (match) {
          selectSection(match);
        } else {
          announce("That section is no longer available.");
        }
      }));
      clearSelectionBtn.addEventListener("click", safe(clearSelection));
      explainThisBtn.addEventListener("click", safe(() => ask("Explain this selection.")));
      markdown.addEventListener("click", safe(() => exportConversation("md")));
      json.addEventListener("click", safe(() => exportConversation("json")));
      clear.addEventListener("click", safe(clearConversation));
      window.addEventListener("beforeunload", safe(ev => {
        if (dirty()) { ev.preventDefault(); ev.returnValue = ""; }
      }));
      controls();
      if (!served) announce("The analyst needs the Constellation server.");
    }
    // The served loader may execute us after DOMContentLoaded has already fired.
    const boot = () => { try { init(); } catch (_) { /* Do not break the review page. */ } };
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot, { once: true });
    else boot();
  } catch (_) { /* Optional panel failure must never escape into the page's scripts. */ }
})();
