// Read-only check of the live booking system. It compares what guests see with
// what the database holds and prints each problem found.
// Logs are public: report only courts, dates and counts, never customer details.
import vm from 'node:vm';
import { pathToFileURL } from 'node:url';

// The published site's Cloudflare Pages address. kortedoscdo.club serves the same
// deployment, but its bot protection turns away GitHub's servers.
const SITE = 'https://korte-dos-cdo-pickleball.pages.dev';
export const DAYS = 45;
const JOBS = [
  'booking-fee-month-end-cutoff',
  'process-admin-device-notifications',
  'process-host-balance-deadlines',
  'process-payment-review-notifications',
];

const HOLDS_SLOT = `b.status not in ('cancelled', 'forfeited')
  and not (b.status = 'verifying' and b.created_at < now() - interval '15 minutes')`;

export const TAKEN_SQL = `
  select distinct b.court_id || '|' || b.date || '|' || slot::numeric::integer as slot
    from public.bookings b cross join lateral unnest(b.slots) slot
   where b.date >= (now() at time zone 'Asia/Manila')::date
     and b.date < (now() at time zone 'Asia/Manila')::date + ${DAYS}
     and ${HOLDS_SLOT}`;

export const PROBLEMS_SQL = `
  select 'Double booking: ' || c.name || ' on ' || d.date || ' at ' || d.slot || ':00' as problem
    from (
      select b.court_id, b.date, slot::numeric::integer as slot
        from public.bookings b cross join lateral unnest(b.slots) slot
       where b.date >= (now() at time zone 'Asia/Manila')::date and ${HOLDS_SLOT}
       group by 1, 2, 3 having count(distinct b.ref) > 1
    ) d join public.courts c on c.id = d.court_id
  union all
  select count(*) || ' paid booking(s) have no booking fee recorded'
    from public.bookings b
   where b.booking_fee_ledger_eligible_snapshot
     and b.booking_fee_amount_snapshot is not null
     and b.booking_fee_earned_at is null
     and b.status in ('confirmed', 'completed')
     and b.payment_status in ('paid', 'downpayment_paid')
  having count(*) > 0
  union all
  select 'The month-end cutoff missed ' || count(*) || ' booking fee(s) from last month'
    from public.booking_fee_unclaimed_rows() f
   where f.fee_earned_at < date_trunc('month', now() at time zone 'Asia/Manila') at time zone 'Asia/Manila'
     and now() > (date_trunc('month', now() at time zone 'Asia/Manila') + interval '1 hour') at time zone 'Asia/Manila'
  having count(*) > 0
  union all
  select 'Scheduled job is missing or off: ' || job.name
    from unnest(array[${JOBS.map(name => `'${name}'`).join(', ')}]) job(name)
   where not exists (select 1 from cron.job j where j.jobname = job.name and j.active)`;

export const PRICES_SQL = `
  select c.id as court_id, to_char(day, 'YYYY-MM-DD') as date, hour,
         public.calculate_booking_court_total(c.id, array[hour::text], day::date)::float8 as price
    from public.courts c
    cross join generate_series(
      (now() at time zone 'Asia/Manila')::date::timestamp,
      (now() at time zone 'Asia/Manila')::date::timestamp + interval '${DAYS - 1} days', interval '1 day') day
    cross join generate_series(8, 23) hour`;

export function compareSlots(expected, seen, courtNames = {}) {
  const label = slot => {
    const [court, date, hour] = slot.split('|');
    return `${courtNames[court] || court} on ${date} at ${hour}:00`;
  };
  return [
    ...[...seen].filter(slot => !expected.has(slot)).map(slot => `Guests see "booked" but it is free: ${label(slot)}`),
    ...[...expected].filter(slot => !seen.has(slot)).map(slot => `Guests see "free" but it is booked: ${label(slot)}`),
  ];
}

// Runs the pricing code of the page guests actually receive.
export function pagePricing(html, tiers) {
  const names = ['pricingTiersForDate', 'getRateForHourFromTiers'];
  const source = names.map(name => {
    const start = html.indexOf(`function ${name}(`);
    if (start < 0) throw new Error(`The live page has no ${name}`);
    const end = html.slice(start).search(/\r?\n\}/);
    return html.slice(start, start + end) + '\n}';
  }).join('\n');
  const page = vm.runInNewContext(`${source}\n({ ${names.join(', ')} })`);
  return (court, date, hour) => {
    const own = Array.isArray(court.rate_schedule) && court.rate_schedule.length ? court.rate_schedule : tiers;
    return page.getRateForHourFromTiers(hour, page.pricingTiersForDate(own, date), Number(court.rate));
  };
}

export function comparePrices(rows, courts, priceOnPage) {
  const byId = new Map(courts.map(court => [String(court.id), court]));
  const wrong = rows.filter(row => {
    const court = byId.get(String(row.court_id));
    return court && Math.abs(priceOnPage(court, row.date, Number(row.hour)) - Number(row.price)) > 0.01;
  });
  if (!wrong.length) return [];
  const [first] = wrong;
  return [`Page and database prices differ for ${wrong.length} slot(s), first: ${byId.get(String(first.court_id)).name} on ${first.date} at ${first.hour}:00`];
}

async function request(url, options = {}) {
  let failure;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      const response = await fetch(url, { ...options, signal: AbortSignal.timeout(15_000) });
      if (response.ok) return response;
      failure = new Error(`HTTP ${response.status} from ${new URL(url).pathname}`);
    } catch (error) {
      failure = new Error(`${new URL(url).hostname} could not be reached (${error.name})`);
    }
    if (attempt < 3) await new Promise(resolve => setTimeout(resolve, 2_000));
  }
  throw failure;
}

async function main() {
  const { SUPABASE_ACCESS_TOKEN: token, SUPABASE_PROJECT_REF: project } = process.env;
  if (!token || !project) throw new Error('SUPABASE_ACCESS_TOKEN and SUPABASE_PROJECT_REF are required');

  const query = async sql => (await request(`https://api.supabase.com/v1/projects/${project}/database/query`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: sql }),
  })).json();

  const [html, config] = await Promise.all([
    request(`${SITE}/`).then(response => response.text()),
    request(`${SITE}/supabase-config.js`).then(response => response.text()),
  ]);
  const key = /SUPABASE_ANON_KEY = '([^']+)'/.exec(config)?.[1];
  if (!key) throw new Error('The live site has no public Supabase key');
  const guest = async (path, body) => (await request(`${SITE}/supabase/rest/v1/${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
  })).json();

  const [courts, settings] = await Promise.all([
    guest('courts?select=id,name,rate,rate_schedule'),
    guest('rpc/public_settings', {}),
  ]);
  const courtNames = Object.fromEntries(courts.map(court => [court.id, court.name]));
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila' }).format(new Date());
  const dates = Array.from({ length: DAYS }, (_, i) => new Date(Date.parse(`${today}T00:00:00Z`) + i * 864e5).toISOString().slice(0, 10));

  const slotProblems = async () => {
    const seen = new Set();
    const [expected] = await Promise.all([
      query(TAKEN_SQL).then(rows => new Set(rows.map(row => row.slot))),
      (async () => {
        for (let i = 0; i < dates.length; i += 5) {
          const days = await Promise.all(dates.slice(i, i + 5).map(date => guest('rpc/public_booking_slots', { p_date: date, p_court_id: null })));
          days.flat().forEach(row => seen.add(`${row.court_id}|${row.date}|${Number(row.hour)}`));
        }
      })(),
    ]);
    return { problems: compareSlots(expected, seen, courtNames), count: expected.size };
  };

  let slots = await slotProblems();
  // Someone may have booked between the two reads; only a repeat counts.
  if (slots.problems.length) {
    const first = new Set(slots.problems);
    await new Promise(resolve => setTimeout(resolve, 5_000));
    slots = await slotProblems();
    slots.problems = slots.problems.filter(problem => first.has(problem));
  }

  const [stored, prices] = await Promise.all([query(PROBLEMS_SQL), query(PRICES_SQL)]);
  const tiers = JSON.parse(settings.find(row => row.key === 'pricing_tiers')?.value || '[]');
  const problems = [
    ...(courts.length ? [] : ['Guests see no courts']),
    ...slots.problems,
    ...stored.map(row => row.problem),
    ...comparePrices(prices, courts, pagePricing(html, tiers)),
  ];

  console.log(`Checked ${courts.length} courts, ${DAYS} days, ${slots.count} taken slots and ${prices.length} prices.`);
  if (!problems.length) {
    console.log('No problems found.');
    return;
  }
  problems.forEach(problem => console.log(`::error::${problem}`));
  process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main().catch(error => {
    console.log(`::error::The live check could not finish: ${error.message}`);
    process.exitCode = 1;
  });
}
