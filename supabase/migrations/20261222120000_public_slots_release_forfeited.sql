-- ============================================================================
-- Show forfeited reservations as free on the public booking page
--
-- A host reservation whose balance is unpaid by the deadline becomes
-- "forfeited" and its courts are released. Admin screens and the double-booking
-- guard already treat it as free; this public availability read did not.
-- ============================================================================

begin;

create or replace function public.public_booking_slots(p_date date, p_court_id text default null)
returns table (
  court_id text,
  date date,
  hour integer,
  status text
)
language sql
stable
security definer
set search_path = public
as $$
  select
    b.court_id,
    b.date,
    h::integer as hour,
    case when b.status = 'verifying' then 'processing' else 'booked' end as status
  from public.bookings b
  cross join lateral unnest(b.slots) as h
  where b.date = p_date
    and (p_court_id is null or b.court_id = p_court_id)
    and b.status not in ('cancelled', 'forfeited')
    and not (
      b.status = 'verifying'
      and b.created_at < now() - interval '15 minutes'
    );
$$;

insert into supabase_migrations.schema_migrations(version, name, statements)
values ('20261222120000', 'public_slots_release_forfeited', array['public availability releases forfeited reservations'])
on conflict (version) do nothing;

notify pgrst, 'reload schema';

commit;
