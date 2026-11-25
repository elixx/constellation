export default [
  {
    label: "remember build stamp",
    eval: () => ((sessionStorage.setItem('verify.before', DATA.generated_at), DATA.generated_at)),
    truthy: true,
  },
  {
    label: "click Refresh",
    eval: () => ((document.getElementById('btnRefresh').click(), true)),
    expect: true,
  },
  {
    label: "failure shown in the page",
    until: () => {const m=document.getElementById('rfMsg');return !m.hidden && m.classList.contains('err') && m.textContent.includes('Refresh failed at') && m.textContent},
    timeout: 60000,
  },
  {
    label: "previous build still displayed, button re-enabled",
    eval: () => ([DATA.generated_at === sessionStorage.getItem('verify.before'), document.getElementById('btnRefresh').disabled, document.getElementById('btnRefresh').textContent]),
    expect: [true,false,"Refresh"],
  },
  {
    shot: "refresh-failed",
  },
];
