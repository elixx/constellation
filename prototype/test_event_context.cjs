const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const CORRELATE_FAMILIES = JSON.parse(fs.readFileSync(path.join(__dirname, 'correlate_families.json'), 'utf8'));
function context() {
  const c = vm.createContext({});
  vm.runInContext(fs.readFileSync(path.join(__dirname, 'shared/core.js'), 'utf8'), c);
  vm.runInContext(fs.readFileSync(path.join(__dirname, 'review/event_context.js'), 'utf8'), c);
  return c;
}
test('workbench context labels the comparison as unflagged, not symptom-free, and warns on small samples', () => {
  const c = context();
  vm.runInContext(fs.readFileSync(path.join(__dirname, 'review/correlate.js'), 'utf8'),
    Object.assign(c, {CORRELATE_FAMILIES,DEFS:[],DATA:{nights:[]},lastNight:'2026-07-02',extraFields:[],
      addDays:(d,n)=>{const x=new Date(d+'T12:00:00Z');x.setUTCDate(x.getUTCDate()+n);return x.toISOString().slice(0,10);},
      esc:s=>String(s),fmt:x=>String(x),
      state:{cx:{marker:'',lag:0,mode:'raw',win:'all'}},
      events:[{local_date:'2026-07-01',kind:'gi_symptom',payload:{symptoms:['bloating']}}],
      seriesValue:()=>10}));
  const text = vm.runInContext('eventContextPanel({key:"x_rhr",label:"Resting HR",unit:"bpm"})', c);
  assert.match(text,/Other measured days/);
  assert.match(text,/unknown/i);
  assert.match(text,/Too few flagged days/);
  assert.doesNotMatch(text,/symptom-free control/);
});
test('qualitative markers deduplicate days and exclude inferred drafts', () => {
  const c = context();
  const one = {local_date:'2026-07-01',kind:'symptom',source:'manual',status:'confirmed',
    payload:{changes:{spasticity:{regions:{legs_feet:'worse',hands_arms:'better'}}}}};
  c.logs = [one, one, {...one,local_date:'2026-07-02',source:'assistant',status:'inferred'}];
  const markers = vm.runInContext('loggedMarkers(logs)', c);
  assert.equal(markers.length, 2);
  assert.deepEqual(Array.from(markers[0].dates), ['2026-07-01']);
});
test('event context uses outcome dates with lag, leaves missing values out, never fills unknown as zero', () => {
  const c = context();
  c.days = ['2026-07-01','2026-07-02','2026-07-03','2026-07-04'];
  c.marked = ['2026-07-01'];
  c.values = {'2026-07-01':10,'2026-07-02':20,'2026-07-03':null,'2026-07-04':40};
  const result = vm.runInContext('markerContrast(marked,days,d=>values[d],1)', c);
  assert.deepEqual(Array.from(result.flagged), [20]);
  assert.deepEqual(Array.from(result.other), [40]);
  assert.equal(result.flaggedMedian,20);
  assert.equal(result.otherMedian,40);
});

test('numeric custom fields fetched after script load join the workbench without duplicate series',()=>{
  const c=vm.createContext({CORRELATE_FAMILIES,DEFS:[],DATA:{nights:[]},lastNight:'2026-07-02',extraFields:[],
    addDays:(d,n)=>{const x=new Date(d+'T12:00:00Z');x.setUTCDate(x.getUTCDate()+n);return x.toISOString().slice(0,10);}});
  vm.runInContext(fs.readFileSync(path.join(__dirname,'review/correlate.js'),'utf8'),c);
  c.extraFields.push({key:'custom.central',label:'Central number',unit:'widgets',type:'number'},
    {key:'custom.text',label:'Note',type:'text'});
  vm.runInContext('syncLoggedFieldSeries();syncLoggedFieldSeries()',c);
  assert.equal(vm.runInContext('SER["custom.central"].unit',c),'widgets');
  assert.equal(vm.runInContext('SERIES.filter(s=>s.key==="custom.central").length',c),1);
  assert.equal(vm.runInContext('SER["custom.text"]',c),undefined);
});
