'use strict';

// Runs the month-end remittance cutoff and direct-payment SQL on a real
// Postgres engine (PGlite), on top of the original remittance ledger tables.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');

const dir = path.join(__dirname, '..', 'supabase', 'migrations');
const lines = (file, from, to) => fs.readFileSync(path.join(dir, file), 'utf8').split('\n').slice(from - 1, to).join('\n');
const ledger = [
  lines('20260713213000_accumulated_booking_fee_remittances.sql', 557, 770),
  lines('20260713213000_accumulated_booking_fee_remittances.sql', 817, 949),
  lines('20260713213000_accumulated_booking_fee_remittances.sql', 967, 1035),
  lines('20260713234500_remittance_audit_metrics.sql', 11, 150),
].join('\n');
// The server clock is stubbed so month-end runs can be tested before Nov 30.
const migration = fs.readFileSync(path.join(dir, '20261102120000_month_end_remittance_cutoff.sql'), 'utf8')
  .replace(/\r\n/g, '\n')
  .replace('create extension if not exists pg_cron;', '')
  .replace(/clock_timestamp\(\)/g, 'public.test_clock()');

const OWNER = '00000000-0000-0000-0000-00000000000a';
const COURT_OWNER = '00000000-0000-0000-0000-00000000000b';

async function setup({ nov1Fees = 5140, extraAfterCutoff = true } = {}) {
  const db = new PGlite();
  await db.exec(`
    create schema auth; create schema storage; create schema cron; create schema supabase_migrations;
    create role authenticated; create role anon;
    create table public.session_stub (uid uuid, clock timestamptz);
    insert into session_stub values ('${OWNER}', '2026-11-02 10:00+08');
    create function auth.uid() returns uuid language sql as $$ select uid from public.session_stub $$;
    create function public.test_clock() returns timestamptz language sql as $$ select clock from public.session_stub $$;
    create table public.accounts (id uuid primary key, email text, role text, status text);
    insert into accounts values ('${OWNER}','owner@x.test','owner','active'), ('${COURT_OWNER}','court@x.test','court_owner','active');
    create function public.current_account_role() returns text language sql as $$
      select a.role from public.accounts a where a.id = auth.uid() and a.status = 'active' $$;
    create table storage.objects (bucket_id text, name text);
    create table cron.job (jobid bigserial primary key, jobname text, schedule text, command text);
    create function cron.schedule(n text, s text, c text) returns bigint language sql as $$
      insert into cron.job(jobname, schedule, command) values (n, s, c) returning jobid $$;
    create function cron.unschedule(id bigint) returns boolean language sql as $$
      delete from cron.job where jobid = id returning true $$;
    create table supabase_migrations.schema_migrations (version text primary key, name text, statements text[]);
    create table public.weekly_fees (id uuid, status text, billed_refs jsonb);
    create table public.bookings (
      ref text primary key, booking_group_ref text, created_at timestamptz default now(),
      booking_fee_earned_at timestamptz, court_id text, court_name text, date date,
      host_booking boolean, created_via text, booking_fee_amount_snapshot numeric,
      booking_fee_rate_snapshot numeric, booking_fee_type_snapshot text,
      booking_fee_units_snapshot numeric, booking_fee_snapshot_source text,
      booking_fee_ledger_eligible_snapshot boolean default true, weekly_fee_id uuid, billed_at timestamptz);
  `);
  await db.exec(ledger);
  const fee = (ref, earnedAt, hours) => db.query(
    `insert into bookings (ref, booking_fee_earned_at, court_id, court_name, date, booking_fee_amount_snapshot,
       booking_fee_rate_snapshot, booking_fee_type_snapshot, booking_fee_units_snapshot, booking_fee_snapshot_source)
     values ($1, $2, 'c1', 'Court 1', ($2::timestamptz)::date, $3 * 10, 10, 'per_hour', $3, 'test')`,
    [ref, earnedAt, hours]);
  // nov1Fees pesos earned between Oct 1 and the Nov 1, 1:55 PM cutoff.
  await fee('OCT-1', '2026-10-01 11:11:00+08', 14);
  await fee('NOV1-A', '2026-11-01 13:55:30+08', (nov1Fees - 140) / 10);
  if (extraAfterCutoff) await fee('NOV1-LATE', '2026-11-01 13:56:30+08', 3);
  const as = uid => db.query('update session_stub set uid = $1', [uid]);
  const at = time => db.query('update session_stub set clock = $1', [time]);
  const one = (sql, params) => db.query(sql, params).then(r => r.rows[0]);
  return { db, fee, as, at, one };
}

test('migration freezes exactly P5,140 at Nov 1 1:55 PM and schedules the daily job', async () => {
  const { db, one } = await setup();
  await db.exec(migration);
  const r = await one(`select remittance_ref, amount_due::float amt, cycle_due_on::text due, status, prepared_by_role,
    owner_override, timezone('Asia/Manila', cutoff_at)::text cut from booking_fee_remittances`);
  assert.equal(r.amt, 5140);
  assert.equal(r.due, '2026-11-08');
  assert.equal(r.status, 'prepared');
  assert.equal(r.prepared_by_role, 'owner');
  assert.equal(r.owner_override, true);
  assert.match(r.cut, /^2026-11-01 13:55:59\.999999/);
  assert.deepEqual((await one('select array_agg(booking_ref order by booking_ref) refs from booking_fee_unclaimed_rows()')).refs, ['NOV1-LATE']);
  const job = await one('select schedule, command from cron.job');
  assert.equal(job.schedule, '5 16 * * *');
  assert.match(job.command, /run_booking_fee_month_end_cutoff/);
  // Re-running the migration is harmless.
  await db.exec(migration);
  assert.equal((await one('select count(*)::int n from booking_fee_remittances')).n, 1);
  assert.equal((await one('select count(*)::int n from cron.job')).n, 1);
});

test('migration aborts and saves nothing when the Nov 1 total is not P5,140', async () => {
  const { db, one } = await setup({ nov1Fees: 5150 });
  await assert.rejects(db.exec(migration), /Expected P5,140.00.*found P5150.00.*Nothing was saved/);
  await db.exec('rollback');
  assert.equal((await one('select count(*)::int n from booking_fee_remittances')).n, 0);
});

test('month-end job closes November at 11:59:59 PM PHT on Nov 30, once', async () => {
  const { db, fee, at, one } = await setup();
  await db.exec(migration);
  await fee('NOV30-LATE', '2026-11-30 23:59:00+08', 2);
  await fee('DEC1', '2026-12-01 00:00:10+08', 1);
  // Before December starts, nothing to close.
  assert.equal((await one(`select run_booking_fee_month_end_cutoff('2026-11-30 23:00+08') id`)).id, null);
  await at('2026-12-01 00:05+08');
  const id = (await one(`select run_booking_fee_month_end_cutoff('2026-12-01 00:05+08') id`)).id;
  assert.ok(id);
  const r = await one(`select amount_due::float amt, cycle_due_on::text due, prepared_by_role, prepared_by_user_id,
    timezone('Asia/Manila', cutoff_at)::text cut from booking_fee_remittances where id = $1`, [id]);
  assert.equal(r.amt, 50); // NOV1-LATE 3h + NOV30-LATE 2h
  assert.equal(r.due, '2026-12-07');
  assert.equal(r.prepared_by_role, 'system');
  assert.equal(r.prepared_by_user_id, null);
  assert.match(r.cut, /^2026-11-30 23:59:59\.999999/);
  assert.equal((await one(`select run_booking_fee_month_end_cutoff('2026-12-02 00:05+08') id`)).id, null);
  assert.deepEqual((await one('select array_agg(booking_ref) refs from booking_fee_unclaimed_rows()')).refs, ['DEC1']);
});

test('month-end job does not close October (automatic cutoffs start with November)', async () => {
  const { db, one } = await setup();
  await db.exec(migration.replace(/do \$\$\ndeclare\n  cutoff_time constant[\s\S]*?\nend;\n\$\$;/, ''));
  assert.equal((await one(`select run_booking_fee_month_end_cutoff('2026-11-03 00:05+08') id`)).id, null);
  assert.equal((await one('select count(*)::int n from booking_fee_remittances')).n, 0);
});

test('owner may set a past cutoff time; court owner may not; future cutoff refused', async () => {
  const { db, as, one } = await setup();
  await db.exec(migration);
  await as(COURT_OWNER);
  await assert.rejects(db.query(`select prepare_booking_fee_remittance('key-court-1', true, null, 'early', '2026-11-01 14:00+08')`), /Only the system owner/);
  await assert.rejects(db.query(`select prepare_booking_fee_remittance('key-court-2')`), /runs automatically at 11:59 PM on Nov 30, 2026/);
  await as(OWNER);
  await assert.rejects(db.query(`select prepare_booking_fee_remittance('key-own-1', true, null, 'future', now() + interval '1 day')`), /cannot be in the future/);
  await assert.rejects(db.query(`select prepare_booking_fee_remittance('key-own-2', true, null, 'before last', '2026-11-01 12:00+08')`), /later than the previous cutoff \(Nov 1, 2026 1:55 PM PHT\)/);
  await assert.rejects(db.query(`select prepare_booking_fee_remittance('key-own-3', true, null, 'same due', '2026-11-01 14:00+08')`), /already due on Nov 8, 2026/);
  const res = await one(`select prepare_booking_fee_remittance('key-own-4', true, '2026-11-09', 'manual close', '2026-11-01 14:00+08') r`);
  assert.equal(Number(res.r.remittance.amount_due), 30);
  assert.equal(res.r.remittance.cycle_due_on, '2026-11-09');
  assert.equal(res.r.remittance.prepared_by_role, 'owner');
  // Same key again returns the same batch.
  const again = await one(`select prepare_booking_fee_remittance('key-own-4', true, '2026-11-09', 'manual close', '2026-11-01 14:00+08') r`);
  assert.equal(again.r.remittance.id, res.r.remittance.id);
});

test('month-end job picks the next free due date when a manual cutoff already owns it', async () => {
  const { db, fee, at, one } = await setup();
  await db.exec(migration);
  await at('2026-12-01 00:05+08');
  await db.query(`select booking_fee_freeze_remittance('2026-11-30 12:00+08', '2026-12-07', null, 'owner', 'manual-nov-30', true, 'noon close')`);
  await fee('NOV30-PM', '2026-11-30 18:00+08', 1);
  const id = (await one(`select run_booking_fee_month_end_cutoff('2026-12-01 00:05+08') id`)).id;
  const r = await one('select cycle_due_on::text due, amount_due::float amt from booking_fee_remittances where id = $1', [id]);
  assert.deepEqual(r, { due: '2026-12-08', amt: 10 });
});

test('owner records a direct cash payment without a receipt and the remittance settles', async () => {
  const { db, as, one } = await setup();
  await db.exec(migration);
  const id = (await one('select id from booking_fee_remittances')).id;
  await as(COURT_OWNER);
  await assert.rejects(db.query(`select record_booking_fee_remittance_direct_payment($1, 5140, 'cash', null, null, null, null, 'direct-key-c')`, [id]), /Only the active system owner/);
  await as(OWNER);
  await assert.rejects(db.query(`select record_booking_fee_remittance_direct_payment($1, 6000, 'cash', null, null, null, null, 'direct-key-0')`, [id]), /no more than the remaining balance of 5140.00/);
  const part = await one(`select record_booking_fee_remittance_direct_payment($1, 2000, 'gcash', '1234 5678 9', '2026-11-01 15:00+08', null, 'first half', 'direct-key-1') r`, [id]);
  assert.equal(part.r.remittance.status, 'partially_settled');
  // Same key again is a no-op.
  await db.query(`select record_booking_fee_remittance_direct_payment($1, 2000, 'gcash', '1234 5678 9', null, null, null, 'direct-key-1')`, [id]);
  const done = await one(`select record_booking_fee_remittance_direct_payment($1, null, 'cash', null, null, null, null, 'direct-key-2') r`, [id]);
  assert.equal(done.r.remittance.status, 'settled');
  assert.equal(Number(done.r.remittance.amount_settled), 5140);
  const pays = done.r.payments;
  assert.equal(pays.length, 2);
  assert.ok(pays.every(p => p.recorded_directly && p.status === 'accepted' && p.proof_path === null));
  assert.match(pays.find(p => p.payment_method === 'cash').payment_reference, /^DIRECT-REM-20261108-/);
  assert.equal(pays.find(p => p.payment_method === 'gcash').paid_at && new Date(pays.find(p => p.payment_method === 'gcash').paid_at).toISOString(), '2026-11-01T07:00:00.000Z');
  assert.ok(done.r.events.some(e => e.event_type === 'settled'));
  await assert.rejects(db.query(`select record_booking_fee_remittance_direct_payment($1, 1, 'cash', null, null, null, null, 'direct-key-3')`, [id]), /already closed/);
});

test('direct payment is blocked while a court-owner proof waits for review', async () => {
  const { db, as, one } = await setup();
  await db.exec(migration);
  const id = (await one('select id from booking_fee_remittances')).id;
  // A court owner's proof awaiting review (as submit_booking_fee_remittance leaves it).
  await db.query(`insert into booking_fee_remittance_payments (remittance_id, amount_submitted, payment_method, payment_reference,
    normalized_reference, proof_path, status, submitted_at, submitted_by_user_id, submission_idempotency_key)
    values ($1, 5140, 'gcash', 'GC123456', 'GC123456', $2, 'pending', now(), $3, 'submit-key-1')`, [id, `${id}/${COURT_OWNER}/r.jpg`, COURT_OWNER]);
  await assert.rejects(db.query(`select record_booking_fee_remittance_direct_payment($1, 5140, 'cash', null, null, null, null, 'direct-key-9')`, [id]), /waiting for review/);
});
