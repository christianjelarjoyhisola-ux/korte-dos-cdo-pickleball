const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { PGlite } = require('@electric-sql/pglite');

const migration = fs.readFileSync(
  path.join(__dirname, '..', 'supabase', 'migrations', '20261205120000_owner_confirmed_receipts.sql'),
  'utf8',
).replace(/\r\n/g, '\n');

const OWNER = '00000000-0000-4000-8000-000000000001';
const COURT_OWNER = '00000000-0000-4000-8000-000000000002';
const STAFF = '00000000-0000-4000-8000-000000000003';
const HASH = 'a'.repeat(64);

// Only the columns and helpers apply_payment_review_decision reads are stubbed.
const schema = `
  create role anon; create role authenticated; create role service_role;
  create schema supabase_migrations;
  create table supabase_migrations.schema_migrations (version text primary key, name text, statements text[]);
  create table public.accounts (id uuid primary key, role text, status text);
  create table public.bookings (
    ref text primary key, booking_group_ref text, status text, payment_status text,
    payment_method text, gcash_ref text, total numeric, downpayment numeric,
    receipt_image_url text, receipt_image_hash text, receipt_status text,
    receipt_flags text[], receipt_verified_at timestamptz, created_at timestamptz default now()
  );
  create table public.receipt_verifications (
    id bigserial primary key, booking_ref text, image_hash text, extracted jsonb, created_at timestamptz default now()
  );
  create table public.used_gcash_refs (gcash_ref text primary key, booking_ref text, provider text);
  create table public.payment_review_decisions (
    id bigserial primary key, receipt_verification_id bigint, booking_ref text, booking_group_ref text,
    decision text, actor_user_id uuid, actor_role text, reason text,
    prior_receipt_status text, prior_receipt_flags text[]
  );
  create function public.payment_review_ledger_keys(p_extracted jsonb, p_provider text, p_ref text)
  returns table (ledger_key text, provider_key text) language sql as $$
    select p_provider || ':' || p_ref, p_provider where nullif(p_ref, '') is not null
  $$;
  insert into public.accounts values
    ('${OWNER}', 'owner', 'active'), ('${COURT_OWNER}', 'court_owner', 'active'), ('${STAFF}', 'staff', 'active');
`;

async function setup() {
  const db = new PGlite();
  await db.exec(schema);
  await db.exec(migration);
  const one = async (sql, params) => (await db.query(sql, params)).rows[0];
  const pending = async (ref, paymentRef, extra = {}) => {
    await db.query(
      `insert into bookings (ref, booking_group_ref, status, payment_status, payment_method, gcash_ref, total, downpayment,
         receipt_image_url, receipt_image_hash, receipt_status, receipt_flags)
       values ($1, $2, 'pending', 'for_verification', 'gcash', $3, 930, 930, 'receipts/x.jpg', '${HASH}', 'flagged', '{REF_ALREADY_USED}')`,
      [ref, extra.groupRef || null, paymentRef],
    );
    await db.query(`insert into receipt_verifications (booking_ref, image_hash, extracted) values ($1, '${HASH}', '{}')`, [ref]);
  };
  const decide = (ref, actor, role) => one(
    `select apply_payment_review_decision($1, 'approve', $2::uuid, $3, null) result`,
    [ref, actor, role],
  );
  // Another booking already claimed the reference.
  await db.query(`insert into used_gcash_refs values ('gcash:000000000000', 'PB-OTHER-0001', 'gcash')`);
  return { db, one, pending, decide };
}

test('system owner confirms a receipt whose reference another booking already used', async () => {
  const { one, pending, decide } = await setup();
  await pending('PB-MX8AC11A-VOPK', '000000000000');

  const { result } = await decide('PB-MX8AC11A-VOPK', OWNER, 'owner');

  assert.equal(result.status, 'confirmed');
  assert.equal(result.paymentStatus, 'paid');
  assert.equal(result.ownerOverride, true);
  const booking = await one(`select status, payment_status from bookings where ref = 'PB-MX8AC11A-VOPK'`);
  assert.deepEqual({ ...booking }, { status: 'confirmed', payment_status: 'paid' });
  const decision = await one('select actor_role, reason from payment_review_decisions');
  assert.equal(decision.actor_role, 'owner');
  assert.match(decision.reason, /Confirmed by owner despite a payment reference already used by PB-OTHER-0001/);
  // The other booking keeps its claim on the reference.
  assert.equal((await one(`select booking_ref from used_gcash_refs where gcash_ref = 'gcash:000000000000'`)).booking_ref, 'PB-OTHER-0001');
});

test('court owner may also confirm it', async () => {
  const { pending, decide } = await setup();
  await pending('PB-COURT-OWNER', '000000000000');

  const { result } = await decide('PB-COURT-OWNER', COURT_OWNER, 'court_owner');

  assert.equal(result.status, 'confirmed');
  assert.equal(result.ownerOverride, true);
});

test('staff are still stopped by a duplicate reference', async () => {
  const { db, one, pending, decide } = await setup();
  await pending('PB-STAFF-0001', '000000000000');

  await assert.rejects(decide('PB-STAFF-0001', STAFF, 'staff'), /Duplicate payment reference/);
  await db.exec('rollback').catch(() => {});
  assert.equal((await one(`select status from bookings where ref = 'PB-STAFF-0001'`)).status, 'pending');
});

test('owner confirms a receipt with no readable reference; staff cannot', async () => {
  const { db, pending, decide } = await setup();
  await pending('PB-NOREF-0001', '');
  await pending('PB-NOREF-0002', '');

  await assert.rejects(decide('PB-NOREF-0002', STAFF, 'staff'), /no authoritative payment replay key/);
  await db.exec('rollback').catch(() => {});
  const { result } = await decide('PB-NOREF-0001', OWNER, 'owner');
  assert.equal(result.status, 'confirmed');
  assert.equal(result.ownerOverride, true);
});

test('an unused reference confirms normally without an override note', async () => {
  const { one, pending, decide } = await setup();
  await pending('PB-CLEAN-0001', '1234567890123');

  const { result } = await decide('PB-CLEAN-0001', OWNER, 'owner');

  assert.equal(result.status, 'confirmed');
  assert.equal(result.ownerOverride, false);
  assert.equal((await one('select reason from payment_review_decisions')).reason, null);
  assert.equal((await one(`select booking_ref from used_gcash_refs where gcash_ref = 'gcash:1234567890123'`)).booking_ref, 'PB-CLEAN-0001');
});
