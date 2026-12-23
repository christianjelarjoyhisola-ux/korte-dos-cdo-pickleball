const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8').replace(/\r\n/g, '\n');

test('a closed date says holiday, and a blocked court still says maintenance', () => {
  const start = html.indexOf('const HOLIDAY_CLOSED_TEXT');
  const end = html.indexOf('\n}', html.indexOf('function courtAvailabilityBadge(')) + 2;
  const badge = vm.runInNewContext(`${html.slice(start, end)}; courtAvailabilityBadge`, {
    todayStr: () => '2026-12-23', isMaintenanceHour: () => false, isOpenPlayHour: () => false,
  });
  const day = { date: '2026-12-25', allSlots: [8, 9], curHour: -1, bookedHours: new Set(), courtId: 'c1' };
  assert.equal(badge({ ...day, blocked: true, holiday: true }).text, '🔒 Closed for the holiday');
  assert.equal(badge({ ...day, blocked: true }).text, '🔧 Maintenance');
  assert.equal(badge({ ...day, blocked: false }).text, '⚡ 2 available');
});

test('no closed-date message uses the old wording', () => {
  assert.doesNotMatch(html, /This date is blocked|This date is unavailable/);
  assert.equal(html.match(/courtAvailabilityBadge\(\{ blocked: blk, holiday, date/g).length, 2);
});
