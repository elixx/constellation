export default [
  {
    label: "served over http",
    eval: () => (location.origin),
    expect: "http://127.0.0.1:8765",
  },
  {
    label: "seed a logged event",
    eval: () => {const k='constellation.events.v1';const a=JSON.parse(localStorage.getItem(k)||'[]');a.push({id:'e_verify',kind:'note',local_date:'2026-11-06',payload:{text:'verify'}});localStorage.setItem(k,JSON.stringify(a));return true},
    expect: true,
  },
  {
    label: "remember build stamp",
    eval: () => ((sessionStorage.setItem('verify.before', DATA.generated_at), DATA.generated_at)),
    truthy: true,
  },
  {
    label: "click Refresh",
    eval: () => ((document.getElementById('btnRefresh').click(), true)),
    expect: true,
    after: 2500,
  },
  {
    label: "button shows progress",
    eval: () => (document.getElementById('btnRefresh').textContent),
    truthy: true,
  },
  {
    label: "rebuild finished and page reloaded",
    until: () => (!!(document.getElementById('rf') && document.getElementById('rf').dataset.refreshed)),
    timeout: 300000,
  },
  {
    label: "new build stamp",
    eval: () => ([DATA.generated_at > sessionStorage.getItem('verify.before'), document.getElementById('rfBuilt').classList.contains('fresh')]),
    expect: [true,true],
  },
  {
    label: "logged event survived",
    eval: () => (JSON.parse(localStorage.getItem('constellation.events.v1')||'[]').some(e=>e.id==='e_verify')),
    expect: true,
  },
  {
    label: "server idle after the run",
    eval: () => (fetch('/api/status').then(r=>r.json()).then(s=>s.state)),
    expect: "ok",
  },
  {
    shot: "served-after-refresh",
  },
];
