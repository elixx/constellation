export default [
  {
    label: "wait for analytics",
    until: () => (document.getElementById('correlate') !== null && typeof spearLag === 'function'),
    timeout: 60000,
  },
  {
    label: "anchors",
    eval: () => (({first: FIRST, last: lastNight, days: ALL_DATES.length, ns: SERIES.length})),
    dump: "anchors",
    truthy: true,
  },
  {
    label: "pairA stress_awake ~ ln_rmssd lag1 anom all",
    eval: () => {const r=spearLag('x_stress_awake','x_ln_rmssd',1,'anom','all');return {rho:r.rho,n:r.n,neff:r.neff,p:r.p,xs:r.xs,ys:r.ys,idx:r.idx}},
    dump: "pairA",
  },
  {
    label: "pairB steps ~ tst_h lag2 raw 90",
    eval: () => {const r=spearLag('x_steps','x_tst_h',2,'raw','90');return {rho:r.rho,n:r.n,neff:r.neff,p:r.p,xs:r.xs,ys:r.ys,idx:r.idx}},
    dump: "pairB",
  },
  {
    label: "pairC h_user_msgs ~ hrv7 lag-1 anom 365",
    eval: () => {const r=spearLag('x_h_user_msgs','x_hrv7',-1,'anom','365');return {rho:r.rho,n:r.n,neff:r.neff,p:r.p,xs:r.xs,ys:r.ys,idx:r.idx}},
    dump: "pairC",
  },
  {
    label: "scan tst_h anom all",
    eval: () => {const s=scan('x_tst_h','anom','all');return {m:s.m,skipped:s.skipped,excluded:s.excluded,rows:s.rows.map(r=>({x:r.x,lag:r.lag,rho:r.rho,n:r.n,neff:r.neff,p:r.p,q:r.q}))}},
    dump: "scan",
  },
  {
    label: "vec/anom tst_h",
    eval: () => (({vec: vec('x_tst_h'), anom: anom('x_tst_h')})),
    dump: "vecanom",
  },
  {
    label: "signals z lastNight",
    eval: () => {const out={};DEFS.forEach(d=>{const v=dval(d.id,lastNight);const st=v==null?null:priorStats(d.id,lastNight,28);const z=st&&st.s>1e-9?(v-st.m)/st.s:null;out[d.id]={v,st,z}});return {date:lastNight,out}},
    dump: "sig",
  },
  {
    label: "signals z mid-history",
    eval: () => {const out={};DEFS.forEach(d=>{const v=dval(d.id,ALL_DATES[900]);const st=v==null?null:priorStats(d.id,ALL_DATES[900],28);const z=st&&st.s>1e-9?(v-st.m)/st.s:null;out[d.id]={v,st,z}});return {date:ALL_DATES[900],out}},
    dump: "sig2",
  },
  {
    label: "SERIES keys",
    eval: () => (SERIES.map(s=>s.key)),
    dump: "serkeys",
  },
];
