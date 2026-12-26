'use strict';
const fs = require('fs');
const vm = require('vm');
const assert = require('assert');
const { webcrypto } = require('crypto');

const source = fs.readFileSync(require('path').join(__dirname, '..', 'app.js'), 'utf8');
const context = {
  console,
  crypto: webcrypto,
  structuredClone,
  Date,
  Math,
  JSON,
  TextEncoder,
  TextDecoder,
  Uint8Array,
  Blob,
  URL,
  btoa: s => Buffer.from(s, 'binary').toString('base64'),
  atob: s => Buffer.from(s, 'base64').toString('binary'),
  globalThis: null,
  __LUNA_TEST_MODE__: true
};
context.globalThis = context;
vm.createContext(context);
vm.runInContext(source, context, { filename: 'app.js' });
const api = context.__LUNA_TEST_API__;
assert(api, 'Test API was not exposed');

let passed = 0;
function test(name, fn) {
  try { fn(); console.log(`PASS ${name}`); passed++; }
  catch (error) { console.error(`FAIL ${name}\n${error.stack}`); process.exitCode = 1; }
}

test('Date arithmetic crosses month boundaries', () => {
  assert.equal(api.addDays('2026-01-31', 1), '2026-02-01');
  assert.equal(api.daysBetween('2026-01-31', '2026-02-01'), 1);
});

test('Leap-day arithmetic is correct', () => {
  assert.equal(api.addDays('2028-02-28', 1), '2028-02-29');
  assert.equal(api.addDays('2028-02-29', 1), '2028-03-01');
});

test('Initial prediction uses configured cycle length', () => {
  const s = structuredClone(api.defaultState);
  s.settings.recentPeriodStart = '2026-07-01';
  s.settings.typicalCycleLength = 30;
  s.logs = {};
  api.setState(s);
  const c = api.cycleData();
  assert.equal(c.predictedStart, '2026-07-31');
  assert.equal(c.predictedLength, 30);
  assert.equal(c.label, 'Initial estimate');
});

test('Period days are grouped into one period', () => {
  const s = structuredClone(api.defaultState);
  s.settings.recentPeriodStart = '2026-06-01';
  s.logs = {
    '2026-06-01': { date:'2026-06-01', bleeding:'medium', countsAsPeriod:true },
    '2026-06-02': { date:'2026-06-02', bleeding:'light', countsAsPeriod:true },
    '2026-06-03': { date:'2026-06-03', bleeding:'heavy', countsAsPeriod:true }
  };
  api.setState(s);
  api.rebuildPeriods();
  const out = api.getState();
  assert.equal(out.periods.length, 1);
  assert.equal(out.periods[0].startDate, '2026-06-01');
  assert.equal(out.periods[0].endDate, '2026-06-03');
});

test('Spotting does not automatically create a period', () => {
  const s = structuredClone(api.defaultState);
  s.logs = { '2026-06-10': { date:'2026-06-10', bleeding:'spotting', countsAsPeriod:true } };
  api.setState(s);
  api.rebuildPeriods();
  assert.equal(api.getState().periods.length, 0);
});

test('Recent recorded cycles influence prediction', () => {
  const s = structuredClone(api.defaultState);
  s.settings.recentPeriodStart = '2026-05-01';
  s.settings.typicalCycleLength = 28;
  s.logs = {};
  for (const d of ['2026-05-01','2026-05-29','2026-06-27','2026-07-26']) {
    s.logs[d] = { date:d, bleeding:'medium', countsAsPeriod:true };
  }
  api.setState(s);
  const c = api.cycleData();
  assert.equal(c.predictedLength, 29);
  assert.equal(c.label, 'Based on recent cycles');
});

test('Prediction range has a minimum two-day allowance', () => {
  const s = structuredClone(api.defaultState);
  s.settings.recentPeriodStart = '2026-07-01';
  s.logs = {};
  api.setState(s);
  assert.equal(api.cycleData().allowance, 2);
});

test('Clamping prevents invalid settings values', () => {
  assert.equal(api.clamp(5, 15, 60), 15);
  assert.equal(api.clamp(100, 15, 60), 60);
});



test('Daily check-in appears only when today has no log', () => {
  const s = structuredClone(api.defaultState);
  s.onboardingComplete = true;
  s.settings.lastBackupAt = new Date().toISOString();
  s.notifications.lastSeenAppVersion = '2.1.0';
  s.logs = {};
  api.setState(s);
  assert(api.buildNotifications().some(n => n.type === 'checkin'));
  const today = new Date();
  const iso = `${today.getFullYear()}-${String(today.getMonth()+1).padStart(2,'0')}-${String(today.getDate()).padStart(2,'0')}`;
  s.logs[iso] = { date:iso, bleeding:'none', countsAsPeriod:false, symptoms:[], moods:[] };
  api.setState(s);
  assert(!api.buildNotifications().some(n => n.type === 'checkin'));
});

test('Backup reminder appears when no backup exists', () => {
  const s = structuredClone(api.defaultState);
  s.onboardingComplete = true;
  s.settings.lastBackupAt = null;
  s.logs = { };
  api.setState(s);
  assert(api.buildNotifications().some(n => n.type === 'backup'));
});

test('Fertile reminder respects the fertile-window setting', () => {
  const s = structuredClone(api.defaultState);
  s.onboardingComplete = true;
  s.settings.lastBackupAt = new Date().toISOString();
  s.settings.showFertileWindow = false;
  const today = new Date();
  const recent = new Date(today); recent.setDate(today.getDate() - 13);
  const iso = `${recent.getFullYear()}-${String(recent.getMonth()+1).padStart(2,'0')}-${String(recent.getDate()).padStart(2,'0')}`;
  s.settings.recentPeriodStart = iso;
  s.logs = { [iso]: { date:iso, bleeding:'medium', countsAsPeriod:true, symptoms:[], moods:[] } };
  api.setState(s);
  assert(!api.buildNotifications().some(n => n.type === 'fertile'));
  s.settings.showFertileWindow = true;
  api.setState(s);
  assert(api.buildNotifications().some(n => n.type === 'fertile'));
});

test('Dismissed notifications stay hidden for their dismissal period', () => {
  const s = structuredClone(api.defaultState);
  const today = new Date();
  const iso = `${today.getFullYear()}-${String(today.getMonth()+1).padStart(2,'0')}-${String(today.getDate()).padStart(2,'0')}`;
  const key = api.notificationKey('daily-checkin', iso);
  s.notifications.dismissed[key] = iso;
  api.setState(s);
  assert.equal(api.isNotificationDismissed(key), true);
});

// ---- v2.1.1 regression tests ----

const relDay = n => api.addDays(api.dateToISO(new Date()), n);
const dayLog = (date, bleeding, extra = {}) => ({ date, bleeding, countsAsPeriod: true, symptoms: [], moods: [], sexualActivity: [], notes: '', ...extra });

test('One missed day inside a period does not split it', () => {
  const s = structuredClone(api.defaultState);
  s.logs = {};
  ['2026-06-01', '2026-06-02', '2026-06-04', '2026-06-05'].forEach(d => { s.logs[d] = dayLog(d, 'medium'); });
  api.setState(s);
  api.rebuildPeriods();
  const periods = api.getState().periods;
  assert.equal(periods.length, 1);
  assert.equal(periods[0].endDate, '2026-06-05');
});

test('Two missed days are bridged but a longer gap starts a new period', () => {
  const s = structuredClone(api.defaultState);
  s.logs = {};
  ['2026-06-01', '2026-06-04', '2026-06-20'].forEach(d => { s.logs[d] = dayLog(d, 'light'); });
  api.setState(s);
  api.rebuildPeriods();
  assert.deepEqual(api.getState().periods.map(p => p.startDate), ['2026-06-01', '2026-06-20']);
});

test('Migration counts light, medium and heavy days saved without the period box', () => {
  const s = structuredClone(api.defaultState);
  s.logs = {};
  for (let i = 0; i < 5; i++) { const d = relDay(-30 + i); s.logs[d] = dayLog(d, 'heavy', { countsAsPeriod: false }); }
  const spot = relDay(-10); s.logs[spot] = dayLog(spot, 'spotting', { countsAsPeriod: false });
  api.setState(s);
  api.migrateState('2.1.0');
  const out = api.getState();
  assert.equal(out.periods.length, 1);
  assert.equal(out.logs[spot].countsAsPeriod, false, 'spotting must stay opt-in');
});

test('Migration leaves data alone when already on 2.1.1', () => {
  const s = structuredClone(api.defaultState);
  const d = relDay(-20);
  s.logs = { [d]: dayLog(d, 'heavy', { countsAsPeriod: false }) };
  api.setState(s);
  api.migrateState('2.1.1');
  assert.equal(api.getState().logs[d].countsAsPeriod, false);
});

test('Setup placeholder does not drag the average period length to one day', () => {
  const s = structuredClone(api.defaultState);
  s.settings.typicalPeriodLength = 5;
  const first = relDay(-60);
  // Shape of the log that setup created before 2.1.1: no sexualActivity field.
  s.logs = { [first]: { date: first, bleeding: 'medium', countsAsPeriod: true, symptoms: [], moods: [], notes: '' } };
  for (let i = 0; i < 6; i++) { const d = relDay(-32 + i); s.logs[d] = dayLog(d, 'medium'); }
  api.setState(s);
  api.migrateState('2.1.0');
  assert.equal(api.averagePeriodLength(), 6);
});

test('Only placeholder history falls back to the configured period length', () => {
  const s = structuredClone(api.defaultState);
  s.settings.typicalPeriodLength = 5;
  s.settings.recentPeriodStart = relDay(-40);
  s.logs = {};
  api.setState(s);
  api.setRecentPeriodStart(relDay(-20));
  assert.equal(api.averagePeriodLength(), 5);
});

test('Changing the period start in settings moves the prediction', () => {
  const s = structuredClone(api.defaultState);
  s.settings.typicalCycleLength = 28;
  s.settings.recentPeriodStart = relDay(-40);
  s.logs = {};
  api.setState(s);
  api.setRecentPeriodStart(relDay(-40));
  const before = api.cycleData().latestStart;
  api.setRecentPeriodStart(relDay(-5));
  const out = api.getState();
  assert.notEqual(api.cycleData().latestStart, before);
  assert.equal(api.cycleData().latestStart, relDay(-5));
  assert.equal(out.logs[relDay(-40)], undefined, 'old placeholder should be removed');
});

test('Changing the period start keeps a real entry on the old date', () => {
  const s = structuredClone(api.defaultState);
  const old = relDay(-40);
  s.settings.recentPeriodStart = old;
  s.logs = { [old]: dayLog(old, 'heavy', { notes: 'real entry' }) };
  api.setState(s);
  api.setRecentPeriodStart(relDay(-5));
  assert.equal(api.getState().logs[old].notes, 'real entry');
});

test('Version comparison orders patch releases', () => {
  assert(api.compareVersions('2.1.0', '2.1.1') < 0);
  assert(api.compareVersions('2.10.0', '2.9.9') > 0);
  assert.equal(api.compareVersions('2.1.1', '2.1.1'), 0);
});

// ---- v3.0.0 tests ----

test('Fertile window looks ahead once this cycle\'s window has passed', () => {
  const s = structuredClone(api.defaultState);
  s.settings.typicalCycleLength = 28;
  const start = relDay(-26);
  s.settings.recentPeriodStart = start;
  s.logs = { [start]: dayLog(start, 'medium') };
  api.setState(s);
  const c = api.cycleData();
  const fw = api.fertileWindow(c);
  assert.equal(fw.next, true);
  assert(fw.end >= relDay(0), 'window shown must not be in the past');
  assert.equal(fw.ovulation, api.addDays(c.ovulation, c.predictedLength));
});

test('Fertile window stays on the current cycle before it ends', () => {
  const s = structuredClone(api.defaultState);
  const start = relDay(-8);
  s.settings.recentPeriodStart = start;
  s.logs = { [start]: dayLog(start, 'medium') };
  api.setState(s);
  const c = api.cycleData();
  const fw = api.fertileWindow(c);
  assert.equal(fw.next, false);
  assert.equal(fw.ovulation, c.ovulation);
});

test('Calendar projects the next three periods a cycle apart', () => {
  const s = structuredClone(api.defaultState);
  const start = relDay(-10);
  s.settings.recentPeriodStart = start;
  s.logs = { [start]: dayLog(start, 'medium') };
  api.setState(s);
  const c = api.cycleData();
  const p = api.projectedCycles(c, 3);
  assert.equal(p.length, 3);
  assert.equal(p[0].start, c.predictedStart);
  assert.equal(api.daysBetween(p[0].start, p[1].start), c.predictedLength);
  assert.equal(p[2].ovulation, api.addDays(p[2].start, -14));
});

test('Calendar fertile shading follows the setting and skips past cycles', () => {
  const s = structuredClone(api.defaultState);
  const start = relDay(-3);
  s.settings.recentPeriodStart = start;
  s.logs = { [start]: dayLog(start, 'medium') };
  s.settings.showFertileWindow = false;
  api.setState(s);
  let c = api.cycleData();
  assert.equal(api.calendarMarks().isFertile(c.ovulation), false);
  s.settings.showFertileWindow = true;
  api.setState(s);
  c = api.cycleData();
  const marks = api.calendarMarks();
  assert.equal(marks.isFertile(c.ovulation), true);
  assert.equal(marks.isFertile(api.addDays(start, -20)), false);
  assert.equal(marks.isPredicted(c.predictedStart), true);
});

test('Ring segments follow period length and ovulation in order', () => {
  const s = structuredClone(api.defaultState);
  const start = relDay(-5);
  s.settings.recentPeriodStart = start;
  s.settings.typicalCycleLength = 28;
  s.logs = { [start]: dayLog(start, 'medium') };
  api.setState(s);
  const seg = api.ringSegments(api.cycleData(), 5);
  assert.equal(seg.menstrual, Math.round(5 / 28 * 1000) / 10);
  assert(seg.menstrual <= seg.ovStart && seg.ovStart <= seg.ovEnd && seg.ovEnd <= 100);
  const short = api.ringSegments({ ...api.cycleData(), predictedLength: 10, ovulation: api.addDays(start, 2) }, 7);
  assert(short.ovStart >= short.menstrual, 'segments never overlap on short cycles');
});

test('Upgrading users with completed cycles are not shown the first-cycle celebration', () => {
  const s = structuredClone(api.defaultState);
  s.logs = {};
  [-60, -32].forEach(n => { for (let i = 0; i < 4; i++) { const d = relDay(n + i); s.logs[d] = dayLog(d, 'medium'); } });
  s.notifications.celebratedFirstCycle = false;
  api.setState(s);
  api.migrateState('2.1.1');
  assert.equal(api.getState().notifications.celebratedFirstCycle, true);
});

test('New users keep the first-cycle celebration available', () => {
  const s = structuredClone(api.defaultState);
  const d = relDay(-5);
  s.logs = { [d]: dayLog(d, 'medium') };
  api.setState(s);
  api.migrateState('2.1.1');
  assert.equal(api.getState().notifications.celebratedFirstCycle, false);
});

test('Backup reminder snoozes for a week', () => {
  const s = structuredClone(api.defaultState);
  s.onboardingComplete = true;
  api.setState(s);
  const backup = api.buildNotifications().find(n => n.type === 'backup');
  assert.equal(backup.actions.find(a => !a.primary).days, 7);
});

test('Labels use sentence case', () => {
  assert.equal(api.sentenceCase('breast tenderness'), 'Breast tenderness');
  assert.equal(api.sentenceCase('egg-white'), 'Egg-white');
});

// ---- v3.1.0 tests ----

function historyState(lengths, extra = {}) {
  const s = structuredClone(api.defaultState);
  s.logs = {};
  const total = lengths.reduce((a, b) => a + b, 0);
  let start = relDay(-total - 3);
  const starts = [start];
  for (const L of lengths) { start = api.addDays(start, L); starts.push(start); }
  for (const st of starts) for (let i = 0; i < 4; i++) { const d = api.addDays(st, i); s.logs[d] = dayLog(d, 'medium'); }
  Object.assign(s, extra);
  return { s, starts };
}

test('Alternating 28 and 30 day cycles give a 28–30 day range', () => {
  const { s } = historyState([28, 30, 28, 30, 28, 30]);
  api.setState(s);
  const c = api.cycleData();
  assert.equal(c.predictedLength, 29);
  assert.equal(c.rangeLow, 28);
  assert.equal(c.rangeHigh, 30);
  assert.equal(api.daysBetween(c.latestStart, c.earliest), 28);
  assert.equal(api.daysBetween(c.latestStart, c.latest), 30);
});

test('One unusually long cycle barely moves the estimate', () => {
  const { s } = historyState([28, 28, 28, 28, 28, 40]);
  api.setState(s);
  const c = api.cycleData();
  assert.equal(c.predictedLength, 28);
  assert(c.rangeHigh <= 30, `range should stay tight, got ${c.rangeHigh}`);
});

test('A steady lengthening trend is noticed and widens the range later', () => {
  const { s } = historyState([26, 27, 28, 29, 30, 31]);
  api.setState(s);
  const c = api.cycleData();
  assert.equal(c.trend.direction, 'longer');
  assert.equal(c.trend.from, 28);
  assert.equal(c.trend.to, 31);
  assert(c.rangeHigh >= 32);
  assert.match(api.cycleSummary(c).trendText, /a little longer \(28 → 31 days\)/);
});

test('A shortening trend widens the range earlier', () => {
  const { s } = historyState([33, 32, 31, 30, 29]);
  api.setState(s);
  const c = api.cycleData();
  assert.equal(c.trend.direction, 'shorter');
  assert(c.rangeLow <= 28);
});

test('Ordinary variation is not reported as a trend', () => {
  assert.equal(api.cycleTrend([28, 30, 28, 30]), null);
  assert.equal(api.cycleTrend([28, 29, 28, 29]), null);
  assert.equal(api.cycleTrend([28, 29, 30]), null, 'needs four cycles');
});

test('Summary describes the usual length and consistency', () => {
  const { s } = historyState([28, 30, 28, 30, 28, 30]);
  api.setState(s);
  const sum = api.cycleSummary(api.cycleData());
  assert.equal(sum.usual, '28–30 days');
  assert.equal(sum.consistency, 'Very consistent');
  assert.equal(sum.count, 6);
  const one = historyState([28]);
  api.setState(one.s);
  assert.equal(api.cycleSummary(api.cycleData()), null, 'needs two cycles');
});

test('Leaving a cycle out removes it from the estimate but keeps it listed', () => {
  const { s, starts } = historyState([28, 28, 40, 28]);
  s.excludedCycleStarts = [starts[2]];
  api.setState(s);
  const c = api.cycleData();
  assert.deepEqual([...c.recentLengths], [28, 28, 28]);
  assert.equal(c.cycles.length, 4);
  assert.equal(c.cycles.find(x => x.start === starts[2]).excluded, true);
});

test('A period marked as ended is not joined to bleeding two days later', () => {
  const s = structuredClone(api.defaultState);
  s.logs = {};
  ['2026-06-01', '2026-06-02', '2026-06-04'].forEach(d => { s.logs[d] = dayLog(d, 'medium'); });
  s.periodEnds = ['2026-06-02'];
  api.setState(s);
  api.rebuildPeriods();
  assert.equal(api.getState().periods.length, 2);
  s.periodEnds = [];
  api.setState(s);
  api.rebuildPeriods();
  assert.equal(api.getState().periods.length, 1);
});

test('A marked end makes the period complete for averages', () => {
  const s = structuredClone(api.defaultState);
  s.logs = {};
  for (let i = 0; i < 3; i++) { const d = relDay(-2 + i); s.logs[d] = dayLog(d, 'heavy'); }
  api.setState(s);
  assert.equal(api.currentPeriod().endDate, relDay(0));
  s.periodEnds = [relDay(0)];
  api.setState(s);
  assert.equal(api.currentPeriod(), null);
});

test('Quick logging keeps the rest of an existing entry', () => {
  const s = structuredClone(api.defaultState);
  const d = relDay(0);
  s.logs = { [d]: { ...dayLog(d, 'none', { countsAsPeriod: false, notes: 'kept' }), moods: ['calm'] } };
  api.setState(s);
  const entry = api.withBleeding(d, 'heavy');
  assert.equal(entry.bleeding, 'heavy');
  assert.equal(entry.countsAsPeriod, true);
  assert.equal(entry.notes, 'kept');
  assert.deepEqual([...entry.moods], ['calm']);
});

test('Individual reminder types can be switched off', () => {
  const s = structuredClone(api.defaultState);
  s.onboardingComplete = true;
  api.setState(s);
  assert(api.buildNotifications().some(n => n.type === 'checkin'));
  assert(api.buildNotifications().some(n => n.type === 'backup'));
  s.settings.reminderTypes = { ...s.settings.reminderTypes, checkin: false, backup: false };
  api.setState(s);
  assert(!api.buildNotifications().some(n => n.type === 'checkin'));
  assert(!api.buildNotifications().some(n => n.type === 'backup'));
});

test('Older saved settings without reminder types keep all reminders on', () => {
  const s = structuredClone(api.defaultState);
  delete s.settings.reminderTypes;
  api.setState(s);
  assert.equal(api.reminderOn('checkin'), true);
});

console.log(`\n${passed} core tests passed.`);
