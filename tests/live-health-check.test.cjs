const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { PGlite } = require('@electric-sql/pglite');

const root = path.join(__dirname, '..');
const load = () => import('../tools/live-health-check.mjs');

async function database() {
  const db = new PGlite();
  await db.exec(`
    create schema cron;
    create table cron.job (jobname text, active boolean);
    create table public.courts (id text, name text, rate numeric);
    insert into public.courts values ('c1', 'Court 1', 300);
    create table public.bookings (
      ref text, court_id text, date date, slots text[], status text, payment_status text, created_at timestamptz default now(),
      booking_fee_amount_snapshot numeric default 10, booking_fee_earned_at timestamptz default now(), booking_fee_ledger_eligible_snapshot boolean default true
    );
    create table public.unclaimed (fee_earned_at timestamptz);
    create function public.booking_fee_unclaimed_rows() returns setof public.unclaimed language sql stable as 'select * from public.unclaimed';
    create function public.calculate_booking_court_total(text, text[], date) returns numeric language sql stable as 'select 300::numeric';
    insert into cron.job values ('booking-fee-month-end-cutoff', true), ('process-admin-device-notifications', true),
      ('process-host-balance-deadlines', true), ('process-payment-review-notifications', true);
  `);
  const book = (ref, slots, status = 'confirmed', extra = {}) => db.query(
    `insert into bookings (ref, court_id, date, slots, status, payment_status, created_at, booking_fee_earned_at)
     values ($1, 'c1', (now() at time zone 'Asia/Manila')::date + 1, $2, $3, 'paid', now() - $4::interval, $5)`,
    [ref, slots, status, extra.age || '0 minutes', extra.noFee ? null : new Date()]);
  // Every query must work in a read-only transaction: the check may not write.
  const rows = async sql => {
    await db.exec('begin transaction read only');
    try { return (await db.query(sql)).rows; } finally { await db.exec('rollback'); }
  };
  return { db, book, rows };
}

test('a healthy system reports nothing', async () => {
  const { PROBLEMS_SQL, PRICES_SQL, TAKEN_SQL, DAYS } = await load();
  const { book, rows } = await database();
  await book('A', '{10,11}');
  await book('B', '{12}');
  await book('forfeited', '{10}', 'forfeited');
  await book('cancelled', '{11}', 'cancelled');
  await book('expired', '{12}', 'verifying', { age: '20 minutes' });
  assert.deepEqual(await rows(PROBLEMS_SQL), []);
  assert.deepEqual((await rows(TAKEN_SQL)).map(r => r.slot.split('|')[2]).sort(), ['10', '11', '12']);
  assert.equal((await rows(PRICES_SQL)).length, DAYS * 16);
});

test('each kind of stored problem is reported', async () => {
  const { PROBLEMS_SQL } = await load();
  const { db, book, rows } = await database();
  await book('A', '{10,11}');
  await book('B', '{11}');
  await book('C', '{15}', 'confirmed', { noFee: true });
  await db.exec(`insert into unclaimed values (now() - interval '40 days');
    update cron.job set active = false where jobname = 'process-host-balance-deadlines';`);
  // The cutoff has one hour to run at the start of a month.
  const early = (await rows(`select now() <= (date_trunc('month', now() at time zone 'Asia/Manila') + interval '1 hour') at time zone 'Asia/Manila' as early`))[0].early;
  const problems = (await rows(PROBLEMS_SQL)).map(r => r.problem).join('\n');
  assert.match(problems, /Double booking: Court 1 on .* at 11:00/);
  assert.doesNotMatch(problems, /at 10:00/);
  assert.match(problems, /1 paid booking\(s\) have no booking fee/);
  assert.match(problems, /missing or off: process-host-balance-deadlines/);
  if (!early) assert.match(problems, /cutoff missed 1 booking fee/);
});

test('the forfeited-booking bug would be reported in plain words', async () => {
  const { compareSlots } = await load();
  assert.deepEqual(
    compareSlots(new Set(['c1|2026-12-22|9']), new Set(['c1|2026-12-22|19']), { c1: 'Court 1' }),
    ['Guests see "booked" but it is free: Court 1 on 2026-12-22 at 19:00', 'Guests see "free" but it is booked: Court 1 on 2026-12-22 at 9:00']);
});

test('page prices are compared with database prices, promo dates included', async () => {
  const { pagePricing, comparePrices } = await load();
  const tiers = [
    { from: 8, to: 24, rate: 250, dateFrom: '2026-12-15', dateTo: '2026-12-31' },
    { from: 8, to: 24, rate: 300 },
  ];
  const priceOnPage = pagePricing(fs.readFileSync(path.join(root, 'index.html'), 'utf8'), tiers);
  const courts = [{ id: 'c1', name: 'Court 1', rate: 300, rate_schedule: null }];
  const row = (date, price) => ({ court_id: 'c1', date, hour: 9, price });
  assert.deepEqual(comparePrices([row('2026-12-31', 250), row('2027-01-01', 300)], courts, priceOnPage), []);
  assert.match(comparePrices([row('2027-01-01', 250)], courts, priceOnPage)[0], /differ for 1 slot.*Court 1 on 2027-01-01 at 9:00/);
});

test('every route to the live site runs the checks first', () => {
  const read = file => fs.readFileSync(path.join(root, file), 'utf8');
  assert.match(read('.githooks/pre-push'), /exec node tools\/run-checks\.mjs/);
  const deploy = read('deploy-cloudflare-pages.ps1');
  assert.ok(deploy.indexOf('run-checks.mjs') > 0 && deploy.indexOf('run-checks.mjs') < deploy.indexOf('pages deploy'));
  assert.match(read('.github/workflows/tests.yml'), /node tools\/run-checks\.mjs/);
});
