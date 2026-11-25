export default [
  {
    label: "wait for chart",
    until: () => (typeof seriesMap !== 'undefined' && Object.keys(seriesMap).length > 0),
    timeout: 60000,
  },
  {
    label: "chart studies dump (render-path replication)",
    eval: () => {
      Object.assign(state.studies, {sma:true, ema:true, bb:true, minmax:true, median:true});
      const m = METRICS.find(x=>x.id===state.source);
      const w = visibleWindow(); const from = w.from, to = w.to;
      const raw = pointsFor(m, from, to);
      if (!raw.length) return {err:'no pts'};
      const f = makeTransform(raw);
      const warmN = Math.max(state.smaN, state.emaN*3, state.bbN, state.winN);
      const pts = pointsFor(m, from - warmN*stepSec(), to).map(p => ({time:p.time, value:f(p.value)}));
      const clip = arr => arr.filter(p => p.time >= from);
      const mid = rolling(pts, state.bbN, mean), sd = rolling(pts, state.bbN, stdev);
      return {src: state.source, from, to, stepSec: stepSec(), scale: state.scale, npts: pts.length,
        params: {smaN:state.smaN, emaN:state.emaN, bbN:state.bbN, bbK:state.bbK, winN:state.winN},
        pts,
        sma: sma(pts, state.smaN), ema: ema(pts, state.emaN),
        bb: {mid, sd, up: mid.map((p,i)=>({time:p.time, value:p.value+state.bbK*sd[i].value})),
             lo: mid.map((p,i)=>({time:p.time, value:p.value-state.bbK*sd[i].value}))},
        rmed: rolling(pts, state.winN, median),
        rhi: rolling(pts, state.winN, q=>Math.max(...q)),
        rlo: rolling(pts, state.winN, q=>Math.min(...q)),
        clipSma: clip(sma(pts, state.smaN))};
    },
    dump: "chart",
    truthy: true,
  },
];
