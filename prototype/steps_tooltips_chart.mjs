export default [
  {
    label: "chart tooltips",
    eval: () => { const mrows=[...document.querySelectorAll('.mrow[title]')]; const tipped=mrows.filter(e=>e.title.length>10); const defp=document.querySelector('.defcard .p'); const ctl=[...document.querySelectorAll('#toolbar [title]')]; return { mrows: mrows.length, mrowsTipped: tipped.length, sampleMrow: (tipped[0]||{}).title, defcardPurpose: defp ? defp.textContent.slice(0,120) : null, toolbarTitled: ctl.length, toolbarSample: (ctl.find(e=>e.closest('label')&&e.tagName==='SELECT')||{}).title }; },
    truthy: true,
  },
  {
    label: "all chart mrows have tooltips",
    eval: () => { const mrows=[...document.querySelectorAll('.mrow')]; return mrows.length > 0 && mrows.every(e => e.title && e.title.length > 10); },
    expect: true,
  },
  {
    label: "new daytime metrics in chart rail + defcard",
    eval: () => { const ids=['x_sed_bouts_60','x_sed_min_60','x_sed_bouts_120','x_sed_min_120','x_sed_bouts_180','x_sed_min_180','x_hr_rec_n','x_hr_rec_med','x_hr_rec_p90','x_hr_rec_max','x_hr_wake','x_hr_morn_pk_m','x_hr_morn_rng','x_hr_morn_sd']; const okRail = ids.every(id => { const b = document.querySelector(`.mrow[data-m="${id}"]`); const d = DEF_BY[id]; return b && b.title.length > 15 && d && d.tip.length > 15 && d.method.length > 15 && d.cite.length > 3; }); state.active.add('x_hr_rec_med'); state.source = 'x_hr_rec_med'; render(); const dc = document.querySelector('#defslot .defcard'); const okDef = dc && dc.querySelector('.p')?.textContent.includes('Median minutes') && dc.querySelector('.c')?.textContent.includes('Cole 1999') && dc.innerText.includes('lower is better'); return okRail && !!okDef; },
    expect: true,
  },
];
