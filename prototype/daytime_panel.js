/* Daytime lab panel: UI wiring.
 * Mechanical UI wiring over pure DaytimeAnalysis engine.
 * No medical recommendations or health classification.
 */
(() => {
  'use strict';

  function initLabState() {
    if (!state.lab) {
      state.lab = {
        metric: (typeof DAYTIME_RULES !== 'undefined' && DAYTIME_RULES.candidates && DAYTIME_RULES.candidates[0]) || 'x_sed_bouts_60',
        outcome: '',
        mode: 'prior',
        baselineDays: 28
      };
    }
  }

  function getLabSeriesMap(key) {
    if (!key) return {};
    if (key.startsWith('x_')) {
      const rawId = key.slice(2);
      if (DX && DX.daily && DX.daily[rawId]) {
        return DX.daily[rawId];
      }
    }
    const map = {};
    for (let i = 0; i < ALL_DATES.length; i++) {
      const d = ALL_DATES[i];
      const v = seriesValue(d, key);
      if (typeof v === 'number' && Number.isFinite(v)) {
        map[d] = v;
      }
    }
    return map;
  }

  function getLabSeriesMaps() {
    initLabState();
    const maps = {};
    const keys = new Set();
    if (typeof DAYTIME_RULES !== 'undefined') {
      (DAYTIME_RULES.candidates || []).forEach(k => keys.add(k));
      (DAYTIME_RULES.outcomes || []).forEach(o => keys.add(o.key));
    }
    if (state.lab.outcome) keys.add(state.lab.outcome);
    if (state.lab.metric) keys.add(state.lab.metric);
    for (const k of keys) {
      maps[k] = getLabSeriesMap(k);
    }
    return maps;
  }
  globalThis.getLabSeriesMaps = getLabSeriesMaps;

  function daytimeLabPanel(date) {
    initLabState();
    const maps = getLabSeriesMaps();
    const candKeys = (typeof DAYTIME_RULES !== 'undefined' && DAYTIME_RULES.candidates) || [];
    const baselineWindows = (typeof DAYTIME_RULES !== 'undefined' && DAYTIME_RULES.baselineWindows) || [28, 60, 90];
    const historyDays = (typeof DAYTIME_RULES !== 'undefined' && DAYTIME_RULES.historyDays) || 180;
    const minPairs = (typeof DAYTIME_RULES !== 'undefined' && DAYTIME_RULES.minPairs) || 20;
    const minEffective = (typeof DAYTIME_RULES !== 'undefined' && DAYTIME_RULES.minEffective) || 10;
    const qThreshold = (typeof DAYTIME_RULES !== 'undefined' && DAYTIME_RULES.qThreshold) || 0.1;
    const minEffect = (typeof DAYTIME_RULES !== 'undefined' && DAYTIME_RULES.minEffect) || 0.3;

    // --- 1. Metric select & Current value summary ---
    const curMetric = state.lab.metric || candKeys[0];
    const metricDef = DEF[curMetric.replace(/^x_/, '')] || SER[curMetric];
    const curVal = (maps[curMetric] && maps[curMetric][date] != null) ? maps[curMetric][date] : null;
    const curValFormatted = curVal != null ? (metricDef ? fmtDef(metricDef, curVal) : fmt(curVal, 1)) : '—';
    const metricTip = metricDef ? (metricDef.tip || metricDef.method || metricDef.label || '') : 'Definition unavailable';

    const metricOptions = candKeys.map(k => {
      const def = DEF[k.replace(/^x_/, '')] || SER[k];
      const label = def ? (def.label || k) : `${k} (unavailable)`;
      const u = def ? (typeof displayUnit === 'function' ? displayUnit(def) : (def.unit || '')) : '';
      const unit = u ? ` (${u})` : '';
      return `<option value="${esc(k)}" ${k === curMetric ? 'selected' : ''}>${esc(k)} · ${esc(label)}${esc(unit)}</option>`;
    }).join('');

    // --- 2. Baseline Inspector table (28, 60, 90d) ---
    const baselineRows = baselineWindows.map(days => {
      const b = (typeof DaytimeAnalysis !== 'undefined' && DaytimeAnalysis.baseline)
        ? DaytimeAnalysis.baseline(maps[curMetric] || {}, date, days)
        : { n: 0, required: Math.max(14, Math.ceil(days / 2)), days, coverage: 0, median: null, rsd: null, z: null, status: 'insufficient', from: '', to: '' };

      const covPct = Math.round((b.coverage || 0) * 100);
      const medStr = b.median != null ? (metricDef ? fmtDef(metricDef, b.median) : fmt(b.median, 1)) : '—';
      const rsdVal = b.rsd != null && metricDef && typeof displaySpread === 'function' ? displaySpread(metricDef, b.rsd) : b.rsd;
      const rsdStr = rsdVal != null ? fmt(rsdVal, 2) : '—';
      const zStr = b.status === 'ok' ? sgn(b.z, 2) : (b.status === 'zero_mad' ? 'undefined' : '—');

      return `<tr>
        <td><b>${b.days}d</b> <small class="text-faint">(${esc(b.from)} → ${esc(b.to)})</small></td>
        <td class="num">${b.n} / ${b.required}</td>
        <td class="num">${covPct}%</td>
        <td class="num">${esc(medStr)}</td>
        <td class="num">${esc(rsdStr)}</td>
        <td class="num">${esc(zStr)}</td>
        <td><span class="lab-status lab-status-${b.status}">${esc(b.status)}</span></td>
      </tr>`;
    }).join('');

    // --- 3. Suggested Outcomes ---
    const sugList = (typeof DaytimeAnalysis !== 'undefined' && DaytimeAnalysis.suggestOutcomes && typeof DAYTIME_RULES !== 'undefined')
      ? DaytimeAnalysis.suggestOutcomes(maps, date, DAYTIME_RULES)
      : [];

    const sugCards = sugList.map(sug => {
      const sDef = SER[sug.key] || DEF[sug.key.replace(/^x_/, '')];
      const sLabel = sDef ? sDef.label : sug.key;
      const isSelected = state.lab.outcome === sug.key;
      return `<div class="sug-item">
        <div class="sug-head">
          <b>${esc(sLabel)}</b>
          <small>${esc(sug.key)}</small>
        </div>
        <div class="sug-reason">${esc(sug.reason)}</div>
        <div class="sug-footer">
          <span class="sug-count">${sug.n} / ${sug.required} req</span>
          ${sug.eligible
            ? `<button type="button" class="btn-sug" data-outcome="${esc(sug.key)}">${isSelected ? 'Selected' : 'Select'}</button>`
            : `<span class="sug-ineligible">Insufficient (${sug.n} &lt; ${sug.required})</span>`
          }
        </div>
      </div>`;
    }).join('');

    // --- 4. Outcome Scan Results ---
    let scanHtml = '';
    let scanResult = null;
    const selectedOutcome = state.lab.outcome;

    if (!selectedOutcome) {
      scanHtml = `<p class="lab-empty">Choose an outcome above to scan associations against the 14 daytime candidates.</p>`;
    } else {
      const outDef = SER[selectedOutcome] || DEF[selectedOutcome.replace(/^x_/, '')];
      const outcomeLabel = outDef ? outDef.label : selectedOutcome;

      if (typeof DaytimeAnalysis !== 'undefined' && DaytimeAnalysis.scan && typeof DAYTIME_RULES !== 'undefined') {
        scanResult = DaytimeAnalysis.scan(maps, selectedOutcome, date, {
          candidates: candKeys,
          lags: DAYTIME_RULES.lags || [0, 1, 2],
          mode: state.lab.mode || 'prior',
          historyDays: historyDays,
          mechanical: mechanical,
          minPairs: minPairs,
          minEffective: minEffective,
          baselineDays: state.lab.baselineDays || 28
        });
      }

      if (!scanResult || scanResult.rows.length === 0) {
        scanHtml = `<p class="lab-empty">No candidate pairings available for outcome ${esc(selectedOutcome)} (all candidate metrics were mechanical or excluded).</p>`;
      } else {
        const allSkipped = scanResult.rows.every(r => r.status !== 'ok');
        const warnNote = allSkipped
          ? `<p class="note lab-warn">No inferential result is available across ${scanResult.rows.length} pairings: inspect each status (insufficient pairs, constant values, low effective N, or unavailable adjacent-day autocorrelation). Minimum ${minPairs} pairs and ${minEffective} effective N are required.</p>`
          : '';

        if (typeof window !== "undefined") {
          window.__lastLabScan = {
            scanResult,
            selectedOutcome,
            historyDays,
            baselineDays: state.lab.baselineDays || 28,
            mode: state.lab.mode || 'prior'
          };
        }
        const tableRows = scanResult.rows.map((row, i) => {
          const cDef = DEF[row.x.replace(/^x_/, '')] || SER[row.x];
          const cLabel = cDef ? cDef.label : row.x;
          const sx = SER[row.x] || { grain: 'day' };
          const sy = SER[selectedOutcome] || { grain: 'day' };
          const pShort = pairShort(sx, sy, row.lag);
          const o = order(sx, sy, row.lag);
          const oTxt = orderText(o);
          const isPass = DaytimeAnalysis.associationPass(row, DAYTIME_RULES);

          const cUnit = cDef ? (typeof displayUnit === 'function' ? displayUnit(cDef) : (cDef.unit || '')) : '';
          return `<tr data-cand="${esc(row.x)}" data-lag="${row.lag}" class="${isPass ? 'pass' : ''}">
            <td><span class="cand-key" hidden>${esc(row.x)}</span>${esc(cLabel)}${cUnit ? ' <small class="text-faint">(' + esc(cUnit) + ')</small>' : ''}</td>
            <td><span title="${esc(oTxt)}">${esc(pShort)}</span>${o < 0 ? ' <em class="rev">rev</em>' : ''}</td>
            <td class="num ${row.rho != null ? (row.rho > 0 ? 'pos' : 'neg') : ''}">${row.rho != null ? (row.rho === 0 ? "0.00" : sgn(row.rho, 2)) : '—'}</td>
            <td class="num">${row.p != null ? (row.p === 0 ? "0.000" : fmtP(row.p)) : '—'}</td>
            <td class="num">${row.q != null ? (row.q === 0 ? "0.000" : fmtP(row.q)) : '—'}</td>
            <td class="num">${row.n}</td>
            <td class="num">${row.neff == null ? '—' : fmt(row.neff, 0)}</td>
            <td><span class="lab-status lab-status-${row.status}">${esc(row.status)}</span></td>
            <td class="act"><button type="button" class="btn-inspect-lab" data-cand="${esc(row.x)}" data-lag="${row.lag}" data-idx="${i}" aria-label="Inspect finding for ${esc(cLabel)}">Inspect</button></td>
          </tr>`;
        }).join('');

        scanHtml = `
          <p class="note">Benjamini–Hochberg FDR correction across all ${scanResult.m} candidate pairings for outcome <b>${esc(outcomeLabel)}</b> (${esc(selectedOutcome)}) over trailing ${historyDays}d as of ${esc(date)}. FDR controls false discovery rate across candidate metrics for this single outcome; it does not correct across multiple manually inspected outcomes or settings.</p>
          <p class="note">Highlight/hint rule: q &lt; ${qThreshold} and |ρ| ≥ ${minEffect}. Untestable rows stay in the correction with p = 1; a non-significant result is not evidence of no relationship. Tables scroll horizontally when needed.</p>
          ${warnNote}
          <div class="scanwrap">
            <table class="scan lab-scan">
              <thead>
                <tr>
                  <th>Candidate (x)</th>
                  <th>Lag &amp; Order</th>
                  <th class="num">ρ</th>
                  <th class="num">p</th>
                  <th class="num">q (FDR)</th>
                  <th class="num">n</th>
                  <th class="num">n_eff</th>
                  <th>Status</th>
                  <th class="act">Inspect</th>
                </tr>
              </thead>
              <tbody>
                ${tableRows}
              </tbody>
            </table>
          </div>
        `;
      }
    }

    // --- 5. Rule hints ---
    let hintsHtml = '';
    const hasHintsFn = typeof DaytimeAnalysis !== 'undefined' && typeof DaytimeAnalysis.hints === 'function';
    if (hasHintsFn) {
      let hints = [];
      try {
        hints = DaytimeAnalysis.hints(maps, date, scanResult, DAYTIME_RULES) || [];
      } catch (err) {
        console.warn('DaytimeAnalysis.hints error:', err);
      }
      if (hints.length > 0) {
        hintsHtml = hints.map(h => {
          const hDef = SER[h.key] || DEF[String(h.key).replace(/^x_/, '')];
          const hLabel = hDef ? hDef.label : h.key;
          return `<div class="lab-hint">
            <span class="lab-hint-kind">[${esc(h.kind || 'hint')}]</span>
            <b>${esc(hLabel)}</b> <small>(${esc(h.key)})</small>${h.lag != null ? ` · lag ${esc(h.lag)}` : ''}:
            <span>${esc(h.reason || '')}</span>
          </div>`;
        }).join('');
      } else {
        hintsHtml = `<p class="note">No rule hints active for this date.</p>`;
      }
    } else {
      hintsHtml = `<p class="note">Rule hints unavailable.</p>`;
    }

    return `
      <div id="daytimeLab" class="panel">
        <h2>Daytime lab <small>Prior baselines &amp; daytime-intraday scans</small></h2>

        <!-- Baseline inspector -->
        <div class="lab-section">
          <h3>Baseline inspector (trailing prior history)</h3>
          <div class="lab-ctl-row">
            <label for="labMetric">Metric:
              <select id="labMetric" class="lab-select">
                ${metricOptions}
              </select>
            </label>
          </div>
          <div id="labSummary" class="lab-summary-box">
            <div>Selected day (<b>${esc(date)}</b>) value: <b>${esc(curValFormatted)}</b> <span class="lab-tip" title="${esc(metricTip)}">ℹ</span></div>
            <div class="lab-metric-desc">${esc(metricTip)}</div>
          </div>
          <div id="labBaselines" class="scanwrap">
            <table class="lab-table">
              <thead>
                <tr>
                  <th>Window</th>
                  <th class="num">n / required</th>
                  <th class="num">Coverage</th>
                  <th class="num">Median</th>
                  <th class="num">Robust SD</th>
                  <th class="num">z-score</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                ${baselineRows}
              </tbody>
            </table>
          </div>
        </div>

        <!-- Rules suggested outcomes -->
        <div class="lab-section">
          <div id="labSuggestions">
            <h3>Rules suggested outcomes</h3>
            <div class="lab-suggestions-list">
              ${sugCards}
            </div>
            <p class="note">Coverage count reflects raw outcome observations in the trailing ${historyDays}d as of ${esc(date)}, not proof of sufficient non-constant paired days or valid baselines.</p>
          </div>
        </div>

        <!-- Outcome scan controls and table -->
        <div class="lab-section">
          <h3>Outcome association scan</h3>
          <div class="lab-ctl-row">
            <label for="labOutcome">Outcome:
              <select id="labOutcome" class="lab-select">
                <option value="" ${!selectedOutcome ? 'selected' : ''}>Choose an outcome</option>
                ${groupedOptions(selectedOutcome)}
              </select>
            </label>
            <label for="labMode">Transform:
              <select id="labMode" class="lab-select">
                <option value="prior" ${state.lab.mode === 'prior' ? 'selected' : ''}>Prior-only deviations (no future data)</option>
                <option value="raw" ${state.lab.mode === 'raw' ? 'selected' : ''}>Raw values</option>
              </select>
            </label>
            <label for="labBaseline" ${state.lab.mode === 'raw' ? 'style="display:none"' : ''}>Baseline window:
              <select id="labBaseline" class="lab-select">
                ${baselineWindows.map(days => `<option value="${days}" ${state.lab.baselineDays === days ? 'selected' : ''}>${days}-day prior median</option>`).join('')}
              </select>
            </label>
          </div>
          <div id="labResults">
            ${scanHtml}
          </div>
        </div>

        <!-- Rule hints -->
        <div class="lab-section">
          <div id="labHints">
            <h3>Rule hints</h3>
            ${hintsHtml}
          </div>
        </div>

        <!-- Methodological and domain disclosures -->
        <div class="lab-explainer">
          <p><b>Daytime metric grain:</b> Metrics represent the calendar day D (00:00–24:00 ET), NOT noon-to-noon aggregates, even in Full-day view.</p>
          <p><b>Night outcome alignment:</b> When an outcome is keyed by night wake date, lag 0 night woke on the morning of day D (preceding most of daytime D); lag +1 is the night following day D.</p>
          <p><b>Prior-only deviations:</b> Prior mode subtracts the prior median (strictly preceding calendar dates, excluding current and future observations). The exploratory Correlate panel below uses centered ±14d anomalies.</p>
          <p><b>Observational signals only:</b> All associations and baseline statistics are statistical exploratory hypotheses, not causal findings, health classifications, or medical recommendations.</p>
        </div>
      </div>
    `;
  }

  function wireDaytimeLab() {
    const labMetric = document.getElementById('labMetric');
    const labOutcome = document.getElementById('labOutcome');
    const labMode = document.getElementById('labMode');
    const labBaseline = document.getElementById('labBaseline');

    if (labMetric) {
      labMetric.addEventListener('change', e => {
        initLabState();
        state.lab.metric = e.target.value;
        if (typeof renderStage === 'function') renderStage();
        else if (typeof render === 'function') render();
      });
    }

    if (labOutcome) {
      labOutcome.addEventListener('change', e => {
        initLabState();
        state.lab.outcome = e.target.value;
        if (typeof renderStage === 'function') renderStage();
        else if (typeof render === 'function') render();
      });
    }

    if (labMode) {
      labMode.addEventListener('change', e => {
        initLabState();
        state.lab.mode = e.target.value;
        if (typeof renderStage === 'function') renderStage();
        else if (typeof render === 'function') render();
      });
    }

    if (labBaseline) {
      labBaseline.addEventListener('change', e => {
        initLabState();
        state.lab.baselineDays = Number(e.target.value);
        if (typeof renderStage === 'function') renderStage();
        else if (typeof render === 'function') render();
      });
    }

    const sugContainer = document.getElementById('labSuggestions');
    if (sugContainer) {
      sugContainer.querySelectorAll('button[data-outcome]').forEach(btn => {
        btn.addEventListener('click', () => {
          initLabState();
          state.lab.outcome = btn.dataset.outcome;
          if (typeof renderStage === 'function') renderStage();
          else if (typeof render === 'function') render();
        });
      });
    }
  }

  globalThis.daytimeLabPanel = daytimeLabPanel;
  globalThis.wireDaytimeLab = wireDaytimeLab;
})();
