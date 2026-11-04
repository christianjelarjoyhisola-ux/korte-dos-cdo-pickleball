const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const test = require('node:test');
const vm = require('node:vm');

const adminSource = readFileSync('admin.html', 'utf8');

function extractFunction(name) {
  const start = adminSource.indexOf(`async function ${name}(`);
  assert.notEqual(start, -1, `${name} must exist`);
  const bodyStart = adminSource.indexOf('{', start);
  let depth = 0;
  for (let index = bodyStart; index < adminSource.length; index += 1) {
    if (adminSource[index] === '{') depth += 1;
    if (adminSource[index] === '}') depth -= 1;
    if (depth === 0) return adminSource.slice(start, index + 1);
  }
  throw new Error(`Could not extract ${name}`);
}

function court(ref, courtName) {
  return { ref, groupRef: 'PB-MVAFKPDE-XVNX-G', courtName, date: '2026-11-25', startTime: '7:00 PM', endTime: '10:00 PM' };
}

function loadGroupLookup(db) {
  const context = {
    DB: db,
    bookingGroupKey: b => (b?.groupRef ? `group:${b.groupRef}` : `single:${b?.ref || ''}`),
    groupBookings: rows => (rows.length ? [{ items: rows, refs: rows.map(b => b.ref), primaryRef: rows[0].ref }] : []),
  };
  vm.runInNewContext(`${extractFunction('getBookingGroupByRef')}; this.getBookingGroupByRef = getBookingGroupByRef;`, context);
  return context.getBookingGroupByRef;
}

test('a grouped booking keeps every court even when the full history read comes back empty', async () => {
  const rows = [court('PB-MVAFKPDE-FPAH', 'Court 1'), court('PB-MVAFKPDE-F6J8', 'Court 2'), court('PB-MVAFKPDE-LY0X', 'Court 3')];
  const getBookingGroupByRef = loadGroupLookup({
    getBookingByRef: async ref => rows.find(b => b.ref === ref) || null,
    // getBookings() returns [] when any history page fails; it must not be used.
    getBookings: async () => [],
    getBookingsByGroupRef: async groupRef => rows.filter(b => b.groupRef === groupRef),
  });

  const group = await getBookingGroupByRef('PB-MVAFKPDE-FPAH');

  assert.deepEqual([...group.refs].sort(), ['PB-MVAFKPDE-F6J8', 'PB-MVAFKPDE-FPAH', 'PB-MVAFKPDE-LY0X']);
  assert.deepEqual(group.items.map(b => b.courtName), ['Court 1', 'Court 2', 'Court 3']);
});

test('a failed group read stops the email instead of sending one court', async () => {
  const getBookingGroupByRef = loadGroupLookup({
    getBookingByRef: async () => court('PB-MVAFKPDE-FPAH', 'Court 1'),
    getBookings: async () => [],
    getBookingsByGroupRef: async () => { throw new Error('network down'); },
  });

  await assert.rejects(getBookingGroupByRef('PB-MVAFKPDE-FPAH'), /network down/);
});

test('a single booking without a group still resolves to itself', async () => {
  const single = { ref: 'PB-SINGLE-0001', courtName: 'Court 2' };
  const getBookingGroupByRef = loadGroupLookup({
    getBookingByRef: async () => single,
    getBookings: async () => [],
    getBookingsByGroupRef: async () => { throw new Error('should not query a group'); },
  });

  const group = await getBookingGroupByRef('PB-SINGLE-0001');

  assert.deepEqual([...group.refs], ['PB-SINGLE-0001']);
});
