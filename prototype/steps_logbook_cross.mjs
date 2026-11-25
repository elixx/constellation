// Run in separate Chrome instances against verify_logbook.py's disposable database.
export default [
  {label:'new logbook API capability is advertised',until:()=>document.documentElement.dataset.ready==='1' && window.CONSTELLATION_LOGBOOK_API===true,timeout:30000},
  {label:'a fresh browser reads the central entry, without localStorage',until:()=>typeof events!=='undefined' && events.some(e=>e.id==='e_cross_context_fixture' && e.payload.notes==='Sandbox cross-context fixture'),timeout:30000},
  {label:'API fixture is not copied into the legacy browser log',eval:()=>!JSON.parse(localStorage.getItem('constellation.events.v1')||'[]').some(e=>e.id==='e_cross_context_fixture'),expect:true},
  {label:'assistant drafts remain visibly inferred',until:()=>typeof events!=='undefined' && events.some(e=>e.id==='e_assistant_context_fixture' && e.status==='inferred'),timeout:30000},
];
