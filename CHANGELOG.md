# Changelog — Korte DOS (Bayabas, Cagayan de Oro)

All notable changes to this project are documented here.
Format: `[YYYY-MM-DD] — Type: Description (files affected)`
Types: **Added**, **Changed**, **Fixed**, **Removed**, **Security**, **DB**

---

## [2026-12-23] - Holiday Closing Message

### Changed
- **Closed dates say why** - dates closed under Blocked Dates now show "Closed for the holiday" everywhere on the guest page instead of a mix of "Maintenance", "blocked", and "unavailable". A single court under maintenance still says so.

**Files affected:** `index.html`, `admin.html`, `tests/holiday-closed-message.test.cjs`

## [2026-12-22] - Automatic Bug Checks

### Fixed
- **Forfeited courts open to guests again** - the public availability list still labelled forfeited host bookings as booked, while admin already showed them as free.

### Added
- **Daily live check** - every morning GitHub compares guest availability and prices with the database, and looks for double bookings, missing booking fees, a missed month-end cutoff, and stopped scheduled jobs. It only reads data; a failure emails the repository owner. Run it any time from the Actions tab.
- **Checks before going live** - `npm run check:all` runs before each push and each deploy from this computer, and stops it if anything fails. Turn it on once per computer with `git config core.hooksPath .githooks`.
- **Every test file runs** - tests are now found by name; `telegram-admin.test.js` had been left out of the list.
- **Bug-check skill** - `.claude/skills/korte-dos-bug-check` lists every place a booking rule lives and the steps to prove a fix.

**Files affected:** `supabase/migrations/20261222120000_public_slots_release_forfeited.sql`, `tools/live-health-check.mjs`, `tools/run-checks.mjs`, `.githooks/pre-push`, `.github/workflows/tests.yml`, `.github/workflows/live-health-check.yml`, `deploy-cloudflare-pages.ps1`, `package.json`, `tests/`

## [2026-12-16] - Keep Courts Loading on Globe

### Fixed
- **Courts load when a network blocks Supabase** - Globe in Cagayan de Oro dropped most direct connections to `supabase.co`, so courts often never appeared. The production site now sends its data, login, and receipt requests through `kortedoscdo.club/supabase/`, which forwards them to the same Supabase project. Live updates (Realtime) still connect directly and retry.

### Security
- **Narrow relay** - only this project's REST, Auth, Storage, and Functions paths are forwarded; it adds no credentials, drops cookies, and prevents uploaded files from running as pages on the site's domain.

**Files affected:** `_worker.js`, `supabase-config.js`, `index.html`, `admin.html`, `host.html`, `login.html`, `open-play-live.html`, `player-live.html`, `tests/supabase-relay.test.cjs`, `package.json`, `CHANGELOG.md`

## [2026-08-25] - Atomic Booking Holds and Receipt Recovery

### Fixed
- **No double-click duplicate holds** - court hold creation is single-flight in the browser, while the database serializes concurrent writes for every court, date, and time slot before checking availability.
- **Stored receipts never look incomplete** - if payment evidence reaches private Storage but a legacy overlap blocks the normal review transition, the verifier attaches the evidence, alerts the owner, and tells the customer not to upload or pay again.
- **Safe stale-hold reconciliation** - stored evidence is preserved first, genuinely empty placeholders are released as failed attempts, and the paid hold is then promoted to pending owner review.

### Added
- **Real concurrency regression** - an isolated PostgreSQL test proves that simultaneous same-slot inserts cannot both succeed and that legacy receipt evidence survives overlap cleanup.
- **Ordered production deployment** - a checksum-locked workflow rehearses and verifies the database migration before deploying the receipt verifier.

**Files affected:** `index.html`, `supabase/functions/verify-gcash-receipt/index.ts`, `supabase/migrations/20260825234000_serialize_booking_holds.sql`, `booking-receipt-flow.test.js`, `tools/test-booking-hold-concurrency.js`, `tools/check-index-inline.js`, `.github/workflows/deploy-booking-hold-receipt-recovery.yml`, `.github/workflows/apply-payment-review-production-migration.yml`, `package.json`, `CHANGELOG.md`

---

## [2026-08-25] - Owner Intelligence Forward Growth Outlook

### Added
- **Separated forward outlook** - added owner-selectable 7, 30, and 60-day views for secured future payments, committed booking value, outstanding balances, confirmed bookings, booked hours, utilization, and receipt-backed payment reviews.
- **Evidence-led action cards** - every automatic recommendation now includes a proposed experiment, a safety guardrail, a success measure, and a review date without creating offers or changing prices.
- **Accessible chart data** - added a readable data table behind the historical momentum visualization.

### Changed
- **Premium momentum chart** - replaced the crowded dual-axis chart with a full-width, responsive one-metric Revenue/Bookings view and automatic daily, weekly, or monthly grouping.
- **Strict revenue boundaries** - historical performance ends today; future confirmed reservations appear only in Forward Outlook; cancelled and forfeited operational records remain outside Insights.

### Removed
- **Voucher coupling** - growth guidance no longer opens, drafts, or depends on vouchers.
- **Retained-deposit field** - forfeited deposit accounting remains in Reports only and is no longer returned by Owner Intelligence.

**Files affected:** `admin.html`, `owner-intelligence.js`, `owner-intelligence.test.js`, `supabase/migrations/20260825223000_owner_intelligence_payment_pipeline.sql`, `CHANGELOG.md`

---

## [2026-08-25] - Owner Intelligence Booking Semantics

### Fixed
- **No false cancellation signal** - removed Cancelled and Forfeited from Owner Intelligence because those operational states include rejected receipts, expired holds, and balance-deadline outcomes rather than verified customer cancellations.
- **Actionable payment pipeline** - replaced the cancellation card and lifecycle slices with receipt-backed payments that genuinely need owner review.
- **Accurate revenue efficiency** - retained forfeited deposits remain in Reports/accounting and do not enter Owner Intelligence revenue per court-hour, court performance, or momentum.
- **Clean booking totals** - only completed, confirmed, and durable payment-review reservation groups contribute to the Owner Intelligence pipeline total.

**Files affected:** `admin.html`, `owner-intelligence.js`, `owner-intelligence.test.js`, `supabase/migrations/20260825223000_owner_intelligence_payment_pipeline.sql`, `CHANGELOG.md`

---

## [2026-08-25] - Owner Intelligence and Growth Foundation

### Added
- **Historical Owner Intelligence** - owners and court owners can analyze every reliable online booking from the first stored booking through the current Manila date, with court and period filters.
- **Demand and revenue cockpit** - added collected revenue, capacity-aware utilization, booked court-hours, reservation lifecycle, repeat activity, payment recovery, court performance, and dual-axis momentum charts.
- **Explainable opportunity queue** - recommendations are deterministic, cite the exact weekday/time evidence, show confidence, prioritize confirmed balance recovery, and never publish discounts automatically.
- **PII-free aggregate contract** - the browser receives only venue-level aggregates from an authenticated database RPC; customer identities, payment references, and receipt evidence remain server-side.
- **Premium owner experience** - Insights uses a warm editorial layout, compact KPI strip, refined cards, purple analytics accents, a clean printable report, and responsive desktop/mobile presentation inspired by Dinktopia while retaining Korte branding.

### Security
- **Owner-role enforcement** - the aggregate RPC rejects every role except active system owners and court owners and revokes public execution.
- **Historical capacity disclosure** - exact booking and payment totals are separated from estimated historical capacity where older maintenance-state history was never recorded.

**Files affected:** `admin.html`, `owner-intelligence.js`, `owner-intelligence.test.js`, `supabase-config.js`, `supabase/migrations/20260825190000_owner_intelligence.sql`, `package.json`, `CHANGELOG.md`

---

## [2026-09-06] - Pending Host Balance Review

### Fixed
- Host reservations with submitted balance receipts now appear in Pending as well as Open Host, with grouped reservations counted once per view.
- Booking cards and details provide a direct Confirm & Verify Balance action; submitted proof appears in the main remaining-balance record while verified totals retain only approved payments.
- Payment Review explicitly loads host balance receipts, displays the receipt before enabling approval, and refreshes booking counts and totals after a decision.
- Failed queue reads display a retry message instead of an empty Pending list. Balance review retains the existing owner authorization and atomic settlement checks.

**Validation:** booking/payment regression tests, including pending balance navigation, separate deposit evidence, grouped payments, receipt loading, and duplicate submission protection.

---

## [2026-08-17] - Independent GoTyme Auto-Approval

### Added
- **GoTyme-only approval control** - clean GoTyme receipts can auto-approve independently; disabling the control leaves only GoTyme payments pending for owner review.
- **Dedicated verification settings** - the GoTyme parser now uses its own expected masked recipient name and four-character destination suffix rather than another payment method's verifier configuration.
- **Supplied receipt coverage** - added a regression fixture for the 16 August GoTyme receipt, including its ITO reference, matching trace, amount/fee/total, masked recipient, destination suffix, and Philippine timestamp.

### Security
- **No verification bypass** - auto-approval still requires every GoTyme receipt, amount, time-window, destination, reference/trace, OCR, and replay check to pass; any uncertainty stays pending.

**Files affected:** `admin.html`, `supabase-config.js`, `SETUP_NEW_SUPABASE.sql`, `supabase/functions/verify-gcash-receipt/index.ts`, `supabase/functions/_shared/gotyme-receipt.ts`, `supabase/functions/_shared/gotyme-receipt_test.ts`, `supabase/migrations/20260817193000_gotyme_independent_auto_approval.sql`

---

## [2026-08-16] - Atomic Host Full-Payment Corrections

### Fixed
- **Atomic grouped settlement** - marking a host booking fully paid now updates every court row in one audited database transaction, including the collected amount and payment timestamp.
- **Group-safe forfeiture** - the deadline processor leaves the whole reservation unchanged when any row has already been paid, preventing mixed paid/forfeited multi-court bookings.
- **Guarded recovery** - owners can restore an incorrectly forfeited future booking as fully paid only when every row is still forfeited and none of its released slots has been booked again.

**Files affected:** `admin.html`, `supabase-config.js`, `supabase/migrations/20260816150000_atomic_host_full_payment_recovery.sql`, `host-full-payment-recovery.test.js`, `package.json`

---

## [2026-08-14] - Vouchers for Every Court Booking Role

### Changed
- **Guest, host, and administrator redemption** - court vouchers can now be applied throughout the public court-booking flow, including authenticated host holds.
- **Court-fee-only discounts** - voucher eligibility, checkout totals, and receipt verification subtract discounts only from the court charge while preserving the complete platform booking fee.
- **Host payment calculation** - host reservation payments now equal the full booking fee plus 25% of the discounted court charge, with full-payment support unchanged.
- **Clear host summaries** - host checkout shows the gross court fee, voucher deduction, unchanged booking fee, net total, due today, and remaining balance separately.

### Security
- **Owned host holds only** - applying, removing, and finalizing a host voucher requires an authenticated active host and verifies both booking ownership fields against the signed-in user.

**Files affected:** `voucher-booking.js`, `index.html`, `supabase-config.js`, `supabase/functions/_shared/booking-payment.ts`, `supabase/migrations/20260814154500_vouchers_for_all_booking_roles.sql`, voucher and payment regression tests

---

## [2026-07-25] - Current BDO Pay Reference Support

### Fixed
- **BN-NB receipt references** - BDO Pay verification now accepts both the legacy `BN-YYYYMMDD-########` format and the current `BN-NB-YYYYMMDD-########` format across court booking, host-session, and Open Play forms.
- **Independent BDO OCR extraction** - the verifier now reads the labeled reference from the receipt instead of merely searching for the customer-entered value, so an incomplete entry produces an accurate reference mismatch rather than "Reference unreadable."
- **Current BDO/InstaPay detection** - receipts containing a valid `BN-NB` reference plus InstaPay or invoice evidence are recognized as BDO Pay receipts.
- **Regression coverage** - added tests for legacy, current, compact, spaced, dashed, and line-wrapped Google Vision reference variants.

**Files affected:** `index.html`, `admin.html`, `supabase/functions/verify-gcash-receipt/index.ts`, `supabase/functions/_shared/bdo-pay-receipt.ts`, `supabase/functions/_shared/bdo-pay-receipt_test.ts`, `CHANGELOG.md`

---

## [2026-07-27] - Date-Free MariBank Verification

### Changed
- **No MariBank date/time requirement** - MariBank auto-verification now relies on the successful Realtime InstaPay state, exact receiver account, receiver identity, payment reference, and reconciled amount instead of requiring the receipt date and time to be readable.
- **Stable replay protection** - MariBank duplicate detection now uses the provider-scoped six-digit reference plus exact principal amount, allowing shared screenshots with an obscured date/time row to remain safely verifiable.

### Fixed
- **Manual confirmation unblocked** - existing pending MariBank receipts with a readable reference and amount now have an authoritative replay key, so Payment Review can mark them received and confirm the booking.
- **Current MariBank screen support** - the parser now recognizes the current **Transfer Result / Transfer Successful** layout and unmasked MariBank sender account format.

**Files affected:** `supabase/functions/_shared/maribank-receipt.ts`, `supabase/functions/_shared/maribank-receipt_test.ts`, `supabase/functions/verify-gcash-receipt/index.ts`, `supabase/migrations/20260727113000_maribank_date_free_verification.sql`, `SETUP_NEW_SUPABASE.sql`

---

## [2026-07-24] - Open Play Rotation

### Added
- **Three-step rotation workflow** - the former Game Manager now guides staff through session setup, player check-in, and live court rotation in one connected Korte DOS flow.
- **Doubles and singles formats** - sessions can run four-player doubles or two-player singles without changing the saved rotation tables.
- **Real rotation styles** - Balanced Rotation avoids repeat partners and opponents, Fair Queue follows the waiting order, and Winners / Challengers groups players with similar live results.
- **Live queue assistance** - staff can see estimated rotation waits, call the next players with the device voice, check everyone in at once, and formally end a saved session.
- **Full matchmaking set** - added Skill-separated, Mixed Doubles, Skill Courts, King / Queen of Court, Club Wars, Tournament Schedule, and locked-partner matching alongside the existing balanced, queue, winners/losers, and singles flows.
- **Staged live operations** - Up Next matches are editable and manually started, courts have timers, scores, announcements, rename/close/replace controls, and recording a winner intentionally leaves the court ready for staff.
- **Player profiles and imports** - added six skill levels, gender, Club Wars group, partner locks, DUPR IDs, saved-roster autocomplete, Reclub-style paste parsing, breaks, late check-in, and cloud-backed lifetime history.
- **Public live session** - added a shareable responsive player board with live courts, Up Next, queue waits, standings, 10-second refresh, self-selection alerts, vibration/chime, and optional public/kiosk check-in.
- **Results and sharing** - added a 10-second result undo, full Match Log winner correction, session and lifetime leaderboards, shareable/downloadable player stat cards, and score/DUPR-ready CSV export.
- **Rotation tests** - added deterministic coverage for all matching modes, partner locks, null live slots, queue order, singles, fair court time, repeat-partner avoidance, and wait estimates.

### Changed
- **Clear feature name** - renamed the admin feature to **Open Play Rotation**, which describes its queue-and-court purpose more clearly than Game Manager or Paddle Range Manager.
- **Korte DOS visual system** - the live board uses the existing navy, court-blue, court-red, and pickle-lime palette with a board-first responsive layout instead of copying PickleQ branding.
- **Check-in language** - player states now read Not here yet, Checked in, On break, and Checked out.
- **Reliable deep links** - copied rotation links explicitly reopen the Open Play Rotation section and retain unsaved format/style choices.

### Fixed
- **Stable player history** - saving check-in changes now uses an atomic database action that preserves existing player IDs, so prior rounds, wins, partner history, and standings remain connected throughout the session.
- **Safe roster resets** - replacing a roster after play starts now requires confirmation and clears rounds plus players in one transaction; paused and ended sessions remain locked.
- **Concurrent manager safety** - session creation, status changes, rounds, results, queue edits, and undo now use locks or stale-write checks; realtime refresh keeps multiple staff screens in sync.
- **Working mode selection** - the saved rotation style now controls assignment behavior instead of every option using the same mixer.
- **Accurate public queue** - the player board now mirrors the organizer's exact staged Up Next match, estimates waits from observed game duration, and keeps tournament and King / Queen rotations on their required all-court progression.

**Files affected:** `admin.html`, `open-play-live.html`, `open-play-parity-ui.js`, `open-play-rotation.js`, `open-play-rotation.test.js`, `supabase-config.js`, `supabase/migrations/20260724150000_open_play_rotation_player_replace.sql`, `supabase/migrations/20260724190000_open_play_rotation_parity.sql`, `SETUP_NEW_SUPABASE.sql`, `deploy-cloudflare-pages.ps1`, `package.json`, `CHANGELOG.md`

---

## [2026-07-24] - Business Website Contact Footer

### Changed
- **Clear developer contact** - replaced the abbreviated footer credit with a concise website and booking-system call to action that opens Dev Jelar's Facebook profile.
- **Responsive footer layout** - removed the forced line break and added an accessible, visually distinct contact link that remains readable on desktop and mobile.

**Files affected:** `index.html`, `CHANGELOG.md`

---

## [2026-07-24] - Dedicated GoTyme to GCash Verification

### Added
- **GoTyme to GCash payment flow** - players can select GoTyme, scan the court's configured GCash QR, send through InstaPay, enter the complete `ITO` Reference No., and upload the full GoTyme receipt in court-booking, Open Play, and host-session flows.
- **Dedicated GoTyme receipt parser** - auto-verification now reads and cross-checks the full Reference No., six-digit Trace ID, completed transfer status, InstaPay/Instant route, GoTyme source, G-Xchange/GCash destination, masked recipient and account suffix, sender suffix, amount, fee, total, and Philippine receipt timestamp.
- **Detailed owner review evidence** - payment review shows the dedicated GoTyme fields and plain-language reasons whenever a receipt needs a court owner's decision.

### Changed
- **One GCash destination** - GoTyme no longer has a separate receiver or QR configuration. It uses the GCash number, account name, QR image, and QR Account ID saved in Payment Settings.
- **Conservative automation** - a fully matching GoTyme receipt can auto-confirm; missing, conflicting, unfamiliar, or incomplete evidence remains pending and triggers the existing owner-review workflow instead of being cancelled automatically.

### Security
- **Receipt replay and destination checks** - the full provider-namespaced `ITO` reference remains the race-safe payment replay key, while its Trace ID suffix and configured GCash account suffix are independently checked. The short Trace ID is never treated as a globally unique payment key.

**Files affected:** `admin.html`, `index.html`, `supabase/functions/verify-gcash-receipt/index.ts`, `supabase/functions/_shared/gotyme-receipt.ts`, `supabase/functions/_shared/gotyme-receipt_test.ts`, `supabase/functions/_shared/payment-review-email.ts`, `supabase/functions/_shared/payment-review-email_test.ts`, `supabase/functions/send-telegram-notification/index.ts`, `CHANGELOG.md`

---

## [2026-07-24] - Clearer Payment Upload Instructions

### Changed
- **Proof-of-payment deadline** - the digital-payment notice now tells players to complete payment and upload a clear receipt by the displayed Philippine-time deadline, replacing the less direct payment-window wording.
- **Clear upload action** - the required receipt field now says **Upload Payment Receipt** and its attachment area says **Tap to upload your proof of payment**.

**Files affected:** `index.html`, `CHANGELOG.md`

---

## [2026-07-24] - Court Owner Booking System Promotion

### Added
- **Modern booking-system promotion** - after a guest taps the opening booking screen, the live court-selection page is softened behind a responsive promotional card for the free pickleball court booking system.
- **Clear owner value and lead action** - the card presents 24/7 reservations, real-time availability, receipt verification, owner dashboard alerts, zero setup and monthly fees, and a clearly identified **Message Dev Jelar** Messenger call to action.
- **Player-friendly continuation** - players can continue immediately, close with the accessible button or Escape key, or continue automatically after the visible 10-second countdown.

### Changed
- **Reliable display after TAP TO BOOK** - the promotion now appears on every normal public page visit, including browsers that previously saw it and signed-in staff testing the customer website. It remains skipped only when a host/deep-link, resumed reservation, or another active booking experience must continue uninterrupted.
- **Separate player continuation footer** - the Dev Jelar message action now spans the promotion’s main content area, while the countdown and Continue Booking control sit in a visually separate bottom footer like a standard advertisement dismissal bar.

**Files affected:** `index.html`, `CHANGELOG.md`

---

## [2026-07-23] - Owner Payment Review Alerts

### Changed
- **Pending instead of auto-cancelled** - every successfully stored receipt that does not pass automatic verification now keeps the booking pending for a human decision; automation can confirm a booking but cannot cancel it.
- **Private owner email alerts** - owners can enter one payment-review notification address in Payment Settings, send a safe test email, and receive one deduplicated alert with a protected deep link to the exact review record. No address is assumed or used as a fallback; leaving the saved field blank keeps email alerts off.
- **Audited review decisions** - receipt approvals and rejections now use an authenticated, atomic server workflow with stored evidence checks, duplicate-reference protection, group locking, and an immutable decision trail.

### Fixed
- **No-receipt pending bookings** - incomplete uploads retain the booking form and hold for retry, while stale digital holds without stored evidence expire as incomplete instead of entering Payment Review.
- **Review safeguards** - missing or unavailable receipt images disable confirmation, resolved payments cannot be decided twice, and booking-table dropdowns cannot bypass the protected review workflow.
- **Open Play and host-session review delivery** - digital receipt verification, registration persistence, and pending-review notification now complete through one server-controlled request, so a page close after submission cannot silently skip the registration or owner alert.
- **Stored-receipt recovery** - paid Open Play and host-session uploads create a server audit and pending registration before OCR begins; automatic passes finalize payment references in one transaction, while processing failures remain reviewable instead of becoming orphaned uploads.
- **Durable email retries** - a private five-minute worker retries failed owner alerts with atomic leases, bounded batches, delivery backoff, and recipient-safe idempotency. It always uses the address saved in Payment Settings, and a blank setting disables delivery without a fallback.
- **Last-spot payment safety** - if a paid Open Play or host-session receipt loses a simultaneous last-spot race, it is retained as a clearly flagged pending capacity review; the owner is alerted, the player is not auto-cancelled, and approval remains blocked until a spot is actually free.
- **Race-safe receipt dialogs** - rapidly opening or closing different payment reviews cannot attach one player’s receipt state or decision controls to another record.
- **Safe rollout for already-open pages** - older booking tabs can bind one recent, exact receipt audit during a short grace period; these registrations are always forced to owner review and never auto-approved.

### Security
- **Private notification data** - the manually entered court-owner email, email delivery outbox, and review audit are isolated from public settings and restricted by active account role.
- **Protected receipt access** - signed receipt images and raw OCR verification audits are limited to active owner, court-owner, and staff reviewers.
- **Server-attested registration proof** - Open Play and paid host-session registrations must match a recent server verification record, stored receipt path and hash, provider, reference, amount, and registration details before they can be saved; payment replay keys are claimed transactionally.
- **Atomic session capacity review** - Open Play and host-session inserts and approvals lock the session, reserve ordinary pending spots, isolate paid capacity exceptions, and prevent an owner from over-confirming a full session.

**Files affected:** `admin.html`, `host.html`, `index.html`, `login.html`, `supabase-config.js`, `SETUP_NEW_SUPABASE.sql`, `deploy-edge-functions.ps1`, `.github/workflows/deploy-supabase-functions.yml`, `.github/workflows/apply-payment-review-production-migration.yml`, `supabase/migrations/20260723153000_payment_review_notifications.sql`, `supabase/functions/verify-gcash-receipt/`, `supabase/functions/manage-payment-review-notification/`, `supabase/functions/process-payment-review-notifications/`, `supabase/functions/review-payment-receipt/`, `supabase/functions/_shared/payment-review-email.ts`, `supabase/functions/_shared/payment-review-worker.ts`, `supabase/functions/_shared/receipt-review-policy.ts`, `CHANGELOG.md`

---

## [2026-07-23] - MariBank OCR Layout Reliability

### Fixed
- **Two-column MariBank receipts** - Google Vision word coordinates are reconstructed into visual rows before MariBank parsing, while incomplete geometry safely falls back to the complete raw OCR text.
- **Conservative field recovery** - reference, amount, date/time, destination account, transfer method, status, and fee/total checks tolerate reconstructed or reversed row ordering, while conflicting or unpaired evidence remains in manual review.
- **Truthful receipt diagnostics** - admin review separates the OCR-extracted reference from the customer-entered reference, shows unreadable amounts as unavailable instead of zero, and presents missing OCR fields as a diagnostic rather than a nonexistent fallback attempt.

**Files affected:** `admin.html`, `supabase/functions/verify-gcash-receipt/index.ts`, `supabase/functions/_shared/google-vision-layout.ts`, `supabase/functions/_shared/google-vision-layout_test.ts`, `supabase/functions/_shared/maribank-receipt.ts`, `supabase/functions/_shared/maribank-receipt_test.ts`, `CHANGELOG.md`

---

## [2026-07-22] - MariBank Receipt Auto-Verification

### Added
- **Dedicated MariBank verification** - MariBank-to-GCash InstaPay receipts can be checked against their six-digit reference, exact transfer amount, Korte DOS destination, GCash QR account ID, realtime status, and Philippine transaction timestamp, with duplicate transactions and mismatches routed through the existing receipt review safeguards.
- **MariBank payment settings** - added an admin enable switch and an editable GCash QR Account ID used for destination verification.

### DB
- **MariBank payment method migration** - enables MariBank, seeds the current GCash QR Account ID, permits MariBank host-session registrations, and records MariBank transfers as received to GCash.

**Files affected:** `admin.html`, `index.html`, `supabase-config.js`, `SETUP_NEW_SUPABASE.sql`, `supabase/migrations/20260722150000_add_maribank_payment_method.sql`, `supabase/functions/verify-gcash-receipt/index.ts`, `supabase/functions/_shared/maribank-receipt.ts`, `supabase/functions/_shared/maribank-receipt_test.ts`, `supabase/functions/send-telegram-notification/index.ts`, `CHANGELOG.md`

---

## [2026-07-14] - Payment Window Alignment

### Changed
- **15-minute payment window** - receipt verification now accepts payments made within the same 15-minute window shown by the booking countdown, and admin receipt flags use the matching cutoff.
- **BPI receipt auto-verification** - BPI payments now use the current transfer-success layout: confirmation number, transaction reference, exact amount, GCash/G-Xchange destination, configured GCash receiver number, timestamp, and duplicate checks. BPI receipts no longer require unavailable InstaPay/QRPh text or an unmasked receiver name.

**Files affected:** `admin.html`, `index.html`, `supabase/functions/verify-gcash-receipt/index.ts`, `supabase/functions/_shared/bpi-receipt.ts`, `supabase/functions/_shared/bpi-receipt_test.ts`, `CHANGELOG.md`

---

## [2026-07-13] - Accumulated Booking Fee Remittances

### Added
- **Dedicated Remittances workspace** - owners and court owners can view the live accumulated platform-fee balance, prepare an exact-cutoff remittance, upload private payment proof, review partial payments, and inspect permanent settlement history from a responsive mobile-friendly dashboard.
- **Permanent remittance ledger** - each prepared batch freezes its eligible bookings at the database server timestamp and records immutable line items, payment attempts, review decisions, balances, and audit events.
- **Reconciled fee metrics** - live balances and frozen permanent records now show unique reservations, individual court-booking rows, billable court-hours, and the exact immutable rate/type calculation behind the remittance amount.

### Changed
- **Monthly settlement cycle** - platform booking fees now accumulate continuously until the court owner prepares the amount due on the 14th; fees earned after that exact cutoff automatically remain for the next 14th.
- **Late-cycle protection** - if an owner catches up after a missed remittance cycle, fees earned after that real cutoff wait for the next upcoming 14th instead of becoming immediately overdue.
- **Legacy statement transition** - unpaid weekly statements are superseded and their bookings return to the live accumulated balance, while previously paid legacy history remains retained.
- **Downpayment fee allocation** - regular customer downpayments include the full platform booking fee plus 50% of the court fee, while approved Host bookings include the full platform booking fee plus 25% of the court fee.
- **Mixed fee presentation** - remittances containing both per-hour and flat fee snapshots display separate calculation lines instead of assuming one current rate; flat fees are reconciled by court-booking row and per-hour fees by billable court-hours.
- **Truthful legacy display** - older paid statements keep their known amount and booking-row history, while unavailable reservation, hours, and rate-breakdown fields are shown as legacy data not recorded instead of misleading zero values.

### Security
- **Server-owned financial records** - database RPCs, role checks, immutable fee snapshots, advisory locking, idempotency, and append-only settlement records prevent client-side amount changes, duplicate cutoffs, and post-settlement tampering.
- **Private remittance proof storage** - payment screenshots use a restricted private bucket with signed owner/court-owner access and file type and size limits.

### DB
- **Exact-cutoff remittance migration** - added accumulated booking-fee snapshots, remittance batches and items, payment proof/review records, audit events, legacy weekly-statement reconciliation, and dashboard/history/detail RPCs.
- **Fresh-install requirement** - documented the exact-cutoff remittance migration as the required second SQL step after the consolidated Supabase baseline.

**Files affected:** `admin.html`, `index.html`, `supabase-config.js`, `SETUP_NEW_SUPABASE.sql`, `CHANGELOG.md`, `supabase/migrations/20260713213000_accumulated_booking_fee_remittances.sql`

---

## [2026-07-13] - Facebook and Messenger In-App Booking Compatibility

### Fixed
- **WebView receipt submission** - receipt screenshots now use multipart file uploads instead of memory-heavy Base64 JSON requests, improving reliability in Facebook and Messenger embedded browsers.
- **Receipt script cache mismatch** - booking, admin, host, and login pages now load a fresh version of the receipt client so browsers cannot combine the new File payload with the old JSON-only uploader.
- **Embedded-browser upload fallback** - receipt uploads no longer rely on cross-realm `instanceof Blob` checks and retry as Base64 only when the server explicitly reports a dropped multipart image.
- **Early receipt evidence checkpoint** - the server stores and attaches a hash-addressed receipt before pricing, perceptual hashing, or OCR, so a later timeout cannot leave a paid booking without proof.
- **Mobile image normalization** - large phone screenshots are resized and encoded as a browser-safe JPEG before upload, reducing WebView memory and transfer failures while leaving small supported images unchanged.
- **Visible booking errors** - validation and network messages now render above the booking modal instead of being hidden behind it.
- **Bounded requests** - browser database and receipt calls, plus server-side OCR, now time out with clear recovery behavior instead of leaving Confirm Booking stuck indefinitely.
- **Payment-safe disconnect handling** - uncertain client/network results keep the booking reference for verification and never cancel a paid booking unless the server explicitly rejects the receipt.
- **OCR outage routing** - provider timeouts and errors go to manual review rather than being misclassified as fake or unreadable receipts.
- **Idempotent verification** - terminal bookings and same-booking payment-reference retries cannot be downgraded, resurrected, or rejected by concurrent verification requests.
- **Production booking schema** - repaired missing confirmation-email tracking columns that caused the booking hold trigger to reject Confirm Booking with `record "new" has no field`.

**Files affected:** `index.html`, `supabase-config.js`, `supabase/functions/verify-gcash-receipt/index.ts`, `supabase/migrations/20260713072000_repair_booking_confirmation_email_tracking.sql`

---

## [2026-07-12] - Open Play Host Portal Completion

### Fixed
- **Host booking finalization** - approved hosts can now complete their own authenticated 15-minute booking holds instead of leaving placeholder reservations behind.
- **Host payment verification** - receipt and checkout pricing now accepts the intended 25% court charge plus the full booking fee, while preserving regular 50% and full-payment flows.
- **Host account lifecycle** - approvals activate host access, rejections suspend it, and re-approval restores it consistently in Auth and the accounts table.
- **Approved host login repair** - approved legacy applications can securely reconnect to one exact existing Auth identity and repair the active host account without creating duplicate logins.
- **Truthful host review status** - the staff dashboard now separates application review from login activation and offers an explicit verify/repair action when access is not confirmed.
- **Host route loop** - removed the Cloudflare worker redirect that looped between `/host` and `/host.html`.
- **Host booking balances** - unpaid or unverified requested amounts are no longer displayed as already paid.

### Security
- **Server-owned host holds** - host identity, source, court pricing, and total are stamped by the database and cannot be rewritten by the booking client.
- **Host-scoped updates** - active hosts may only finalize their own recent holds; anonymous bookings cannot claim host pricing or identity.
- **Authoritative payment pricing** - persisted bookings and server-side court/settings data now determine expected receipt and checkout amounts.
- **Webhook fail-closed behavior** - payment callbacks require a configured HMAC secret and use stored session amounts before changing booking payment status.

### DB
- **Host portal compatibility migration** - repairs missing July host/account/source columns, adds host-aware booking policies, and mirrors the finished schema into the fresh-install baseline.
- **Legacy host reconciliation** - uniquely matched legacy applications are linked to their host Auth/account identity, while pending, rejected, ambiguous, and unknown host access fails closed.
- **Migration-first deployment** - Supabase deployment now dry-runs and applies database migrations before publishing dependent Edge Functions.

**Files affected:** `index.html`, `admin.html`, `supabase-config.js`, `_worker.js`, `deploy-edge-functions.ps1`, `SETUP_NEW_SUPABASE.sql`, `supabase/migrations/20260712130000_host_booking_hold_security.sql`, `supabase/functions/host-application/index.ts`, `supabase/functions/create-payment-session/index.ts`, `supabase/functions/verify-gcash-receipt/index.ts`, `supabase/functions/payment-webhook/index.ts`, `supabase/functions/_shared/booking-payment.ts`

---

## [2026-07-01] - Deleted Booking Recovery Archive

### DB
- **Deleted booking archive** - added a Supabase archive table and delete trigger so future booking deletions are automatically captured before the live row is removed.
- **Screenshot recovery history** - recorded recovered cancelled/rejected screenshot references as history-only archive entries so they do not block court availability.

**Files affected:** `supabase/migrations/20260701033000_deleted_booking_archive.sql`

---

## [2026-07-01] - Shared Court Owner Remittance Statements

### Changed
- **Venue-level remittance visibility** - court-owner remittance statements are now treated as shared venue obligations so every court-owner account can see the same generated statement.
- **System owner remittance label** - generated statements now display as assigned to all court owners instead of implying they belong to only one court-owner login.

### DB
- **Shared weekly fee RLS policy** - added a Supabase migration so all `court_owner` accounts can read remittance statements and submit proof while owner-only fields remain protected by the existing trigger.

**Files affected:** `admin.html`, `supabase/migrations/20260626_role_based_security.sql`, `supabase/migrations/20260701020500_shared_court_owner_remittance_access.sql`

---

## [2026-06-30] - Guest Resume, Manual Booking & Admin Mobile Polish

### Added
- **Guest booking auto-resume** - public bookings now save the active guest reservation and form draft in the same browser so a player can return and continue before the hold expires.
- **Multi-court manual booking** - admin Book for Customer now supports selecting multiple courts and multiple time blocks in one modern time matrix, saved as grouped booking records.

### Changed
- **Booking hold countdown resume** - restored guest bookings continue from the original reservation time instead of restarting the 15-minute hold.
- **Admin mobile layouts** - modernized Reports, Payment Review, Bookings, booking date stickiness, and Find Available Time surfaces to use denser mobile-friendly cards, filters, and controls.
- **Payment review queue** - compacted payment review summary and queue cards for better mobile scanning.

### Fixed
- **Immediate booking expiration bug** - fixed Book Now opening with an expired countdown when starting a normal new booking.
- **Booking date sticky styling** - removed the unintended left-edge accent artifact while keeping the booking date area visible on scroll.
- **Find Available Time alignment** - corrected modal field alignment and tightened spacing.
- **Bookings filter alignment** - fixed mobile filter box positioning in the Bookings admin view.

**Files affected:** `index.html`, `admin.html`

---

## [2026-06-27] - Booking Search, Grouped Transactions & Admin Fixes

### Added
- **Public available-time search** - added a modal that searches all courts for consecutive available slots by date, start time, and duration.
- **Shared public booking date** - added one booking date control that updates Court 1, Court 2, and Court 3 availability together.
- **Manual booking spreadsheet importer** - added a Python import tool for historical/manual bookings and marked imported records so reporting can exclude them where needed.

### Changed
- **Grouped multi-court booking transactions** - admin booking, dashboard, and payment review views now group related court bookings under one transaction-style summary.
- **Selected booking summary flow** - moved the selected court/time summary into the sticky booking bar, compacted long time labels, and removed court feature chips from public court cards.
- **Booking email theme** - updated confirmation and reschedule email styling to use the Korte DOS logo and darker orange-accented court branding.
- **Manual import reporting rules** - excluded manual imports from analytics and platform-fee calculations so imported history does not inflate live booking metrics.
- **Staff payment access** - staff access now targets payment review permissions instead of broader payment settings.
- **Open Play maintenance blocking** - added support for Open Play maintenance block handling in public availability.
- **Host invite visibility** - disabled and hard-hidden the host invite popup after the splash/booking flow changes.

### Fixed
- **GCash receipt reference extraction** - improved receipt parsing so reference numbers are read more reliably during verification.
- **Grouped booking per-court actions** - guarded grouped booking actions so per-court status and payment updates do not affect the wrong booking item.
- **Grouped schedule labels** - cleaned dashboard and payment-review schedule labels for grouped bookings across one or more dates.
- **Cancelled booking dashboard counts** - cancelled bookings no longer inflate active booking and dashboard totals.
- **Rejected receipt display** - confirmed bookings with rejected payment review now show the rejected payment state clearly.
- **Temporary hold and booking refresh behavior** - preserved extension booking items during refresh and refreshed temporary holds after booking cancellation.
- **Splash and host invite cleanup** - fixed host invite scroll unlock after the welcome splash and refined the splash photo overlay/tap styling.
- **Public payment privacy** - masked the GCash receiver name on the public payment UI.

### Security
- **Public site headers and redirect support** - added Cloudflare security headers and worker redirect handling for the public site.

**Files affected:** `_headers`, `_worker.js`, `admin.html`, `auth.js`, `index.html`, `login.html`, `supabase-config.js`, `supabase/functions/send-confirmation-email/index.ts`, `supabase/functions/send-reschedule-email/index.ts`, `supabase/functions/verify-gcash-receipt/index.ts`, `tools/import_manual_bookings.py`

---

## [2026-06-26] - Public Booking Polish & Branding

### Changed
- **Moved Host application prompt** - removed the Open Play host invite from the booking wizard and made it a centered main-page popup that returns on refresh.
- **Improved Host prompt contrast** - changed the centered host popup to a dark navy panel with a lime border so it stands apart from the white booking page.
- **Host prompt modal behavior** - added a dim blurred backdrop, locked page scrolling while the host prompt is visible, and auto-closes it after 10 seconds.
- **Host session payment verification** - added player join/payment records for host-created Open Play sessions and reused receipt OCR checks for auto-approving valid host-session payments.
- **Uploaded circular Korte DOS logo** - replaced the generated SVG display with the court-provided circular PNG logo and updated public, login, admin, and favicon references.
- **Four-column booking slot grid** - public court-card time slots now stay in a cleaner 4-column layout across desktop and mobile breakpoints.
- **Compact booking fee breakdown** - per-hour booking fees now show the total first, followed by the short formula, for example `₱40.00 (₱10.00/hr × 4 hrs)`.
- **Plain slot status labels** - processing slots now show `Processing...` without an emoji, and booked slots show `Booked` instead of masked names or `TAKEN`.

### Fixed
- **Logo edge cleanup** - the new PNG has transparent corners so the logo appears as a true circle instead of a square image with rounded styling.
- **Restored full public page after label update** - repaired the public `index.html` deployment after a bad redirected verification output briefly replaced the local file.

**Files affected:** `index.html`, `admin.html`, `login.html`, `korte-dos-logo.png`, `korte-dos-logo.svg`

---

## [2026-06-25] - Public Booking Mobile UX & Slot Indicators

### Added
- **All Courts mobile tab** - mobile court tabs now start with `All Courts` so players see every court by default before filtering to Court 1, Court 2, or another specific court.
- **Court-card slot status legend** - each public court card now shows bottom color indicators for Available, Selected, Booked, Processing, Done, and Maintenance states.
- **Done slot indicator** - past/completed time slots now have their own muted silver indicator in the court-card legend.
- **Pickleball loading indicators** - public and admin loading placeholders now use an animated circling pickleball instead of plain text loaders.
- **Fast browser data cache** - Supabase reads now use short-lived in-flight caching for courts, bookings, settings, blocked dates, and Open Play counts to avoid duplicate requests.

### Changed
- **Selected time slot color** - selected public time cards now use the Korte DOS lime green from the logo instead of blue, making the active selection easier to identify.
- **Mobile time-slot grid** - public booking time cards use a 3-column mobile layout for easier reading.
- **Court-card selection behavior** - court cards stay visually neutral while the selected time slot carries the main booking emphasis.
- **Generic spinner styling** - the shared spinner class now renders as a mini pickleball loader for consistency.
- **Public booking data reads** - court-card and slot availability views now request only the needed court/date booking rows instead of repeatedly reading all bookings.
- **Realtime refresh speed** - live booking refreshes now clear cached reads and use a shorter debounce so updates appear faster without sending duplicate requests.
- **Open Play payment trust boundary** - public Open Play signups now save digital payments as pending review, even when OCR can read the receipt, so paid status is set only by trusted admin/server actions.
- **Legacy auth cleanup** - removed browser-local demo credentials from the deprecated `auth.js` shim and replaced the localhost local-data seed password with a per-browser generated value.

### Security
- **Public data minimization** - public pages now read masked booking availability, Open Play counts, and whitelisted display settings instead of full player, receipt, payment, or account rows.
- **Role-based database lockdown** - Supabase RLS now separates system owner, court owner, staff, and anonymous access at the database layer, including billing statements and signed agreements.
- **Safer anonymous booking holds** - anonymous users can only update a fresh reservation hold into pending/cancelled/verifying states and cannot move slots, alter pricing, or mark payments paid.
- **Audit and retention foundation** - sensitive table changes are written to a security audit log, and a retention helper can scrub old receipt/payment metadata.

### DB
- `20260625120000_security_lockdown.sql` - added safe public RPCs for booking slots, Open Play counts, whitelisted settings, and stale hold expiry; replaced permissive public RLS policies with role-aware policies; locked payment internals to service-role writes; added audit and retention helpers.

**Files affected:** `index.html`, `admin.html`, `style.css`, `supabase-config.js`, `auth.js`, `supabase/migrations/20260625120000_security_lockdown.sql`

---

## [2026-06-17] - Open Play Game Manager & Mobile Polish

### Added
- **Open Play Game Manager** - admin can create Open Play game sessions, import paid players, add walk-ins, generate balanced rounds, track live games, and export the manager list to CSV.
- **Winner selection** - completed games can record winners and use results to keep the next court rotation moving.
- **Saved game manager data** - added persistent sessions, player snapshots, and round history for Open Play rotation management.

### Changed
- **Live game cards upgraded** - active court cards now show clearer team/player state and a more compact mobile layout.
- **Mobile Game Manager layout refined** - teams stay side by side on small screens and live game cards use tighter spacing.
- **Queue-style manager flow** - Game Manager layout was adjusted closer to a queue app for faster in-session use.
- **Open Play payment/card spacing tightened** - mobile Open Play payment and card spacing were reduced for a cleaner flow.

### Fixed
- **Walk-in player names preserved** - manually added Game Manager players stay named correctly across manager updates.
- **Automatic court rotation** - selecting a winner now advances the rotation without manual court juggling.
- **Stale mobile booking selection cleared** - mobile booking state no longer carries an outdated slot selection.

### DB
- `20260617_open_play_game_manager.sql` - added `open_play_game_sessions`, `open_play_game_players`, and `open_play_game_rounds` with indexes, update trigger, and authenticated admin RLS policies.

**Files affected:** `admin.html`, `supabase-config.js`, `SETUP_NEW_SUPABASE.sql`, `supabase/migrations/20260617_open_play_game_manager.sql`

---

## [2026-06-16] - Cloudflare Pages Deployment

### Added
- **Cloudflare Pages project** - created `korte-dos` under the Cloudflare account and deployed the static public site.
- **Clean deploy bundle** - staged only public browser assets for Cloudflare Pages, excluding local secrets, dependencies, Supabase functions, and setup scripts.

### Changed
- Added Cloudflare deploy artifacts to `.gitignore` so temporary deploy folders and login output files stay out of source control.

**Live URL:** `https://YOUR-CLOUDFLARE-PAGES-URL.pages.dev`

**Files affected:** `.gitignore`, `CHANGELOG.md`, `package.json`, `package-lock.json`

---

## [2026-06-15] - Receipt Verification, Mobile Admin & Open Play Payment UX

### Added
- **Receipt verification details modal** - admin can now inspect OCR/payment details such as receipt time, amount, reference, receiver, confidence, and rejection reason.
- **Clear receipt rejection reasons** - rejected payments now show specific labels such as receipt before booking or reference already used instead of only "flagged".
- **Customer payment window text** - booking payment step now shows the exact Philippine time payment window before receipt upload.
- **QR zoom support** - payment QR images can be tapped/clicked to open a larger QR preview.
- **Open Play payment guide** - added a compact 4-step guide beside the QR: copy/tap QR, pay due amount, save receipt/reference, then attach receipt.

### Changed
- **Receipt duplicate-image hard rejection removed** - receipt checking now focuses on readable receipt content such as reference number, date/time, amount, receiver, and payment validity.
- **Mobile admin booking cards cleaned up** - mobile admin now uses compact booking cards with expandable payment details instead of crowded table-style rows.
- **Booking payment step simplified** - removed repeated duration/hourly-rate/court-fee/total block from the payment step because the summary is already shown elsewhere.
- **Open Play payment layout polished** - amount due, 50/100 payment controls, receiver details, QR, guide, reference, and receipt upload now use a cleaner mobile-friendly layout.
- **Open Play schedule subtitle shortened** - modal header now uses compact text like `Court Alpha - Jun 20 - 5PM-12AM`.

### Fixed
- **Full-payment-only Open Play layout** - when payment settings require full payment only, the GCash receiver strip now centers correctly with no empty column or off-center divider.
- **Open Play QR/guide balance** - QR and guide now use a 40/60 ratio on mobile so longer guide text fits without crowding.

**Files affected:** `index.html`, `admin.html`, `supabase-config.js`, `supabase/functions/verify-gcash-receipt/index.ts`

---

## [2026-06-15] - Open Play Multi-Court, Local Test Data & Promo Ads

### Added
- **Court-aware Open Play schedule** - admin can now apply Open Play to all courts or selected courts only. The Open Play court picker uses a compact 3-column grid so it stays clean for venues with many courts.
- **Per-court Open Play capacity** - player limits now count separately per court/day instead of sharing one global count across all courts.
- **Open Play reservation court filter** - admin Open Play Reservations list can be filtered by court.
- **Local data mode for testing** - localhost can run against browser-local seeded data with `?localData=1`, including 10 demo courts, without writing to the live Supabase project. `?remoteData=1` switches local browser testing back to live Supabase.
- **Local promo ad assets** - created promotional ad source and rendered PNG using actual Korte DOS booking UI screenshots for marketing to pickleball court owners.

### Changed
- **Public booking availability** now respects the selected Open Play courts, so non-Open-Play courts remain normally bookable.
- **Admin manual booking modal** now respects the same court-specific Open Play rules.
- **Open Play capacity label** changed to "Max Players per Court / Day" to clarify how multi-court sessions are counted.
- **Local data mode isolation** disables realtime subscriptions and external notification calls while testing locally.

### Fixed
- Saved Open Play court selections gracefully fall back to "All courts" when old/stale court IDs no longer exist.
- Open Play time checks in admin now support overnight ranges consistently with the public booking page.

**Files affected:** `admin.html`, `index.html`, `supabase-config.js`, `output/ads/*`

---

## [2026-06-14] — Google AdSense, Full-App Realtime & Weekly Billing Audit

### Added
- **Google AdSense** — site `kortedos.local` connected, verified, and approved ("Ready"). AdSense code snippet added to the `<head>` of `index.html`, `login.html`, and `admin.html` (publisher `ca-pub-YOUR_ADSENSE_ID`)
- **Full-app realtime** — live updates with no manual refresh across the public site and admin dashboard:
  - Public (`index.html`): realtime channel `public-rt` now subscribes to `bookings`, `courts`, `settings`, `blocked_dates`, and `open_play_registrations` — maintenance, blocked dates, open play, and rate changes all appear live (debounced via `refreshLiveViews()`)
  - Admin (`admin.html`): new `startAdminRealtime()` channel `admin-rt` subscribes to all 7 tables and re-renders the **current** section on change. `goto()` now tracks `_curSection`; guards skip re-render while a form field is focused or a modal is open
- **Billing audit trail** — each weekly statement now records the exact booking refs it billed (`weekly_fees.billed_refs`), and each booking is stamped with `billed_at` + `weekly_fee_id` so a booking is billed **exactly once**
- **Weekly remittance terms** in the court-owner agreement (now **Version 2**, forces re-sign): Section 3 renamed "Platform Booking Fee & Weekly Remittance" — defines the billable event (confirmed booking), customer-collected fee, weekly Mon–Sun statement, 5-day GCash due date with proof, and non-payment → suspension

### Changed
- **Platform fee is now a fixed constant** `PLATFORM_FEE_PER_BOOKING = 15` in `admin.html` — permanent ₱15.00 per confirmed booking that never changes. `generateWeeklyStatement()` no longer reads `settings.maintenance_fee` (that setting belongs to the separate monthly Maintenance report)
- **Weekly statement generation is now idempotent** — regenerating a week updates the existing statement (one per owner/week) instead of creating a duplicate, refuses to regenerate a paid statement, and stamps the billed bookings

### Security
- Admin realtime re-render is suppressed while the user is editing a form field or has a modal open — prevents clobbering in-progress input

### DB
- `20260614_billing_audit.sql` — added `bookings.billed_at` (timestamptz), `bookings.weekly_fee_id` (uuid), `weekly_fees.billed_refs` (jsonb); indexes `idx_bookings_billed_at`, `idx_bookings_weekly_fee_id`. Applied to live database
- All 7 tables added to the `supabase_realtime` publication with `replica identity full`: `accounts`, `blocked_dates`, `bookings`, `courts`, `open_play_registrations`, `settings`, `weekly_fees`

**Files affected:** `index.html`, `admin.html`, `login.html`, `supabase-config.js`, `supabase/migrations/20260614_billing_audit.sql`

---

## [2026-06-12] — Date Picker Label & Alignment

### Added
- **"SELECT DATE" label** above the date input in the court card times header — small uppercase muted text so players notice the date is changeable

### Fixed
- `display: none` leftover from an earlier experiment was hiding the date picker — removed to restore it
- `align-items: flex-start` on `.cc-times-head` caused uneven vertical spacing when the label was added — changed to `align-items: center` so the left block (title + subtitle) and right block (SELECT DATE + input) are symmetrically centered

**Files affected:** `index.html`

---

## [2026-06-12] — Mobile UX, Slot Colors & Past-Date Booking Fix

### Fixed
- **Past date booking** — Selecting a past date (e.g. Jun 11 when today is Jun 12) now marks all slots as "Past" and blocks booking. `toggleCardSlot()` also guards against past-date calls with a toast error
- `isPastDate_` flag added to `renderCourtsGrid()` slot renderer; availability badge now uses `curHour_badge = 999` for past dates (shows 0 available)

### Changed
- **Slot color redesign** — New dark navy + blue palette matching the logo/brand theme:
  - Available: `#0d1b2e` bg + blue-tint border (`rgba(37,99,235,.4)`), price in `#60a5fa`
  - Selected: Solid `#1d4ed8` blue fill + white text + blue glow ring — fully solid, no ambiguity
  - Booked/Taken: `#1c0a0a` dark red bg + red strikethrough time + masked name in red
  - Past: 38% opacity ghost — clearly unclickable
  - Hover transitions now use `@media (hover: hover)` — no stuck hover states on touch devices
  - Removed `scale()` and `translateY()` transforms on selected/hover — eliminates layout jank on mobile

**Files affected:** `index.html`

---

## [2026-06-12] — Mobile-Friendly Admin Dashboard

### Added
- **Sidebar backdrop overlay** — `#sidebarOverlay` div with dark semi-transparent background; tapping it closes the sidebar on mobile
- `toggleSidebar()` JS function — replaces inline `onclick` on burger button; syncs sidebar and overlay open/close state
- `.sidebar-overlay` CSS class with `backdrop-filter: blur(2px)`

### Changed
- **Responsive CSS overhaul** — replaced scattered media queries with consolidated breakpoints:
  - `≤900px`: sidebar fixed overlay, burger visible, `topbar` padding reduced to `14px 16px 0`
  - `≤700px`: `.toolbar` stacks vertically; nav badge hidden; Sign Out becomes ⏻ icon; reports period filter stacks; sidebar gets `box-shadow`
  - `≤480px`: modal becomes **bottom sheet** (slides up, `border-radius: 20px 20px 0 0`); modal footer buttons stack vertically
- Sidebar `open` state now includes `box-shadow: 4px 0 24px rgba(0,0,0,0.3)`
- `.role-bdg` gets `white-space: nowrap; flex-shrink: 0` — prevents "SYSTEM OWNER" from wrapping to two lines
- Sign Out button: text wrapped in `.sign-out-text` (hidden ≤700px) + `.sign-out-icon` ⏻ (shown ≤700px)
- Nav actions gap reduced to `6px` on mobile; `.btn-d` reduced to `8px 10px` padding on mobile
- `goto()` now also removes `.show` from `#sidebarOverlay` when navigating

**Files affected:** `admin.html`

---

## [2026-06-12] — Splash Screen Bottom Label Fix

### Fixed
- `.sp-bottom` location label was positioned at bottom-left instead of bottom-center
- Added `left: 50%; transform: translateX(-50%); white-space: nowrap` to center it horizontally

**Files affected:** `index.html`

---

## [2026-06-12] — Staff Login Link in Footer + Platform Fee Panel

### Added
- **Staff Login link** added to footer Support section in `index.html` — styled with muted color + separator line above it for subtle admin access
- **Platform Fee panel** in admin Payments section (`data-perm="owner_only"`) — System Owner configures per-hour or flat booking fee; labeled "SYSTEM OWNER" badge

### Changed
- Platform fee / developer rate moved from Courts section → Payments section; only visible to `owner` role

**Files affected:** `index.html`, `admin.html`

---

## [2026-06-13] — Slot Locking, Receipt Validation & Ghost Booking Fixes

### Added
- **Slot reservation on "Book Now"** — clicking Book Now immediately INSERTs a slim `verifying` booking (`status='verifying'`) before the form opens, so no other player can claim the same slot during the 15-minute fill-in window. If the slot is already taken, a toast blocks entry instead of letting two users race to the same DB insert.
- **15-minute countdown timer** (`#slotCountdown` banner) inside the booking modal — turns red in the last 60 seconds. On expiry the reservation is auto-cancelled server-side and the modal closes.
- **Yellow "⏳ Processing…" slot state** — `verifying` bookings render as animated yellow slots so other users immediately see a slot is being held. Slots held longer than 15 minutes automatically render as available (render-time expiry, no write needed).
- **`isHeldVerifying()` / `bookingHoldsSlot()` helpers** — centralise the reservation-window check so both the card grid and date-picker grid always agree on which slots are held vs free.
- **`expireStaleVerifyingBookings()`** called on DOMContentLoaded — cancels any `verifying` bookings older than 15 minutes in the DB on page load.
- **Receipt upload made mandatory** for GCash / GoTyme / PNB payments — the upload zone flashes red and scrolls into view if the user tries to submit without a file.
- **Cloudflare Pages deployment** — project connected to `your-github-account/your-court-booking-site` GitHub repo; auto-deploys to `your-site.pages.dev` on every push to `main`.

### Fixed
- **Ghost bookings / stuck "Processing…" slots** — root cause was a DB constraint: `bookings_payment_status_check` did not allow `'rejected'`, so every rejection UPDATE rolled back and the booking stayed `status='verifying'` forever. Fixed by adding `'rejected'` to the allowed values.
- **Edge function UPDATE silently failing for DUPLICATE_IMAGE/DUPLICATE_REF rejections** — the single large UPDATE wrote 10 fields atomically; any transient failure on one receipt_* metadata column rolled back the entire UPDATE including the critical `status='cancelled'`. Refactored to **two-pass UPDATE**: Pass 1 writes only `status` + `payment_status` (slot-gating fields) with `.select()` RETURNING to verify it landed; Pass 2 writes receipt_* metadata. A last-resort fallback issues a minimal `SET status='cancelled'` if Pass 1 fails, so the slot is freed no matter what.
- **`renderCourts()` not refreshing the active date-picker grid after rejection** — `renderCourts()` only refreshes the "today" card grid. After OCR rejection the code now also calls `onCardDate(courtId, date)` to free the slot in whichever date was selected at submit time.
- **`prevent_double_booking()` DB trigger blocking new reservations on expired holds** — trigger was updated to ignore `verifying` rows older than 15 minutes (`AND NOT (b.status='verifying' AND b.created_at < now() - interval '15 minutes')`), so an abandoned hold can no longer block a new booking at the DB level even if cleanup writes never ran.
- **30-second submit cooldown resetting after validation failures** — validation errors no longer consume the cooldown timer; only actual submission attempts count.
- **`updateBooking()` missing field mappings** — added `contactNumber`, `email`, `total`, `paymentMethod` to the mapper so slot-reservation-to-booking upgrades carry all customer fields correctly.

### Changed
- **`submitBooking()` UPDATE flow** — instead of a fresh INSERT, re-uses the reservation ref from `proceedToBook()` and UPDATEs the existing `verifying` row with full customer details, avoiding a second slot-conflict check and ensuring the reservation holds atomically through checkout.
- **Rejection message copy** — changed from "your booking is on hold" to "your booking has been cancelled — please make a new booking and upload a valid GCash receipt."
- **`expireStaleVerifyingBookings()` cutoff** aligned to `RESERVATION_MINUTES` (15 min) instead of the previous hardcoded 10 min.
- **Edge function response** now includes `warning` / `metadataWarning` fields when DB updates fail, making errors observable client-side instead of silently swallowed.

### DB
- `bookings_payment_status_check` constraint updated to include `'rejected'`
- `prevent_double_booking()` trigger updated to be time-aware (ignores expired `verifying` rows)
- Migration: `supabase/migrations/20260613_verifying_status.sql` — adds `'verifying'` to `bookings_status_check`

### Security
- Receipt upload required server-side (edge function always runs OCR) — client cannot skip verification by omitting the file
- Duplicate image / reference detection fires before OCR cost is incurred (hash check short-circuits)
- All rejection paths free the slot server-side regardless of client state (two-pass UPDATE + fallback)

**Files affected:** `index.html`, `supabase-config.js`, `supabase/functions/verify-gcash-receipt/index.ts`, `supabase/migrations/20260613_verifying_status.sql`

---



### Added
- **`verify-gcash-receipt` Edge Function** — server-side receipt image verification before a booking is confirmed
- **OCR.space integration** (`https://api.ocr.space/parse/image`, `OCREngine=2`) as primary OCR provider; Google Vision API was attempted but rejected (billing disabled on GCP project `consummate-mark-499309-c7`, returns `403 BILLING_DISABLED`)
- `runOCR(visionKey, ocrSpaceKey, base64, contentType)` helper — tries Vision API first, falls back to OCR.space automatically
- `OCRSPACE_API_KEY` secret set in Supabase (value kept out of repository)
- **Hard flag `IMAGE_UNREADABLE`** — no OCR text extracted (blank image, random photo, non-receipt) → automatically rejected; prevents submitting arbitrary images to bypass payment gate
- **Soft flag `OCR_UNAVAILABLE`** — OCR service itself unreachable → routes to manual review instead of hard reject
- **Decision routing**:
  - Any hard flag → `rejected`
  - Any soft flag → `manual_review`
  - Clean (ref match, amount match, correct merchant) → `auto_approved`: sets `bookings.status = 'confirmed'` and `payment_status = 'paid'` or `'downpayment_paid'`
- Migration: `supabase/migrations/20260613_receipt_verification.sql`

### Security
- Reference number cross-checked against booking record server-side — client cannot influence the comparison
- Receipt reuse prevented: each reference number is validated as unique per booking
- All verification decisions (approved / manual_review / rejected) stored with flag list for audit trail

### Verified
- End-to-end tested against live Edge Function:
  - Real receipt → `auto_approved` + `status=confirmed` ✓
  - Random image → `rejected (IMAGE_UNREADABLE)` ✓
  - Wrong-ref receipt → `rejected (REF_MISMATCH)` ✓

**Files affected:** `supabase/functions/verify-gcash-receipt/index.ts`, `supabase/migrations/20260613_receipt_verification.sql`

---

## [2026-06-15] — 3-Tier Role-Based Access Control

### Added
- New 3-tier role system replacing old 2-role model (`developer/manager`):
  - **System Owner** (`owner`) — full access: all sections + account management
  - **Court Owner** (`court_owner`) — operations & settings, no account management
  - **Court Staff** (`staff`) — front-desk only: bookings, payments, open play
- Permission matrix defined in `supabase-config.js → window.Auth.ROLE_PERMISSIONS`
- `Auth.can(action, role)` and `Auth.permissionsFor(role)` helpers for checking permissions
- Role selector dropdown in the Add/Edit Account modal
- `applyRoleVisibility(role)` function in `admin.html` — hides sidebar nav items and buttons via `data-perm` attributes
- Navigation guard in `goto()` — prevents accessing sections without permission
- 3 default accounts created in Supabase: `sysowner`, `courtowner`, `courtstaff`
- Migration file: `supabase/migrations/20260615_three_tier_roles.sql`

### Changed
- `admin.html`: sidebar nav items now carry `data-perm` attributes; role badge updated for 3 roles; booking delete guard uses `Auth.can('booking_delete')` instead of `isDev` check; fallback session role changed from `admin` → `staff` (least-privilege)
- `supabase-config.js`: `window.Auth` extended with role model, `ROLES`, `ROLE_LABELS`, `ROLE_PERMISSIONS`, `can()`, `permissionsFor()`, `hasRole()`; account `add()` default role changed from `manager` → `staff`; login fallback role changed from `admin` → `staff`
- `auth.js`: updated DEFAULT_ACCOUNTS to use `owner` role; `hasRole()` now checks `owner` for full access; `addManager()` accepts role parameter
- `create-accounts.js`: updated to 3 accounts (`owner`, `court_owner`, `staff`) with new emails
- `SETUP_NEW_SUPABASE.sql`: accounts table default role `manager` → `staff`, CHECK constraint updated

### DB
- Dropped old `accounts_role_check` constraint (`developer/admin/manager`)
- Remapped existing rows: `developer→owner`, `admin→court_owner`, `manager→staff`
- Added new `accounts_role_check` constraint: `('owner','court_owner','staff')`

**Files affected:** `admin.html`, `supabase-config.js`, `auth.js`, `create-accounts.js`, `SETUP_NEW_SUPABASE.sql`, `supabase/migrations/20260615_three_tier_roles.sql`, `CHANGELOG.md`

---

## [2026-06-12] — Rebrand + Color Theme Update

### Changed
- Renamed all instances of the legacy venue branding to "Korte DOS" across all pages
- Updated color theme to match Korte DOS logo: dark navy background + vivid blue accent
  - Primary: `#2563eb`, Dark: `#1848c8`, Glow: `rgba(37,99,235,.25)`
  - Background: `#0c1220`, Card: `#111b2d`, Border: `#1e3252`, Input: `#0e1828`
  - Admin light mode green → blue: `#2563eb / #1848c8`, bg `#dbeafe`
  - Admin dark mode green → blue: `#3b82f6 / #2563eb`, bg `#0d1f4a`
  - Login page hardcoded rgba green values updated to blue equivalents
- Navbar background changed from greenish `rgba(13,26,13,.95)` to navy `rgba(12,18,32,.95)`

**Files affected:** `index.html`, `admin.html`, `login.html`, `CHANGELOG.md`

---

## [2026-06-12] — Session: Initial Changelog Created

### Project State Snapshot (as of this date)
This is the baseline snapshot of the project when the changelog was introduced.

#### Pages
- `index.html` — Main public booking page (Korte DOS branding, dark/light mode, court booking form)
- `admin.html` — Admin dashboard with analytics charts (`chart.min.js`), booking management, dark/light theme
- `login.html` — Admin login page with Supabase auth

#### Scripts
- `script.js` — Main booking logic (form submission, slot availability, payment flow)
- `admin.js` — Admin dashboard logic (booking list, status updates, filters, charts)
- `auth.js` — Authentication helpers (session check, redirect guards)
- `supabase-config.js` — Supabase client initialization + global `window._supabase` + JSON/error helpers
- `create-accounts.js` — Utility for creating admin accounts
- `setup-db.js` — One-time DB setup utility

#### Styling
- `style.css` — Shared global styles

#### Supabase Edge Functions
- `create-payment-session` — Creates a secure GCash/PayMongo payment session server-side
- `payment-webhook` — Receives payment provider callbacks and updates booking payment status
- `send-confirmation-email` — Sends booking confirmation email to customer
- `send-reschedule-email` — Sends reschedule notification email
- `send-telegram-notification` — Sends Telegram alert to admin on new booking

#### Database Migrations (applied)
- `001_prevent_double_booking.sql` — Prevents overlapping bookings on the same court/time slot
- `002_enable_rls.sql` — Enables Row Level Security on all tables
- `20260227_payment_security.sql` — Adds `payment_sessions` table + payment columns on `bookings`
- `20260309_fix_payment_status_constraint.sql` — Fixes payment status check constraint
- `20260604_open_play_payment.sql` — Adds open play payment support

#### Docs
- `PAYMENT_SETUP.md` — Step-by-step guide for GCash/PayMongo payment integration
- `SETUP_NEW_SUPABASE.sql` — Full SQL script to bootstrap a fresh Supabase project

#### Stack
- Frontend: Vanilla HTML/CSS/JS (no build step)
- Backend: Supabase (Postgres + Auth + Edge Functions)
- Payment: PayMongo (GCash)
- Notifications: Telegram Bot + Email
- Local dev: `npx serve . -l 3000`

---

<!-- TEMPLATE — copy this block when making changes:

## [YYYY-MM-DD] — Brief title

### Added
- 

### Changed
- 

### Fixed
- 

### Removed
- 

**Files affected:** `file1.js`, `file2.html`

-->
# 2026-07-14 — System Owner Void & Delete

- Added an owner-only atomic action for deleting test or erroneous booking groups.
- Unremitted booking-fee items are released and excluded from future remittance totals.
- Voided bookings remain in Deleted Bookings as final, non-restorable audit records with the reason, actor, timestamp, and voided fee.
- Submitted, partially settled, settled, and paid legacy fees remain protected from deletion.
