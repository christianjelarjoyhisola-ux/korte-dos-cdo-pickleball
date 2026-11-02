-- ============================================================
-- MONTH-END REMITTANCE CUTOFF + DIRECT OWNER PAYMENTS
-- Date: 2026-11-02
--
-- 1. The booking-fee cycle now closes automatically at 11:59:59 PM PHT on the
--    last day of every month (first automatic close: Nov 30, 2026). Payment
--    for a month is due 7 days after its cutoff.
-- 2. The system owner may freeze a balance at an earlier, exact cutoff time
--    (a backdated cutoff) with a written reason.
-- 3. The system owner may record a payment the court owner already made to
--    them directly. It is accepted immediately; a receipt image is optional.
-- 4. One-time: freeze the balance at Nov 1, 2026, 1:55 PM PHT (P5,140.00).
--    The migration aborts and saves nothing if that total does not match.
-- ============================================================

begin;

-- --------------------------------------------------------------------------
-- 1. Direct payments: optional proof, recorded flag, actual payment date
-- --------------------------------------------------------------------------

alter table public.booking_fee_remittance_payments
  alter column proof_path drop not null;
alter table public.booking_fee_remittance_payments
  add column if not exists recorded_directly boolean not null default false,
  add column if not exists paid_at timestamptz;

alter table public.booking_fee_remittance_payments
  drop constraint if exists booking_fee_remittance_payments_direct_proof_check;
alter table public.booking_fee_remittance_payments
  add constraint booking_fee_remittance_payments_direct_proof_check
  check (recorded_directly or proof_path is not null);

create or replace function public.guard_booking_fee_remittance_payment_update()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if new.remittance_id is distinct from old.remittance_id
     or new.amount_submitted is distinct from old.amount_submitted
     or new.payment_method is distinct from old.payment_method
     or new.payment_reference is distinct from old.payment_reference
     or new.normalized_reference is distinct from old.normalized_reference
     or new.proof_path is distinct from old.proof_path
     or new.note is distinct from old.note
     or new.submitted_at is distinct from old.submitted_at
     or new.submitted_by_user_id is distinct from old.submitted_by_user_id
     or new.submitted_by_email is distinct from old.submitted_by_email
     or new.submission_idempotency_key is distinct from old.submission_idempotency_key
     or new.recorded_directly is distinct from old.recorded_directly
     or new.paid_at is distinct from old.paid_at
     or new.created_at is distinct from old.created_at then
    raise exception 'Submitted remittance payment evidence is immutable.'
      using errcode = '22000';
  end if;

  if old.status <> 'pending' and row(new.status, new.amount_accepted, new.reviewed_at,
      new.reviewed_by_user_id, new.review_note, new.review_idempotency_key)
     is distinct from
     row(old.status, old.amount_accepted, old.reviewed_at,
      old.reviewed_by_user_id, old.review_note, old.review_idempotency_key) then
    raise exception 'A reviewed remittance payment cannot be changed.'
      using errcode = '22000';
  end if;
  return new;
end;
$$;

-- --------------------------------------------------------------------------
-- 2. Month-end schedule
-- --------------------------------------------------------------------------

-- The dashboard's "next" date is now the next automatic cutoff: the last day
-- of the current Asia/Manila month.
create or replace function public.booking_fee_next_due_on(p_at timestamptz default now())
returns date
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select (
    date_trunc('month', timezone('Asia/Manila', p_at))
    + interval '1 month'
    - interval '1 day'
  )::date
$$;

comment on function public.booking_fee_next_due_on(timestamptz) is
  'Returns the next automatic remittance cutoff date: the last day of the current Asia/Manila month.';

-- Freezes every unclaimed fee earned at or before p_cutoff_at into one new
-- remittance. The caller must already hold the exclusive remittance lock, so
-- every fee earned at or before a past cutoff has committed.
create or replace function public.booking_fee_freeze_remittance(
  p_cutoff_at timestamptz,
  p_due_on date,
  p_actor_user_id uuid,
  p_actor_role text,
  p_idempotency_key text,
  p_owner_override boolean,
  p_override_reason text
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  new_id uuid := gen_random_uuid();
  existing_id uuid;
  latest_cutoff timestamptz;
  prepared_time timestamptz := clock_timestamp();
  actor_email text;
  item_count integer := 0;
  total_due numeric := 0;
  coverage_start timestamptz;
  generated_ref text;
begin
  if p_cutoff_at is null or p_cutoff_at > prepared_time then
    raise exception 'A remittance cutoff cannot be in the future.' using errcode = '22023';
  end if;

  select max(r.cutoff_at) into latest_cutoff
    from public.booking_fee_remittances r
   where r.scope_key = 'venue'
     and r.status <> 'cancelled';
  if latest_cutoff is not null and p_cutoff_at <= latest_cutoff then
    raise exception 'The cutoff must be later than the previous cutoff (% PHT).',
      to_char(timezone('Asia/Manila', latest_cutoff), 'Mon FMDD, YYYY FMHH12:MI AM')
      using errcode = '22023';
  end if;

  select r.id into existing_id
    from public.booking_fee_remittances r
   where r.scope_key = 'venue'
     and r.cycle_due_on = p_due_on
     and r.status <> 'cancelled'
   limit 1;
  if existing_id is not null then
    raise exception 'Another remittance is already due on %. Choose a different due date.',
      to_char(p_due_on, 'Mon FMDD, YYYY')
      using errcode = '22023';
  end if;

  if not exists (
    select 1
      from public.booking_fee_unclaimed_rows() u
     where u.fee_earned_at <= p_cutoff_at
       and u.fee_amount > 0
  ) then
    raise exception 'There are no accumulated booking fees earned on or before that cutoff.'
      using errcode = '22023';
  end if;

  if p_actor_user_id is not null then
    select a.email into actor_email
      from public.accounts a
     where a.id = p_actor_user_id
     limit 1;
  end if;

  generated_ref := 'REM-' || to_char(p_due_on, 'YYYYMMDD') || '-' ||
    upper(substr(replace(new_id::text, '-', ''), 1, 8));

  insert into public.booking_fee_remittances (
    id,
    remittance_ref,
    cycle_due_on,
    cutoff_at,
    status,
    prepared_at,
    prepared_by_user_id,
    prepared_by_email,
    prepared_by_role,
    prepare_idempotency_key,
    owner_override,
    owner_override_reason
  ) values (
    new_id,
    generated_ref,
    p_due_on,
    p_cutoff_at,
    'prepared',
    prepared_time,
    p_actor_user_id,
    actor_email,
    p_actor_role,
    trim(p_idempotency_key),
    coalesce(p_owner_override, false),
    case when coalesce(p_owner_override, false) then trim(p_override_reason) end
  );

  insert into public.booking_fee_remittance_items (
    remittance_id,
    booking_ref,
    booking_group_ref,
    booking_created_at,
    fee_earned_at,
    court_id,
    court_name,
    booking_date,
    host_booking,
    created_via,
    fee_amount,
    fee_rate,
    fee_type,
    fee_units,
    fee_snapshot_source
  )
  select
    new_id,
    u.booking_ref,
    u.booking_group_ref,
    u.booking_created_at,
    u.fee_earned_at,
    u.court_id,
    u.court_name,
    u.booking_date,
    u.host_booking,
    u.created_via,
    round(u.fee_amount, 2),
    round(u.fee_rate, 2),
    u.fee_type,
    u.fee_units,
    u.fee_snapshot_source
  from public.booking_fee_unclaimed_rows() u
  where u.fee_earned_at <= p_cutoff_at
  order by u.fee_earned_at, u.booking_created_at, u.booking_ref
  on conflict (booking_ref) where released_at is null do nothing;

  select count(*)::integer,
         coalesce(round(sum(i.fee_amount), 2), 0),
         min(i.fee_earned_at)
    into item_count, total_due, coverage_start
    from public.booking_fee_remittance_items i
   where i.remittance_id = new_id
     and i.released_at is null;

  update public.booking_fee_remittances r
     set bookings_count = item_count,
         amount_due = total_due,
         coverage_start_at = coverage_start,
         status = case when total_due = 0 then 'settled' else 'prepared' end,
         settled_at = case when total_due = 0 then prepared_time else null end
   where r.id = new_id;

  insert into public.booking_fee_remittance_events (
    remittance_id, event_type, actor_user_id, actor_role, event_at, metadata
  ) values (
    new_id,
    'prepared',
    p_actor_user_id,
    p_actor_role,
    prepared_time,
    jsonb_build_object(
      'cycle_due_on', p_due_on,
      'cutoff_at', p_cutoff_at,
      'backdated_cutoff', p_cutoff_at < prepared_time - interval '1 minute',
      'bookings_count', item_count,
      'amount_due', total_due,
      'owner_override', coalesce(p_owner_override, false),
      'automatic', p_actor_role = 'system'
    )
  );

  if total_due = 0 then
    insert into public.booking_fee_remittance_events (
      remittance_id, event_type, actor_user_id, actor_role, event_at, metadata
    ) values (
      new_id, 'zero_balance_settled', p_actor_user_id, p_actor_role, prepared_time,
      jsonb_build_object('amount_due', 0)
    );
  end if;

  return new_id;
end;
$$;

revoke all on function public.booking_fee_freeze_remittance(timestamptz, date, uuid, text, text, boolean, text)
  from public, anon, authenticated;

-- Closes the previous Asia/Manila month at 11:59:59.999999 PM on its last day.
-- Runs daily so a missed run catches up; does nothing when that month is
-- already covered or has no fees.
create or replace function public.run_booking_fee_month_end_cutoff(p_at timestamptz default now())
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  local_today date := timezone('Asia/Manila', p_at)::date;
  month_end date;
  cutoff_time timestamptz;
  due_on date;
begin
  month_end := (date_trunc('month', local_today::timestamp) - interval '1 day')::date;
  -- November 2026 is the first month closed automatically.
  if month_end < date '2026-11-30' then
    return null;
  end if;
  cutoff_time := ((month_end + 1)::timestamp at time zone 'Asia/Manila') - interval '1 microsecond';

  perform pg_advisory_xact_lock(
    hashtextextended('korte-dos-booking-fee-remittance', 0)
  );

  if exists (
    select 1
      from public.booking_fee_remittances r
     where r.scope_key = 'venue'
       and r.status <> 'cancelled'
       and r.cutoff_at >= cutoff_time
  ) or not exists (
    select 1
      from public.booking_fee_unclaimed_rows() u
     where u.fee_earned_at <= cutoff_time
       and u.fee_amount > 0
  ) then
    return null;
  end if;

  -- A manual cutoff late in the month may already own the usual due date.
  due_on := month_end + 7;
  while exists (
    select 1
      from public.booking_fee_remittances r
     where r.scope_key = 'venue'
       and r.cycle_due_on = due_on
       and r.status <> 'cancelled'
  ) loop
    due_on := due_on + 1;
  end loop;

  return public.booking_fee_freeze_remittance(
    cutoff_time,
    due_on,
    null,
    'system',
    'auto-month-end-' || to_char(month_end, 'YYYY-MM'),
    false,
    null
  );
end;
$$;

revoke all on function public.run_booking_fee_month_end_cutoff(timestamptz)
  from public, anon, authenticated;

comment on function public.run_booking_fee_month_end_cutoff(timestamptz) is
  'Automatic month-end cutoff (11:59:59 PM PHT on the last day). Payment is due 7 days later. Idempotent; scheduled daily by pg_cron.';

-- --------------------------------------------------------------------------
-- 3. Manual prepare: owner override may set an exact past cutoff time
-- --------------------------------------------------------------------------

drop function if exists public.prepare_booking_fee_remittance(text, boolean, date, text);

create or replace function public.prepare_booking_fee_remittance(
  p_idempotency_key text,
  p_owner_override boolean default false,
  p_override_due_on date default null,
  p_override_reason text default null,
  p_cutoff_at timestamptz default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  account_role text;
  existing_id uuid;
  cutoff_time timestamptz;
  local_today date;
  month_end date;
  due_on date;
  new_id uuid;
begin
  account_role := public.current_account_role();
  if account_role is null or account_role not in ('owner', 'court_owner') then
    raise exception 'Only active system owners and court owners can prepare a remittance.'
      using errcode = '42501';
  end if;
  if length(trim(coalesce(p_idempotency_key, ''))) not between 8 and 128 then
    raise exception 'A valid idempotency key is required.' using errcode = '22023';
  end if;
  if coalesce(p_owner_override, false) and account_role <> 'owner' then
    raise exception 'Only the system owner may set a manual cutoff.'
      using errcode = '42501';
  end if;
  if coalesce(p_owner_override, false)
     and length(trim(coalesce(p_override_reason, ''))) < 3 then
    raise exception 'A reason for the manual cutoff is required.' using errcode = '22023';
  end if;
  if p_cutoff_at is not null and not coalesce(p_owner_override, false) then
    raise exception 'A custom cutoff time requires a system-owner override.'
      using errcode = '22023';
  end if;

  select r.id into existing_id
    from public.booking_fee_remittances r
   where r.prepared_by_user_id = auth.uid()
     and r.prepare_idempotency_key = trim(p_idempotency_key)
   limit 1;
  if existing_id is not null then
    return public.get_booking_fee_remittance_detail(existing_id);
  end if;

  perform pg_advisory_xact_lock(
    hashtextextended('korte-dos-booking-fee-remittance', 0)
  );

  select r.id into existing_id
    from public.booking_fee_remittances r
   where r.prepared_by_user_id = auth.uid()
     and r.prepare_idempotency_key = trim(p_idempotency_key)
   limit 1;
  if existing_id is not null then
    return public.get_booking_fee_remittance_detail(existing_id);
  end if;

  if coalesce(p_owner_override, false) then
    cutoff_time := coalesce(p_cutoff_at, clock_timestamp());
    due_on := coalesce(
      p_override_due_on,
      timezone('Asia/Manila', cutoff_time)::date + 7
    );
  else
    -- Without an override, only catch up a past month the automatic job has
    -- not closed yet.
    local_today := timezone('Asia/Manila', clock_timestamp())::date;
    month_end := (date_trunc('month', local_today::timestamp) - interval '1 day')::date;
    cutoff_time := ((month_end + 1)::timestamp at time zone 'Asia/Manila') - interval '1 microsecond';
    due_on := month_end + 7;
    if exists (
      select 1
        from public.booking_fee_remittances r
       where r.scope_key = 'venue'
         and r.status <> 'cancelled'
         and r.cutoff_at >= cutoff_time
    ) or not exists (
      select 1
        from public.booking_fee_unclaimed_rows() u
       where u.fee_earned_at <= cutoff_time
         and u.fee_amount > 0
    ) then
      raise exception 'The cutoff runs automatically at 11:59 PM on % (Asia/Manila).',
        to_char(public.booking_fee_next_due_on(clock_timestamp()), 'Mon FMDD, YYYY')
        using errcode = '22023';
    end if;
  end if;

  new_id := public.booking_fee_freeze_remittance(
    cutoff_time,
    due_on,
    auth.uid(),
    account_role,
    p_idempotency_key,
    coalesce(p_owner_override, false),
    p_override_reason
  );

  return public.get_booking_fee_remittance_detail(new_id);
end;
$$;

revoke all on function public.prepare_booking_fee_remittance(text, boolean, date, text, timestamptz)
  from public, anon, authenticated;
grant execute on function public.prepare_booking_fee_remittance(text, boolean, date, text, timestamptz)
  to authenticated;

comment on function public.prepare_booking_fee_remittance(text, boolean, date, text, timestamptz) is
  'Freezes unclaimed fees through an exact cutoff. The system owner may set a past cutoff time with a reason; otherwise it only catches up a past month the automatic month-end job has not closed.';

-- --------------------------------------------------------------------------
-- 4. System owner records a payment received directly
-- --------------------------------------------------------------------------

create or replace function public.record_booking_fee_remittance_direct_payment(
  p_remittance_id uuid,
  p_amount numeric,
  p_payment_method text,
  p_payment_reference text default null,
  p_paid_at timestamptz default null,
  p_proof_path text default null,
  p_note text default null,
  p_idempotency_key text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, storage, pg_temp
as $$
declare
  account_role text;
  account_email text;
  existing_payment public.booking_fee_remittance_payments%rowtype;
  remittance public.booking_fee_remittances%rowtype;
  payment_id uuid := gen_random_uuid();
  record_time timestamptz := clock_timestamp();
  paid_time timestamptz;
  amount_value numeric;
  remaining_amount numeric;
  new_settled numeric;
  remittance_status text;
  method_value text;
  reference_value text;
  normalized_value text;
  proof_value text;
begin
  account_role := public.current_account_role();
  if account_role is null or account_role <> 'owner' then
    raise exception 'Only the active system owner may record a direct payment.'
      using errcode = '42501';
  end if;
  if length(trim(coalesce(p_idempotency_key, ''))) not between 8 and 128 then
    raise exception 'A valid idempotency key is required.' using errcode = '22023';
  end if;

  select p.* into existing_payment
    from public.booking_fee_remittance_payments p
   where p.submitted_by_user_id = auth.uid()
     and p.submission_idempotency_key = trim(p_idempotency_key)
   limit 1;
  if found then
    return public.get_booking_fee_remittance_detail(existing_payment.remittance_id);
  end if;

  select r.* into remittance
    from public.booking_fee_remittances r
   where r.id = p_remittance_id
   for update;
  if not found then
    raise exception 'Remittance not found.' using errcode = 'P0002';
  end if;

  select p.* into existing_payment
    from public.booking_fee_remittance_payments p
   where p.submitted_by_user_id = auth.uid()
     and p.submission_idempotency_key = trim(p_idempotency_key)
   limit 1;
  if found then
    return public.get_booking_fee_remittance_detail(existing_payment.remittance_id);
  end if;

  if remittance.status in ('settled', 'cancelled') then
    raise exception 'This remittance is already closed.' using errcode = '22023';
  end if;
  if exists (
    select 1
      from public.booking_fee_remittance_payments p
     where p.remittance_id = remittance.id
       and p.status = 'pending'
  ) then
    raise exception 'A court-owner payment proof is waiting for review. Review it first.'
      using errcode = '22023';
  end if;

  remaining_amount := round(remittance.amount_due - remittance.amount_settled, 2);
  amount_value := round(coalesce(p_amount, remaining_amount), 2);
  if amount_value <= 0 or amount_value > remaining_amount then
    raise exception 'Amount must be greater than zero and no more than the remaining balance of %.', remaining_amount
      using errcode = '22023';
  end if;

  method_value := lower(trim(coalesce(p_payment_method, '')));
  if method_value not in ('gcash', 'maya', 'bank_transfer', 'cash', 'other') then
    raise exception 'Unsupported payment method.' using errcode = '22023';
  end if;

  paid_time := coalesce(p_paid_at, record_time);
  if paid_time > record_time + interval '5 minutes' then
    raise exception 'The payment date cannot be in the future.' using errcode = '22023';
  end if;

  reference_value := nullif(trim(coalesce(p_payment_reference, '')), '');
  if reference_value is null then
    reference_value := 'DIRECT-' || remittance.remittance_ref || '-' ||
      upper(substr(replace(payment_id::text, '-', ''), 1, 6));
  end if;
  normalized_value := upper(regexp_replace(reference_value, '[^A-Za-z0-9]', '', 'g'));
  if length(normalized_value) < 4 then
    raise exception 'The payment reference must have at least 4 letters or digits.'
      using errcode = '22023';
  end if;

  proof_value := nullif(trim(coalesce(p_proof_path, '')), '');
  if proof_value is not null then
    if proof_value !~ ('^' || remittance.id::text || '/' || auth.uid()::text || '/[^/]+$') then
      raise exception 'Proof path must belong to this remittance and your account.'
        using errcode = '22023';
    end if;
    if not exists (
      select 1 from storage.objects o
       where o.bucket_id = 'remittance-proofs'
         and o.name = proof_value
    ) then
      raise exception 'Uploaded receipt was not found.' using errcode = 'P0002';
    end if;
  end if;

  select a.email into account_email
    from public.accounts a
   where a.id = auth.uid()
   limit 1;

  new_settled := round(remittance.amount_settled + amount_value, 2);
  remittance_status := case when new_settled = remittance.amount_due then 'settled' else 'partially_settled' end;

  insert into public.booking_fee_remittance_payments (
    id,
    remittance_id,
    amount_submitted,
    amount_accepted,
    payment_method,
    payment_reference,
    normalized_reference,
    proof_path,
    note,
    status,
    submitted_at,
    submitted_by_user_id,
    submitted_by_email,
    submission_idempotency_key,
    reviewed_at,
    reviewed_by_user_id,
    review_note,
    review_idempotency_key,
    recorded_directly,
    paid_at
  ) values (
    payment_id,
    remittance.id,
    amount_value,
    amount_value,
    method_value,
    reference_value,
    normalized_value,
    proof_value,
    nullif(trim(coalesce(p_note, '')), ''),
    'accepted',
    record_time,
    auth.uid(),
    account_email,
    trim(p_idempotency_key),
    record_time,
    auth.uid(),
    'Recorded by the system owner: paid directly.',
    trim(p_idempotency_key),
    true,
    paid_time
  );

  update public.booking_fee_remittances r
     set amount_settled = new_settled,
         status = remittance_status,
         last_submitted_at = record_time,
         settled_at = case when remittance_status = 'settled' then record_time else null end
   where r.id = remittance.id;

  insert into public.booking_fee_remittance_events (
    remittance_id, payment_id, event_type, actor_user_id, actor_role, event_at, metadata
  ) values (
    remittance.id,
    payment_id,
    'payment_accepted',
    auth.uid(),
    account_role,
    record_time,
    jsonb_build_object(
      'recorded_directly', true,
      'paid_at', paid_time,
      'amount_accepted', amount_value,
      'payment_method', method_value,
      'payment_reference', reference_value,
      'amount_settled_total', new_settled,
      'remaining_balance', greatest(remittance.amount_due - new_settled, 0)
    )
  );

  if remittance_status = 'settled' then
    insert into public.booking_fee_remittance_events (
      remittance_id, payment_id, event_type, actor_user_id, actor_role, event_at, metadata
    ) values (
      remittance.id, payment_id, 'settled', auth.uid(), account_role, record_time,
      jsonb_build_object('amount_due', remittance.amount_due, 'amount_settled', new_settled)
    );
  end if;

  return public.get_booking_fee_remittance_detail(remittance.id);
exception
  when unique_violation then
    raise exception 'This payment reference or receipt was already used.'
      using errcode = '23505';
end;
$$;

revoke all on function public.record_booking_fee_remittance_direct_payment(uuid, numeric, text, text, timestamptz, text, text, text)
  from public, anon, authenticated;
grant execute on function public.record_booking_fee_remittance_direct_payment(uuid, numeric, text, text, timestamptz, text, text, text)
  to authenticated;

comment on function public.record_booking_fee_remittance_direct_payment(uuid, numeric, text, text, timestamptz, text, text, text) is
  'System-owner-only. Records a payment the court owner made directly to the system owner; accepted immediately, receipt optional.';

-- Detail view: expose the direct-payment fields.
create or replace function public.get_booking_fee_remittance_detail(
  p_remittance_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  account_role text;
  header jsonb;
  items jsonb;
  payments jsonb;
  events jsonb;
begin
  account_role := public.current_account_role();
  if account_role is null or account_role not in ('owner', 'court_owner') then
    raise exception 'Only active system owners and court owners can view remittances.'
      using errcode = '42501';
  end if;

  header := public.booking_fee_remittance_summary_json(p_remittance_id);
  if header is null then
    raise exception 'Remittance not found.' using errcode = 'P0002';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', i.id,
    'booking_ref', i.booking_ref,
    'booking_group_ref', i.booking_group_ref,
    'booking_created_at', i.booking_created_at,
    'fee_earned_at', i.fee_earned_at,
    'court_id', i.court_id,
    'court_name', i.court_name,
    'booking_date', i.booking_date,
    'host_booking', i.host_booking,
    'created_via', i.created_via,
    'fee_amount', i.fee_amount,
    'fee_rate', i.fee_rate,
    'fee_type', i.fee_type,
    'fee_units', i.fee_units,
    'fee_snapshot_source', i.fee_snapshot_source,
    'released_at', i.released_at,
    'release_reason', i.release_reason
  ) order by i.fee_earned_at, i.booking_ref), '[]'::jsonb)
  into items
  from public.booking_fee_remittance_items i
  where i.remittance_id = $1;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', p.id,
    'amount_submitted', p.amount_submitted,
    'amount_accepted', p.amount_accepted,
    'payment_method', p.payment_method,
    'payment_reference', p.payment_reference,
    'proof_path', p.proof_path,
    'note', p.note,
    'status', p.status,
    'submitted_at', p.submitted_at,
    'submitted_by_user_id', p.submitted_by_user_id,
    'submitted_by_email', p.submitted_by_email,
    'reviewed_at', p.reviewed_at,
    'reviewed_by_user_id', p.reviewed_by_user_id,
    'review_note', p.review_note,
    'recorded_directly', p.recorded_directly,
    'paid_at', p.paid_at
  ) order by p.submitted_at, p.id), '[]'::jsonb)
  into payments
  from public.booking_fee_remittance_payments p
  where p.remittance_id = $1;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', e.id,
    'payment_id', e.payment_id,
    'event_type', e.event_type,
    'actor_user_id', e.actor_user_id,
    'actor_role', e.actor_role,
    'event_at', e.event_at,
    'metadata', e.metadata
  ) order by e.event_at, e.id), '[]'::jsonb)
  into events
  from public.booking_fee_remittance_events e
  where e.remittance_id = $1;

  return jsonb_build_object(
    'remittance', header,
    'items', items,
    'payments', payments,
    'events', events
  );
end;
$$;

revoke all on function public.get_booking_fee_remittance_detail(uuid)
  from public, anon, authenticated;
grant execute on function public.get_booking_fee_remittance_detail(uuid)
  to authenticated;

-- --------------------------------------------------------------------------
-- 5. One-time cutoff: Nov 1, 2026, 1:55 PM PHT
-- --------------------------------------------------------------------------

do $$
declare
  cutoff_time constant timestamptz := '2026-11-01 13:55:59.999999+08';
  owner_ids uuid[];
  new_id uuid;
  frozen_amount numeric;
  frozen_hours numeric;
begin
  if exists (
    select 1
      from public.booking_fee_remittances r
     where r.scope_key = 'venue'
       and r.status <> 'cancelled'
       and r.cutoff_at >= cutoff_time
  ) then
    return;
  end if;

  select array_agg(a.id) into owner_ids
    from public.accounts a
   where a.role = 'owner'
     and a.status = 'active';
  if coalesce(array_length(owner_ids, 1), 0) <> 1 then
    raise exception 'Expected exactly one active system owner account for the Nov 1 cutoff, found %.',
      coalesce(array_length(owner_ids, 1), 0);
  end if;

  perform pg_advisory_xact_lock(
    hashtextextended('korte-dos-booking-fee-remittance', 0)
  );

  new_id := public.booking_fee_freeze_remittance(
    cutoff_time,
    date '2026-11-08',
    owner_ids[1],
    'owner',
    'oneoff-cutoff-2026-11-01-1355',
    true,
    'Cutoff at the Nov 1, 2026, 1:55 PM PHT dashboard balance (P5,140.00, 514 court-hours). Automatic month-end cutoffs start Nov 30, 2026.'
  );

  select r.amount_due into frozen_amount
    from public.booking_fee_remittances r
   where r.id = new_id;
  select coalesce(sum(i.fee_units) filter (where i.fee_type = 'per_hour'), 0) into frozen_hours
    from public.booking_fee_remittance_items i
   where i.remittance_id = new_id;
  if frozen_amount <> 5140.00 then
    raise exception 'Expected P5,140.00 at the Nov 1, 1:55 PM cutoff but found P% (% court-hours). Nothing was saved.',
      frozen_amount, frozen_hours;
  end if;
end;
$$;

-- --------------------------------------------------------------------------
-- 6. Daily schedule (00:05 PHT = 16:05 UTC)
-- --------------------------------------------------------------------------

create extension if not exists pg_cron;

do $$
declare
  existing_job bigint;
begin
  for existing_job in
    select jobid from cron.job where jobname = 'booking-fee-month-end-cutoff'
  loop
    perform cron.unschedule(existing_job);
  end loop;
  perform cron.schedule(
    'booking-fee-month-end-cutoff',
    '5 16 * * *',
    $job$select public.run_booking_fee_month_end_cutoff();$job$
  );
end;
$$;

insert into supabase_migrations.schema_migrations(version, name, statements)
values ('20261102120000', 'month_end_remittance_cutoff', array['month-end remittance cutoff, backdated owner cutoff, direct owner payments, Nov 1 2026 cutoff'])
on conflict (version) do nothing;

notify pgrst, 'reload schema';

commit;
