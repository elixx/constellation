// A deliberately streamed shell with a fast data response: the deferred script must be complete.
export default [
  { label:'streamed HTML finished parsing', until:()=>document.readyState==='complete',timeout:5000 },
  { label:'loader waits for complete deferred script elements',eval:()=>window.__loader_test_ready===true&&document.documentElement.dataset.ready==='1',expect:true }
];
