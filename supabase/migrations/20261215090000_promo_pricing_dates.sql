-- ============================================================================
-- Promo dates for pricing tiers
--
-- A pricing tier may carry optional "dateFrom" and "dateTo" play dates. Such a
-- tier applies only to bookings played inside that range and wins over the
-- everyday tiers. The price function gains a play-date version, and every
-- caller that prices a specific date is switched to it. The two-argument
-- version keeps returning the everyday price.
-- ============================================================================

begin;

create or replace function public.calculate_booking_court_total(
  booking_court_id text,
  booking_slots text[],
  booking_date date
)
returns numeric
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  base_rate numeric;
  court_tiers jsonb;
  global_tiers_text text;
  global_tiers jsonb := '[]'::jsonb;
  active_tiers jsonb := '[]'::jsonb;
  slot_text text;
  slot_hour numeric;
  tier jsonb;
  tier_from_text text;
  tier_to_text text;
  tier_rate_text text;
  tier_from numeric;
  tier_to numeric;
  tier_rate numeric;
  matched_rate numeric;
  minimum_rate numeric;
  court_total numeric := 0;
begin
  select c.rate, c.rate_schedule
    into base_rate, court_tiers
    from public.courts c
   where c.id = booking_court_id
   limit 1;

  if not found then
    raise exception 'Booking court was not found.';
  end if;
  if base_rate is null or base_rate < 0 then
    raise exception 'Booking court rate is invalid.';
  end if;
  if booking_slots is null or coalesce(cardinality(booking_slots), 0) = 0 then
    raise exception 'Booking must contain at least one time slot.';
  end if;

  if jsonb_typeof(court_tiers) = 'array' then
    active_tiers := court_tiers;
  end if;

  if jsonb_array_length(active_tiers) = 0 then
    select s.value
      into global_tiers_text
      from public.settings s
     where s.key = 'pricing_tiers'
     limit 1;

    if nullif(trim(coalesce(global_tiers_text, '')), '') is not null then
      begin
        global_tiers := global_tiers_text::jsonb;
      exception when others then
        global_tiers := '[]'::jsonb;
      end;
    end if;

    if jsonb_typeof(global_tiers) = 'array' then
      active_tiers := global_tiers;
    end if;
  end if;

  -- Promo tiers carry dateFrom/dateTo. They apply only to play dates inside
  -- that range and are matched before the everyday tiers.
  select coalesce(jsonb_agg(t.value order by t.is_promo desc, t.position), '[]'::jsonb)
    into active_tiers
    from (
      select
        e.value,
        e.position,
        coalesce(e.value->>'dateFrom', '') <> ''
          or coalesce(e.value->>'dateTo', '') <> '' as is_promo
      from jsonb_array_elements(active_tiers) with ordinality as e(value, position)
    ) t
   where not t.is_promo
      or (
        booking_date is not null
        and (coalesce(t.value->>'dateFrom', '') = '' or booking_date::text >= t.value->>'dateFrom')
        and (coalesce(t.value->>'dateTo', '') = '' or booking_date::text <= t.value->>'dateTo')
      );

  foreach slot_text in array booking_slots loop
    if trim(coalesce(slot_text, '')) !~ '^[0-9]+([.][0-9]+)?$' then
      raise exception 'Booking contains an invalid time slot.';
    end if;

    slot_hour := trim(slot_text)::numeric;
    if slot_hour <> trunc(slot_hour) or slot_hour < 0 or slot_hour >= 24 then
      raise exception 'Booking contains an invalid time slot.';
    end if;

    matched_rate := null;
    minimum_rate := null;

    for tier in
      select value
      from jsonb_array_elements(active_tiers)
    loop
      tier_from_text := tier->>'from';
      tier_to_text := tier->>'to';
      tier_rate_text := tier->>'rate';

      if trim(coalesce(tier_from_text, '')) ~ '^-?[0-9]+([.][0-9]+)?$'
         and trim(coalesce(tier_to_text, '')) ~ '^-?[0-9]+([.][0-9]+)?$'
         and trim(coalesce(tier_rate_text, '')) ~ '^[0-9]+([.][0-9]+)?$' then
        tier_from := trim(tier_from_text)::numeric;
        tier_to := trim(tier_to_text)::numeric;
        tier_rate := trim(tier_rate_text)::numeric;
        minimum_rate := case
          when minimum_rate is null then tier_rate
          else least(minimum_rate, tier_rate)
        end;

        if (tier_from < tier_to and slot_hour >= tier_from and slot_hour < tier_to)
           or (tier_from >= tier_to and (slot_hour >= tier_from or slot_hour < tier_to)) then
          matched_rate := tier_rate;
          exit;
        end if;
      end if;
    end loop;

    court_total := court_total + coalesce(matched_rate, minimum_rate, base_rate);
  end loop;

  return round(court_total, 2);
end;
$$;

create or replace function public.calculate_booking_court_total(
  booking_court_id text,
  booking_slots text[]
)
returns numeric
language sql
stable
security definer
set search_path = public
as $$
  select public.calculate_booking_court_total(booking_court_id, booking_slots, null::date)
$$;

revoke all on function public.calculate_booking_court_total(text, text[], date)
  from public, anon, authenticated;
grant execute on function public.calculate_booking_court_total(text, text[], date)
  to service_role;

-- Add the play date to each existing caller without restating its body. If a
-- live function does not look as expected, nothing in this migration is saved.
do $patch$
declare
  target record;
  found_function oid;
  found_count integer;
  original text;
  patched text;
  call_pattern text;
begin
  for target in
    select * from (values
      ('prepare_authenticated_host_booking_hold', 'new.slots', 'new.date', 1),
      ('get_public_demand_campaign_slot_offers', 'array[offered.slot_hour::text]', 'p_date', 1),
      ('apply_matching_demand_campaign', 'booking.eligible_slots', 'booking.date', 1),
      ('apply_matching_demand_campaign', 'slot_scope.eligible_slots', 'booking.date', 1),
      ('get_public_demand_campaign_featured_offers', 'array[offered.slot_hour::text]', 'offered.offer_date', 1),
      ('finalize_profit_learning_occurrence_outcomes', 'array[occurrence.slot_hour::text]', 'occurrence.play_date', 1),
      ('get_public_featured_court_hour', 'array[occurrence.slot_hour::text]', 'occurrence.play_date', 1),
      ('create_profit_learning_experiment_from_recommendation', 'array[(recommendation ->> ''start_hour'')::text]', 'generated.day_value::date', 1)
    ) as t(function_name, slots_argument, date_argument, expected_calls)
  loop
    select count(*), min(p.oid::bigint)::oid
      into found_count, found_function
      from pg_proc p
     where p.pronamespace = 'public'::regnamespace
       and p.proname = target.function_name;
    if found_count <> 1 then
      raise exception 'Expected one % function, found %. Nothing was changed.', target.function_name, found_count;
    end if;

    original := pg_get_functiondef(found_function);
    call_pattern := '(calculate_booking_court_total\([^;]*?'
      || regexp_replace(target.slots_argument, '([][().>*+?|^$])', '\\\1', 'g')
      || ')(\s*\))';
    if (select count(*) from regexp_matches(original, call_pattern, 'g')) <> target.expected_calls then
      raise exception 'The price call in % is not as expected. Nothing was changed.', target.function_name;
    end if;
    patched := regexp_replace(original, call_pattern, '\1, ' || target.date_argument || '\2', 'g');
    execute patched;
  end loop;
end;
$patch$;

insert into supabase_migrations.schema_migrations(version, name, statements)
values ('20261215090000', 'promo_pricing_dates', array['pricing tiers may carry promo play dates'])
on conflict (version) do nothing;

notify pgrst, 'reload schema';

commit;
