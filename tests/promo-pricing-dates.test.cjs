const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { PGlite } = require('@electric-sql/pglite');

const dir = path.join(__dirname, '..', 'supabase', 'migrations');
const read = file => fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
const migration = read(path.join(dir, '20261215090000_promo_pricing_dates.sql'));

const REGULAR = [{ from: 8, to: 16, rate: 300 }, { from: 16, to: 24, rate: 350 }, { from: 0, to: 1, rate: 350 }];
const dates = { dateFrom: '2026-12-15', dateTo: '2026-12-31' };
// Promo rows are listed last on purpose: they must win wherever they sit.
const TIERS = [...REGULAR, ...REGULAR.map(t => ({ ...t, rate: t.rate - 50, ...dates }))];
// play date, hour, expected rate
const CASES = [
  ['2026-12-14', 15, 300], ['2026-12-14', 16, 350],
  ['2026-12-15', 8, 250], ['2026-12-15', 15, 250], ['2026-12-15', 16, 300],
  ['2026-12-31', 23, 300], ['2027-01-01', 0, 350], ['2027-01-01', 8, 300], ['2027-01-01', 23, 350],
  ['2025-12-20', 8, 300],
];

function functionSql(file, name, last = false) {
  const sql = read(path.join(dir, file));
  const head = `create or replace function public.${name}(`;
  const start = last ? sql.lastIndexOf(head) : sql.indexOf(head);
  assert.notEqual(start, -1, name);
  const open = /as (\$\w*\$)/.exec(sql.slice(start));
  const bodyStart = start + open.index + open[0].length;
  return sql.slice(start, sql.indexOf(`${open[1]};`, bodyStart) + open[1].length + 1);
}

const CALLERS = [
  ['20260712130000_host_booking_hold_security.sql', 'prepare_authenticated_host_booking_hold', ['new.slots, new.date)']],
  ['20260826140000_public_demand_campaign_slot_offers.sql', 'get_public_demand_campaign_slot_offers', ['array[offered.slot_hour::text], p_date']],
  ['20260826140000_public_demand_campaign_slot_offers.sql', 'apply_matching_demand_campaign', ['booking.eligible_slots, booking.date', 'slot_scope.eligible_slots, booking.date']],
  ['20260826160000_public_demand_campaign_featured_offers.sql', 'get_public_demand_campaign_featured_offers', ['array[offered.slot_hour::text], offered.offer_date']],
  ['20260826180000_profit_learning_v2.sql', 'finalize_profit_learning_occurrence_outcomes', ['array[occurrence.slot_hour::text], occurrence.play_date']],
  ['20260826210000_single_best_move.sql', 'create_profit_learning_experiment_from_recommendation', ["array[(recommendation ->> 'start_hour')::text], generated.day_value::date"]],
  ['20260826220000_public_featured_court_hour.sql', 'get_public_featured_court_hour', ['array[occurrence.slot_hour::text], occurrence.play_date']],
];

async function setup() {
  const db = new PGlite();
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema supabase_migrations;
    create table supabase_migrations.schema_migrations (version text primary key, name text, statements text[]);
    create table public.courts (id text primary key, rate numeric, rate_schedule jsonb);
    create table public.settings (key text primary key, value text);
    insert into public.courts values ('c1', 300, null), ('own', 300, '[{"from":0,"to":24,"rate":500}]');
    set check_function_bodies = off;
  `);
  await db.exec(functionSql('20260712130000_host_booking_hold_security.sql', 'calculate_booking_court_total'));
  for (const [file, name] of CALLERS) await db.exec(functionSql(file, name));
  await db.query(`insert into settings values ('pricing_tiers', $1)`, [JSON.stringify(TIERS)]);
  return db;
}

test('database prices promo dates and everyday dates correctly', async () => {
  const db = await setup();
  await db.exec(migration);
  const price = async (court, slots, date) => Number((await db.query(
    'select calculate_booking_court_total($1, $2::text[], $3::date) v', [court, slots, date])).rows[0].v);
  for (const [date, hour, rate] of CASES) assert.equal(await price('c1', [String(hour)], date), rate, `${date} ${hour}`);
  assert.equal(await price('c1', ['15', '16'], '2026-12-20'), 550);
  assert.equal(await price('own', ['15'], '2026-12-20'), 500);
  // No date: everyday price.
  assert.equal(Number((await db.query(`select calculate_booking_court_total('c1', array['8']) v`)).rows[0].v), 300);
});

test('every dated caller passes its play date, and an unexpected one stops the migration', async () => {
  const db = await setup();
  await db.exec(migration);
  for (const [, name, expected] of CALLERS) {
    const { def } = (await db.query('select pg_get_functiondef(oid) def from pg_proc where proname = $1', [name])).rows[0];
    for (const text of expected) assert.ok(def.includes(text), `${name}: ${text}`);
  }
  // Running it twice must not add the date again.
  await assert.rejects(db.exec(migration), /not as expected/);
});

function extract(source, name) {
  const start = source.lastIndexOf(`function ${name}(`);
  assert.notEqual(start, -1, name);
  let depth = 0;
  for (let i = source.indexOf(') {', start) + 2; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    if (source[i] === '}' && (depth -= 1) === 0) return source.slice(start, i + 1);
  }
  throw new Error(name);
}

test('booking page uses the play date for prices and the price range', () => {
  const html = read(path.join(__dirname, '..', 'index.html'));
  const names = ['pricingTiersForDate', 'getRateForHourFromTiers', 'allPricingTiersForCourt', 'getPricingTiersForCourt', 'openHourRates', 'courtRateRangeLabel', 'selectionCourtFee'];
  const ctx = { _settingsTiers: TIERS, pricingTiers: TIERS, openHour: 8, closeHour: 24, fmt: String };
  vm.runInNewContext(names.map(n => extract(html, n)).join('\n'), ctx);
  const court = { id: 'c1', rate: 300, rateSchedule: null };
  for (const [date, hour, rate] of CASES) {
    assert.equal(ctx.getRateForHourFromTiers(hour, ctx.getPricingTiersForCourt(court, date), 300), rate, `${date} ${hour}`);
    assert.equal(ctx.selectionCourtFee({ date, slots: [hour], rate: 300, tiers: TIERS }), rate);
  }
  assert.equal(ctx.courtRateRangeLabel(court, '2026-12-20'), '₱250–₱300/hr');
  assert.equal(ctx.courtRateRangeLabel(court, '2027-01-01'), '₱300–₱350/hr');
});

test('admin booking form and calendar use the play date', () => {
  const html = read(path.join(__dirname, '..', 'admin.html'));
  const names = ['parsePricingTiers', 'pricingTiersForDate', '_nbGetPricingTiersForCourt', '_nbGetRateForHour'];
  const ctx = { $: () => ({ value: '2027-01-01' }) };
  vm.runInNewContext(`${names.map(n => extract(html, n)).join('\n')}; _nbPricingTiers = parsePricingTiers(${JSON.stringify(JSON.stringify(TIERS))});`, ctx);
  for (const [date, hour, rate] of CASES) assert.equal(ctx._nbGetRateForHour({ rate: 300 }, hour, date), rate, `${date} ${hour}`);
  assert.equal(ctx._nbGetRateForHour({ rate: 300 }, 8), 300);
});

test('receipt checks price each booking by its play date', () => {
  const shared = read(path.join(__dirname, '..', 'supabase', 'functions', '_shared', 'booking-payment.ts'));
  assert.match(shared, /input\.bookingDate/);
  for (const fn of ['verify-gcash-receipt', 'create-payment-session']) {
    assert.match(read(path.join(__dirname, '..', 'supabase', 'functions', fn, 'index.ts')), /bookingDate: booking\.date/, fn);
  }
});
