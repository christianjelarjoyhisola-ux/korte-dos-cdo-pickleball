-- ============================================================================
-- Owner-confirmed receipts
--
-- When a system owner or court owner approves a court-booking receipt, they
-- have checked it themselves. A payment reference that another booking already
-- claimed, or a receipt whose reference could not be read, no longer blocks
-- their approval. Staff approvals keep the duplicate-reference guard. The
-- override is written into the payment_review_decisions reason for audit.
-- ============================================================================

begin;

create or replace function public.apply_payment_review_decision(
  p_booking_ref text,
  p_decision text,
  p_actor_user_id uuid,
  p_actor_role text,
  p_reason text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  requested_ref text := nullif(btrim(coalesce(p_booking_ref, '')), '');
  requested_decision text := lower(btrim(coalesce(p_decision, '')));
  requested_role text := lower(btrim(coalesce(p_actor_role, '')));
  clean_reason text := nullif(left(btrim(coalesce(p_reason, '')), 1000), '');
  authoritative_role text;
  primary_ref text;
  group_ref text;
  primary_payment_ref text;
  primary_provider text;
  primary_receipt_hash text;
  claimed_by_ref text;
  ledger_item record;
  ledger_count integer := 0;
  booking_refs text[];
  booking_count integer := 0;
  pending_count integer := 0;
  evidence_count integer := 0;
  approved_count integer := 0;
  rejected_count integer := 0;
  paid_count integer := 0;
  total_amount numeric := 0;
  paid_amount numeric := 0;
  final_payment_status text;
  prior_statuses text;
  prior_flags text[] := '{}';
  latest_receipt_verification_id bigint;
  latest_receipt_extracted jsonb;
  -- A system owner or court owner who confirms a receipt has checked it
  -- themselves, so a payment reference already claimed elsewhere (or one the
  -- receipt reader could not extract) does not block their approval.
  owner_confirmed boolean := false;
  overridden_refs text[] := '{}';
begin
  if requested_ref is null then
    raise exception using
      errcode = '22023',
      message = 'A booking reference is required.';
  end if;

  if requested_decision not in ('approve', 'reject') then
    raise exception using
      errcode = '22023',
      message = 'Payment review decision must be approve or reject.';
  end if;

  if p_actor_user_id is null
     or requested_role not in ('owner', 'court_owner', 'staff') then
    raise exception using
      errcode = '22023',
      message = 'A valid payment-review actor is required.';
  end if;

  select account.role
    into authoritative_role
    from public.accounts account
   where account.id = p_actor_user_id
     and account.status = 'active'
   limit 1;

  if authoritative_role is null
     or authoritative_role <> requested_role
     or authoritative_role not in ('owner', 'court_owner', 'staff') then
    raise exception using
      errcode = '42501',
      message = 'The payment-review actor is not an active authorized account.';
  end if;

  owner_confirmed := authoritative_role in ('owner', 'court_owner');

  select booking.ref, booking.booking_group_ref
    into primary_ref, group_ref
    from public.bookings booking
   where booking.ref = requested_ref
      or booking.booking_group_ref = requested_ref
   order by
     case when booking.ref = requested_ref then 0 else 1 end,
     booking.created_at,
     booking.ref
   limit 1;

  if primary_ref is null then
    raise exception using
      errcode = 'P0002',
      message = format('Booking or booking group %s was not found.', requested_ref);
  end if;

  -- Every reviewer locks a group in the same stable order. This serializes
  -- concurrent approve/reject requests and prevents partial group decisions.
  perform booking.ref
    from public.bookings booking
   where (
     group_ref is not null
     and booking.booking_group_ref = group_ref
   ) or (
     group_ref is null
     and booking.ref = primary_ref
   )
   order by booking.ref
   for update;

  select
    array_agg(booking.ref order by booking.ref),
    count(*)::integer,
    count(*) filter (
      where booking.status = 'pending'
        and booking.payment_status = 'for_verification'
    )::integer,
    count(*) filter (
      where nullif(btrim(coalesce(booking.receipt_image_url, '')), '') is not null
        and lower(coalesce(booking.receipt_image_hash, ''))
          ~ '^[a-f0-9]{64}$'
    )::integer,
    count(*) filter (
      where booking.status = 'confirmed'
        and booking.payment_status in ('paid', 'downpayment_paid')
    )::integer,
    count(*) filter (
      where booking.status = 'cancelled'
        and booking.payment_status = 'rejected'
    )::integer,
    count(*) filter (where booking.payment_status = 'paid')::integer,
    coalesce(sum(booking.total), 0),
    coalesce(sum(booking.downpayment), 0),
    string_agg(
      distinct coalesce(nullif(btrim(booking.receipt_status), ''), 'none'),
      ',' order by coalesce(nullif(btrim(booking.receipt_status), ''), 'none')
    )
    into
      booking_refs,
      booking_count,
      pending_count,
      evidence_count,
      approved_count,
      rejected_count,
      paid_count,
      total_amount,
      paid_amount,
      prior_statuses
    from public.bookings booking
   where (
     group_ref is not null
     and booking.booking_group_ref = group_ref
   ) or (
     group_ref is null
     and booking.ref = primary_ref
   );

  if booking_count = 0 then
    raise exception using
      errcode = 'P0002',
      message = 'The payment-review booking group no longer exists.';
  end if;

  final_payment_status := case
    when paid_amount >= total_amount - 0.01 then 'paid'
    else 'downpayment_paid'
  end;

  select
    booking.gcash_ref,
    lower(nullif(btrim(booking.payment_method), '')),
    lower(nullif(btrim(booking.receipt_image_hash), ''))
    into primary_payment_ref, primary_provider, primary_receipt_hash
    from public.bookings booking
   where booking.ref = primary_ref;

  if requested_decision = 'approve' and approved_count = booking_count then
    return jsonb_build_object(
      'alreadyApplied', true,
      'status', 'confirmed',
      'paymentStatus', case
        when paid_count = booking_count then 'paid'
        else 'downpayment_paid'
      end,
      'refs', to_jsonb(booking_refs)
    );
  end if;

  if requested_decision = 'reject' and rejected_count = booking_count then
    return jsonb_build_object(
      'alreadyApplied', true,
      'status', 'cancelled',
      'paymentStatus', 'rejected',
      'refs', to_jsonb(booking_refs)
    );
  end if;

  if pending_count <> booking_count then
    raise exception using
      errcode = 'P0001',
      message = 'Every booking in this payment review must still be pending and for verification.';
  end if;

  if evidence_count <> booking_count then
    raise exception using
      errcode = 'P0001',
      message = 'Every booking in this payment review must have stored receipt evidence.';
  end if;

  select coalesce(
    array_agg(distinct flag_value order by flag_value)
      filter (where flag_value is not null and btrim(flag_value) <> ''),
    '{}'::text[]
  )
    into prior_flags
    from public.bookings booking
    left join lateral unnest(coalesce(booking.receipt_flags, '{}'::text[]))
      as flag_value on true
   where (
     group_ref is not null
     and booking.booking_group_ref = group_ref
   ) or (
     group_ref is null
     and booking.ref = primary_ref
   );

  select verification.id, verification.extracted
    into latest_receipt_verification_id, latest_receipt_extracted
    from public.receipt_verifications verification
   where verification.booking_ref = any(booking_refs)
     and lower(coalesce(verification.image_hash, '')) = primary_receipt_hash
   order by verification.created_at desc, verification.id desc
   limit 1;

  if requested_decision = 'approve' then
    if latest_receipt_verification_id is null then
      raise exception using
        errcode = 'P0001',
        message = 'The stored receipt has no matching server verification audit.';
    end if;

    for ledger_item in
      select distinct keys.ledger_key, keys.provider_key
      from public.payment_review_ledger_keys(
        latest_receipt_extracted,
        primary_provider,
        primary_payment_ref
      ) keys
    loop
      ledger_count := ledger_count + 1;

      insert into public.used_gcash_refs (
        gcash_ref,
        booking_ref,
        provider
      )
      values (
        ledger_item.ledger_key,
        primary_ref,
        ledger_item.provider_key
      )
      on conflict (gcash_ref) do nothing;

      select used_ref.booking_ref
        into claimed_by_ref
        from public.used_gcash_refs used_ref
       where used_ref.gcash_ref = ledger_item.ledger_key
       for update;

      if claimed_by_ref is null then
        raise exception using
          errcode = 'P0001',
          message = 'The payment reference could not be claimed.';
      end if;

      if not (claimed_by_ref = any(booking_refs)) and owner_confirmed then
        overridden_refs := array_append(overridden_refs, claimed_by_ref);
      elsif not (claimed_by_ref = any(booking_refs)) then
        raise exception using
          errcode = '23505',
          message = 'Duplicate payment reference: this reference belongs to another payment.';
      end if;
    end loop;

    if ledger_count = 0 and not owner_confirmed then
      raise exception using
        errcode = 'P0001',
        message = 'The receipt has no authoritative payment replay key.';
    end if;

    if cardinality(overridden_refs) > 0 or ledger_count = 0 then
      clean_reason := left(concat_ws(' ',
        clean_reason,
        format(
          'Confirmed by %s despite %s.',
          replace(authoritative_role, '_', ' '),
          case
            when ledger_count = 0 then 'no readable payment reference'
            else 'a payment reference already used by ' || array_to_string(overridden_refs, ', ')
          end
        )
      ), 1000);
    end if;

    update public.bookings booking
       set status = 'confirmed',
           payment_status = final_payment_status,
           receipt_verified_at = coalesce(booking.receipt_verified_at, now())
     where (
       group_ref is not null
       and booking.booking_group_ref = group_ref
     ) or (
       group_ref is null
       and booking.ref = primary_ref
     );
  else
    update public.bookings booking
       set status = 'cancelled',
           payment_status = 'rejected',
           receipt_verified_at = coalesce(booking.receipt_verified_at, now())
     where (
       group_ref is not null
       and booking.booking_group_ref = group_ref
     ) or (
       group_ref is null
       and booking.ref = primary_ref
     );
  end if;

  insert into public.payment_review_decisions (
    receipt_verification_id,
    booking_ref,
    booking_group_ref,
    decision,
    actor_user_id,
    actor_role,
    reason,
    prior_receipt_status,
    prior_receipt_flags
  )
  values (
    latest_receipt_verification_id,
    primary_ref,
    group_ref,
    requested_decision,
    p_actor_user_id,
    authoritative_role,
    clean_reason,
    prior_statuses,
    prior_flags
  );

  return jsonb_build_object(
    'alreadyApplied', false,
    'status', case
      when requested_decision = 'approve' then 'confirmed'
      else 'cancelled'
    end,
    'paymentStatus', case
      when requested_decision = 'approve' then final_payment_status
      else 'rejected'
    end,
    'refs', to_jsonb(booking_refs),
    'ownerOverride', cardinality(overridden_refs) > 0 or (requested_decision = 'approve' and ledger_count = 0)
  );
end;
$$;

revoke all on function public.apply_payment_review_decision(
  text, text, uuid, text, text
) from public, anon, authenticated;
grant execute on function public.apply_payment_review_decision(
  text, text, uuid, text, text
) to service_role;

insert into supabase_migrations.schema_migrations(version, name, statements)
values ('20261205120000', 'owner_confirmed_receipts', array['owner and court owner approvals override duplicate payment references'])
on conflict (version) do nothing;

notify pgrst, 'reload schema';

commit;
