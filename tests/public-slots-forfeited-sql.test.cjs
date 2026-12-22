const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { PGlite } = require('@electric-sql/pglite');

const dir = path.join(__dirname, '..', 'supabase', 'migrations');
const read = file => fs.readFileSync(path.join(dir, file), 'utf8').replace(/\r\n/g, '\n');

test('guests see forfeited courts as free and every active booking as taken', async () => {
  const db = new PGlite();
  await db.exec(`
    create schema supabase_migrations;
    create table supabase_migrations.schema_migrations (version text primary key, name text, statements text[]);
    create table public.bookings (ref text, court_id text, date date, slots text[], status text, created_at timestamptz default now());
    insert into public.bookings values
      ('forfeited', 'c1', '2026-12-22', '{19,20,21}', 'forfeited', now()),
      ('cancelled', 'c1', '2026-12-22', '{18}', 'cancelled', now()),
      ('expired',   'c1', '2026-12-22', '{17}', 'verifying', now() - interval '16 minutes'),
      ('held',      'c1', '2026-12-22', '{16}', 'verifying', now()),
      ('pending',   'c1', '2026-12-22', '{15}', 'pending', now()),
      ('confirmed', 'c2', '2026-12-22', '{14}', 'confirmed', now()),
      ('completed', 'c2', '2026-12-22', '{13}', 'completed', now());
  `);
  const slots = async () => (await db.query(`select court_id || ' ' || hour || ' ' || status s from public_booking_slots('2026-12-22') order by hour`)).rows.map(r => r.s);
  const old = read('20260625120000_security_lockdown.sql');
  const start = old.indexOf('create or replace function public.public_booking_slots');
  await db.exec(old.slice(start, old.indexOf('$$;', start) + 3));
  assert.ok((await slots()).includes('c1 19 booked'), 'the old version shows the bug');

  await db.exec(read('20261222120000_public_slots_release_forfeited.sql'));
  assert.deepEqual(await slots(), ['c2 13 booked', 'c2 14 booked', 'c1 15 booked', 'c1 16 processing']);
});
