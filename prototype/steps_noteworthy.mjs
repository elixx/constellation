// Entirely synthetic served-page acceptance, launched by verify_noteworthy.py.
export default [
  { label: 'served Review is ready with one idle feed', until: () => document.documentElement.dataset.ready === '1' && !!document.getElementById('nwGenerate') && !intraPending, timeout: 30000 },
  { label: 'idle logbook changes do not invent a stale snapshot', eval: () => {
    markNoteworthyStale('Logbook edited after this snapshot — Refresh so evidence matches the current logbook.');
    return NW.result === null && !!document.querySelector('.nw-idle') && !document.querySelector('.nw-stale-banner') && !document.querySelector('[data-act="regen"]');
  }, expect: true },
  { label: 'initial generation waits for an explicit keyboard action', eval: () => { const ok = NW.result === null && document.querySelectorAll('#noteworthy').length === 1; const outcome=document.getElementById('nwOutcome'); outcome.value='x_rhr'; outcome.dispatchEvent(new Event('change',{bubbles:true})); document.getElementById('nwGenerate').focus(); return ok; }, expect: true },
  { label: 'native Enter generates the first snapshot', key:'Enter' },
  { label: 'all four categories produce fixture findings', until: () => !!NW.result && !NW.generating && NW.result.categories.every(c => c.count > 0), timeout: 15000 },
  { label: 'first generation retains visible focus inside the panel', eval: () => document.activeElement.id==='nwOutcome'&&document.getElementById('noteworthy').contains(document.activeElement)&&!document.activeElement.disabled&&document.activeElement.getClientRects().length>0, expect: true },
  { label: 'no missing/invalid values or duplicate feed roots', eval: () => document.querySelectorAll('#noteworthy').length === 1 && !document.querySelector('#noteworthy').textContent.includes('NaN') && !NW.error && document.querySelectorAll('.nw-cat').length === 4, expect: true },
  { label: 'unconfirmed assistant symptom remains excluded', eval: () => events.some(e => e.id === 'synthetic_inferred') && seriesValue(lastNight, 'symptom.fog') === null, expect: true },
  { label: 'real adapter preserves the full scan family', eval: () => {
    const sc = scan(NW.config.outcome, NW.config.mode, NW.config.win);
    const cards = NW.result.candidates.filter(c => c.category === 'association');
    return cards.length > 0 && cards.every(c => {
      const r = sc.rows.find(r => r.x === c.evidence.x && r.y === c.evidence.y && r.lag === c.evidence.lag);
      return r && c.evidence.m === sc.m && r.q === c.evidence.q && r.neff === c.evidence.neff && r.n === c.evidence.n;
    });
  }, expect: true },
  { label: 'mode handler survives redraw and warns without auto-generating', eval: () => {
    window.__nwOldResult = NW.result; const el = document.getElementById('nwMode'); el.value = 'raw'; el.dispatchEvent(new Event('change', {bubbles:true}));
    return state.cx.mode === 'raw' && NW.result === window.__nwOldResult && !!document.querySelector('.nw-stale-banner') && NW.config.mode === 'anom';
  }, expect: true },
  { label: 'explicit refresh applies raw values', eval: async () => { await nwGenerate(); return NW.config.mode === 'raw' && document.querySelectorAll('#noteworthy').length === 1; }, expect: true },
  { label: 'association inspector restores its actual date and scan settings', eval: () => {
    const pairs = nwVisiblePairs(), i = pairs.findIndex(p => p.candidate.category === 'association');
    if (i < 0) return false;
    const c = pairs[i].candidate; window.__nwTrigger = document.querySelector(`[data-act="inspect"][data-ix="${i}"]`); window.__nwTrigger.focus(); window.__nwTrigger.click();
    if (!document.querySelector('#metricInspector:not([hidden])')) return false;
    document.getElementById('btnFindingApply').click();
    return state.cx.x === c.finding.x && state.cx.y === c.finding.y && state.cx.lag === c.finding.lag && state.cx.mode === c.finding.mode && state.cx.win === c.finding.win && state.selected === c.finding.date;
  }, expect: true },
  { label: 'open evidence on an unrelated finding', eval: () => {
    const pairs=nwVisiblePairs(), i=pairs.findIndex(p=>!(p.candidate.category==='unusual'&&p.candidate.metric==='rhr'));
    if(i<0)return false;
    window.__otherEvidenceKey=nwDraftKey(pairs[i].candidate);
    document.querySelector(`[data-act="inspect"][data-ix="${i}"]`).closest('article').querySelector('.nw-details').open=true;
    return true;
  }, expect: true },
  { label: 'bookmark the exact fixture evidence', eval: () => {
    const pairs = nwVisiblePairs(), i = pairs.findIndex(p => p.candidate.category === 'unusual' && p.candidate.metric === 'rhr');
    if (i < 0) return false; window.__nwTarget = pairs[i].candidate.id;
    const button=document.querySelector(`[data-act="bookmark"][data-ix="${i}"]`);button.focus();button.click();return true;
  }, expect: true },
  { label: 'bookmark verified by server re-read', until: () => !NW.saving && NW.status === 'Saved.' && NW.annotations.some(a => a.id === window.__nwTarget && a.bookmarked), timeout: 15000 },
  { label: 'bookmark redraw keeps unrelated evidence open and focus off replacement findings', eval: () => {
    const i=nwVisiblePairs().findIndex(p=>nwDraftKey(p.candidate)===window.__otherEvidenceKey), active=document.activeElement;
    return i>=0 && document.querySelector(`[data-act="inspect"][data-ix="${i}"]`).closest('article').querySelector('.nw-details').open && document.getElementById('noteworthy').contains(active) && !active.closest('.nw-item') && !active.disabled && active.getClientRects().length>0;
  }, expect: true },
  { label: 'saved filter reaches the bookmark', eval: () => { document.querySelector('[data-filter="saved"]').click(); return nwVisiblePairs().length === 1 && nwVisiblePairs()[0].candidate.id === window.__nwTarget; }, expect: true },
  { label: 'save a user note as literal text', eval: () => { const ta=document.querySelector('textarea[data-act="note"]'); ta.closest('details').open=true; ta.closest('article').querySelector('.nw-details').open=true;window.__noteEditorKey=ta.dataset.draftKey;ta.value = 'Synthetic note <img src=x onerror=alert(1)> $literal'; ta.dispatchEvent(new Event('input',{bubbles:true}));const save=document.querySelector('[data-act="save-note"]');save.focus();save.click();return true; }, expect: true },
  { label: 'note persisted with no HTML execution', until: () => !NW.saving && NW.status === 'Saved.' && NW.annotations.some(a=>a.note==='Synthetic note <img src=x onerror=alert(1)> $literal') && !document.querySelector('#noteworthy img'), timeout: 15000 },
  { label: 'saving keeps the editor and evidence open with visible focus on the same finding', eval: () => {
    const ta=document.querySelector('textarea[data-act="note"]'), active=document.activeElement, card=ta.closest('article');
    return ta.dataset.draftKey===window.__noteEditorKey && ta.closest('details').open && card.querySelector('.nw-details').open && card.contains(active) && !active.disabled && active.getClientRects().length>0;
  }, expect: true },
  { label: 'filter round-trip restores details by exact evidence identity', eval: () => {
    document.querySelector('[data-filter="active"]').click();
    const i=nwVisiblePairs().findIndex(p=>nwDraftKey(p.candidate)===window.__otherEvidenceKey);
    const otherOpen=i>=0&&document.querySelector(`[data-act="inspect"][data-ix="${i}"]`).closest('article').querySelector('.nw-details').open;
    document.querySelector('[data-filter="saved"]').click();
    const ta=document.querySelector('textarea[data-act="note"]');
    return otherOpen&&ta.dataset.draftKey===window.__noteEditorKey&&ta.closest('details').open&&ta.closest('article').querySelector('.nw-details').open;
  }, expect: true },
  { label: 'stage replacement captures the latest closed and open editor state', eval: () => {
    let ta=document.querySelector('textarea[data-act="note"]');
    ta.closest('details').open=false;ta.closest('article').querySelector('.nw-details').open=false;
    renderStage();
    ta=document.querySelector('textarea[data-act="note"]');
    const closed=ta.dataset.draftKey===window.__noteEditorKey&&!ta.closest('details').open&&!ta.closest('article').querySelector('.nw-details').open;
    ta.closest('details').open=true;ta.closest('article').querySelector('.nw-details').open=true;
    renderStage();
    ta=document.querySelector('textarea[data-act="note"]');
    return closed&&ta.dataset.draftKey===window.__noteEditorKey&&ta.closest('details').open&&ta.closest('article').querySelector('.nw-details').open;
  }, expect: true },
  { label: 'reload the served page', eval: () => { document.documentElement.dataset.ready='reloading'; location.reload(); return true; } },
  { label: 'fresh page reloads shared annotations', until: () => document.documentElement.dataset.ready === '1' && NW.loaded && NW.annotations.some(a=>a.note==='Synthetic note <img src=x onerror=alert(1)> $literal'), timeout: 30000 },
  { label: 'regeneration reattaches unchanged evidence only', eval: async () => { await nwGenerate(); document.querySelector('[data-filter="saved"]').click(); const p=nwVisiblePairs(); return p.length===1 && p[0].annotation.note==='Synthetic note <img src=x onerror=alert(1)> $literal'; }, expect: true },
  { label: 'another explicit refresh preserves bookmark and note', eval: async () => { await nwGenerate(); return nwVisiblePairs().length===1 && !!nwVisiblePairs()[0].annotation.bookmarked && nwVisiblePairs()[0].annotation.note.startsWith('Synthetic note'); }, expect: true },
  { label: 'dismissal also persists on the shared server', eval: () => { document.querySelector('[data-act="dismiss"]').click(); return true; }, expect: true },
  { label: 'dismissal verified and reachable', until: () => !NW.saving && NW.status==='Saved.' && NW.annotations.some(a=>a.dismissed&&a.bookmarked), timeout:15000 },
  { label: 'dismissed filter shows the same annotation', eval: () => { document.querySelector('[data-filter="dismissed"]').click(); return nwVisiblePairs().length===1 && nwVisiblePairs()[0].annotation.dismissed; }, expect:true },
  { label: 'changed input cannot silently inherit old annotations', eval: async () => { DX.daily.rhr[lastNight] += 1; await nwGenerate(); document.querySelector('[data-filter="stale"]').click(); const a=document.querySelector('.nw-stale-item'); return !!a && a.textContent.includes('Synthetic note') && !a.querySelector('[data-act="inspect"]') && NW.reconciled.current.every(p=>!p.annotation); }, expect:true },
  { label: 'fresh load for mobile and focus checks', eval: () => { document.documentElement.dataset.ready='reloading'; location.reload(); return true; } },
  { label: 'fresh mobile page ready', until: () => document.documentElement.dataset.ready==='1' && !!document.getElementById('nwGenerate') && NW.loaded, timeout:30000 },
  { label: 'generate active findings for layout', eval: async () => { await nwGenerate(); return nwVisiblePairs().length>0; }, expect:true },
  { label: 'rendered card headings name each category once', eval: () => [...document.querySelectorAll('.nw-item h3')].length>0 && [...document.querySelectorAll('.nw-item h3')].every(h => { const cat=((h.querySelector('.nw-cat-chip')||{}).textContent||'').trim().toLowerCase(); return cat!=='' && h.innerText.toLowerCase().split(cat).length-1===1; }), expect:true },
  { shot:'feed-mobile-context', w:390, h:844, mobile:true },
  { label:'scroll to the compact cards', eval:()=>{ document.querySelector('.nw-item').scrollIntoView({block:'start'}); return true; }, expect:true },
  { shot:'feed-mobile', w:390, h:844, mobile:true },
  { label:'390px has no document overflow', eval:()=>document.documentElement.scrollWidth<=innerWidth && document.querySelectorAll('#noteworthy').length===1, expect:true },
  { label:'record the current snapshot before a native touch', eval:()=>{ window.__nativePrevious=NW.result;return true; },expect:true },
  { label:'native touch activates Generate on mobile',tap:'#nwGenerate',expect:true },
  { label:'native touch actually regenerates candidates',until:()=>NW.result!==window.__nativePrevious&&!NW.generating,timeout:15000 },
  { label:'focus the finding inspection button',eval:()=>{window.__nativeTrigger=document.querySelector('[data-act="inspect"]');window.__nativeTrigger.scrollIntoView({block:'center'});window.__nativeTrigger.focus();return document.activeElement===window.__nativeTrigger;},expect:true },
  { label:'Enter activates the finding button',key:'Enter' },
  { label:'native Enter opened the evidence view',eval:()=>!!document.querySelector('#metricInspector:not([hidden])'),expect:true },
  { label:'focus the final visible dialog control',eval:()=>{window.__nativeTargets=[...document.querySelector('#metricInspector').querySelectorAll('button:not([disabled]),[href],summary,[tabindex]:not([tabindex="-1"])')].filter(n=>n.offsetParent!==null);window.__nativeTargets.at(-1).focus();return true;},expect:true },
  { label:'Tab forward at the dialog boundary',key:'Tab' },
  { label:'native Tab stays inside the dialog',eval:()=>document.activeElement===window.__nativeTargets[0],expect:true },
  { label:'Shift-Tab at the dialog boundary',key:'Tab',shift:true },
  { label:'native Shift-Tab wraps backward',eval:()=>document.activeElement===window.__nativeTargets.at(-1),expect:true },
  { label:'Escape closes the evidence view',key:'Escape' },
  { label:'Escape restores the connected finding trigger',eval:()=>document.getElementById('metricInspector').hasAttribute('hidden')&&document.activeElement===window.__nativeTrigger,expect:true },
  { shot:'feed-desktop', w:1440, h:1000 },
  { label:'annotation writes never create clinical/logbook events', eval:()=>events.length===1&&events[0].status==='inferred',expect:true }
];
