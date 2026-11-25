const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
async function boot(search) {
  const el = { addEventListener() {}, classList: { add() {}, toggle() {} }, setAttribute() {}, querySelector() { return null; } };
  const ctx = { URLSearchParams, setTimeout() {}, window: { location: { search } },
    document: { addEventListener() {}, querySelectorAll() { return []; }, querySelector() { return null; }, getElementById() { return el; } },
    state: { selected: '2026-11-01', range: 30, cx: { x: 'x_rhr', y: 'x_adi', lag: 1, mode: 'anom', win: 'all', dir: 'x' } },
    DATA: { nights: [] }, SER: { x_rhr: {}, x_adi: {} }, lastNight: '2026-11-10',
    renderRail() {}, renderStage() {}, renderOps() {}, intraEnsure() {}, syncViewToggle() {},
    visibleDates() { return []; }, onLogbookChange() {}, initializeLogbook() { return Promise.resolve(); } };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, 'review/boot.js'), 'utf8'), ctx);
  await new Promise(resolve => setImmediate(resolve));
  return ctx.state;
}
test('review deep link restores mode, window, direction, lag and evidence date', async () => {
  const state = await boot('?selected=2026-10-20&cx_x=x_adi&cx_y=x_rhr&cx_lag=2&cx_mode=raw&cx_win=90&cx_dir=y');
  assert.deepEqual(JSON.parse(JSON.stringify(state.cx)), { x: 'x_adi', y: 'x_rhr', lag: 2, mode: 'raw', win: '90', dir: 'y' });
  assert.equal(state.selected, '2026-10-20');
});
test('invalid query parameters cannot override valid defaults', async () => {
  const state = await boot('?selected=2026-02-30&cx_x=unknown&cx_y=unknown&cx_lag=99&cx_mode=prior&cx_win=999999&cx_dir=anything');
  assert.deepEqual(JSON.parse(JSON.stringify(state.cx)), { x: 'x_rhr', y: 'x_adi', lag: 1, mode: 'anom', win: 'all', dir: 'x' });
  assert.equal(state.selected, '2026-11-01');
});
