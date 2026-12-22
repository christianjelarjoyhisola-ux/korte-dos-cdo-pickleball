---
name: korte-dos-bug-check
description: Finds and prevents bugs in Korte Dos. Use before finishing any change to bookings, availability, prices, payments, emails, remittances or the database, before any push or deploy, and whenever someone reports a bug, a glitch, or guest and admin showing different things.
---

# Korte Dos bug check

Most Korte Dos bugs had one cause: a rule was changed in one place and missed in another.

## 1. Find every place the rule lives

Search the whole project before editing, then check each of these:

| Place | Where |
|---|---|
| Guest page | `index.html`, `booking-balance.js` |
| What guests may read | public database functions, such as `public_booking_slots` and `public_settings` |
| Admin | `admin.html` (lists, calendar, new booking form) |
| Shared data code | `supabase-config.js` |
| Database rules | newest definition of each function in `supabase/migrations/` |
| Receipts and payments | `supabase/functions/verify-gcash-receipt`, `_shared/booking-payment.ts` |
| Emails | `supabase/functions/send-confirmation-email`, `send-reschedule-email` |

For a new booking status, list every query that names `cancelled` and decide what each should do with the new status.

## 2. Prove the bug, then fix it

1. Reproduce it with real data, read-only. Do not guess from the code alone.
2. Find the cause. If the evidence points elsewhere (network, old cached page), say so.
3. Write a test that fails because of the bug, then fix it.

Check these cases when they apply: several courts in one booking, midnight, the first and last day of a promo or month in Manila time, a failed or slow request, an expired 15-minute hold, and cancelled, forfeited and completed bookings.

## 3. Run the checks

- `npm run check:all` runs every test (under a minute). It must pass before any push or deploy.
- After it is live, run the live check: `gh workflow run live-health-check.yml`, then read the result with `gh run list --workflow live-health-check.yml --limit 1`.
- Open the live guest page and admin page and look at the changed screen.

If a bug reached customers and the live check could have seen it, add that check to `tools/live-health-check.mjs`.

## Going live safely

- **Order:** database first, then Edge Functions, then the site.
- **A push to `main` publishes the site.** Cloudflare deploys it automatically.
- **Edge Functions:** pushing changes under `supabase/functions` starts several older workflows. Read which ones first.
- **Database:** never edit an applied migration. Add a new one, and confirm the live function matches the repo before replacing it.
- **Ask the owner first** when a fix changes what customers can book or pay today.
- Never skip the pre-push checks with `--no-verify`.

## Report

Say what was wrong, why, what was checked, and what was not checked. Do not say "fixed" until the live result has been seen.
