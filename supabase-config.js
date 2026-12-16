// =============================================
// SUPABASE CONFIGURATION
// Replace these with your actual project credentials.
// Find them at: Supabase Dashboard → Project Settings → API
// =============================================
const SUPABASE_URL = 'https://zcuufcpkgidmaanxjufo.supabase.co';
const SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InpjdXVmY3BrZ2lkbWFhbnhqdWZvIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODIzNjYyODMsImV4cCI6MjA5Nzk0MjI4M30.c_H2mUkyoc8xlA3BONq11t6HwvfaSZbXcs_smTKp2_o';

const PB_REQUEST_TIMEOUT_MS = 45000;
const PB_RECEIPT_TIMEOUT_MS = 90000;
// Booking-related Telegram alerts are intentionally disabled. Keeping this
// decision in the shared client prevents every current UI call site from
// invoking an Edge Function (and creating automatic gateway/invocation logs)
// without changing any booking or payment state.
const PB_TELEGRAM_BOOKING_NOTIFICATIONS_ENABLED = false;
const _pbLocalStagedReceipts = new Map();

function normalizeOpenPlaySkillLevel(value, fallback = 1) {
  const level = Number(value);
  return Number.isInteger(level) && level >= 1 && level <= 6 ? level : fallback;
}

function openPlayPerformanceSeed(skillLevel) {
  if (window.PBOpenPlayRating?.seedRating) {
    return window.PBOpenPlayRating.seedRating(skillLevel);
  }
  return 1000 + (normalizeOpenPlaySkillLevel(skillLevel) - 1) * 100;
}

function normalizeOpenPlayRankingMode(value) {
  if (window.PBOpenPlayRating?.normalizeRankingMode) {
    return window.PBOpenPlayRating.normalizeRankingMode(value);
  }
  if (value === 'competitive') return 'competitive';
  return value === 'win_percentage' ? 'win_percentage' : 'performance';
}

// Some mobile networks drop most direct connections to supabase.co while this
// site stays reachable, so production requests travel through our own domain
// (see relayToSupabase in _worker.js). Other hosts keep using Supabase directly.
const PB_SUPABASE_RELAY = ['kortedoscdo.club', 'www.kortedoscdo.club'].includes(location.hostname)
  ? `${location.origin}/supabase`
  : '';

function _pbRelayUrl(url) {
  const target = String(url || '');
  return PB_SUPABASE_RELAY && target.startsWith(`${SUPABASE_URL}/`)
    ? PB_SUPABASE_RELAY + target.slice(SUPABASE_URL.length)
    : target;
}

async function _pbFetch(input, init = {}) {
  const direct = String(input);
  const relayed = _pbRelayUrl(direct);
  if (relayed === direct) return fetch(input, init);
  try {
    return await fetch(relayed, init);
  } catch (error) {
    // Only reads are safe to repeat: a write may already have been saved.
    const method = String(init.method || 'GET').toUpperCase();
    if (init.signal?.aborted || !['GET', 'HEAD'].includes(method)) throw error;
    return fetch(direct, init);
  }
}

async function _pbFetchWithTimeout(input, init = {}, timeoutMs = PB_REQUEST_TIMEOUT_MS) {
  const supportsAbort = typeof AbortController === 'function';
  const controller = supportsAbort && !init.signal ? new AbortController() : null;
  let timer = null;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      controller?.abort();
      reject(new Error('The request timed out. Please check your connection and try again.'));
    }, timeoutMs);
  });
  try {
    return await Promise.race([
      _pbFetch(input, controller ? { ...init, signal: controller.signal } : init),
      timeout,
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

// Initialize Supabase client (uses UMD global loaded from CDN). A bounded
// fetch prevents embedded browsers from leaving the booking button hanging.
const _sb = supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
  global: { fetch: (input, init) => _pbFetchWithTimeout(input, init) },
});

// Public customer booking writes must always use the anon database role.
// Keeping this client session-free prevents an admin/host login stored on the
// same origin from changing the role used by the public booking flow.
const _publicBookingSb = supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
  global: { fetch: (input, init) => _pbFetchWithTimeout(input, init) },
  auth: {
    persistSession: false,
    autoRefreshToken: false,
    detectSessionInUrl: false,
    storageKey: 'pb_public_booking_anon',
  },
});

function isPublicCustomerBookingWrite(payload) {
  return payload?.createdVia === 'customer' && payload?.hostBooking !== true;
}

function isHostBookingHoldWrite(payload) {
  return payload?.createdVia === 'host' && payload?.hostBooking === true;
}

function isBookingHoldWrite(payload) {
  return isPublicCustomerBookingWrite(payload) || isHostBookingHoldWrite(payload);
}

function bookingMutationClient(payload, options = {}) {
  return options.asPublicCustomer === true || isPublicCustomerBookingWrite(payload)
    ? _publicBookingSb
    : _sb;
}

function shouldDatabaseSetBookingCreatedAt(booking) {
  return isBookingHoldWrite(booking);
}

// Expose globally so HTML pages can use real-time subscriptions
window._supabase = _sb;

const PB_IS_LOCAL_HOST = ['localhost', '127.0.0.1', '::1'].includes(location.hostname);
const PB_DATA_MODE_KEY = 'pb_data_mode';

// Recovery guard: the Backyard Pickle preview was briefly served from the
// Korte domain and could leave its browser-only demo database behind. Korte
// must always use its dedicated Supabase data in production.
const PB_IS_KORTE_PRODUCTION = ['kortedoscdo.club', 'www.kortedoscdo.club']
  .includes(location.hostname.toLowerCase());

if (PB_IS_KORTE_PRODUCTION) {
  try {
    localStorage.removeItem('backyard_pickle_data_mode');
    localStorage.removeItem('backyard_pickle_local_db_v1');
  } catch (_) {
    // Storage can be unavailable in strict privacy modes; remote data still wins.
  }
}

if (PB_IS_LOCAL_HOST) {
  const params = new URLSearchParams(location.search);
  if (['1', 'true', 'local'].includes((params.get('localData') || '').toLowerCase())) {
    localStorage.setItem(PB_DATA_MODE_KEY, 'local');
  }
  if (['1', 'true', 'remote'].includes((params.get('remoteData') || '').toLowerCase())) {
    localStorage.removeItem(PB_DATA_MODE_KEY);
  }
}

window.PB_USE_LOCAL_DATA = !PB_IS_KORTE_PRODUCTION &&
  PB_IS_LOCAL_HOST &&
  localStorage.getItem(PB_DATA_MODE_KEY) === 'local';

// Cloudflare Pages canonicalizes HTML pages to extensionless routes (for
// example, /admin.html becomes /admin). Treat both forms as the same trusted
// application surface; Supabase Auth and RLS still decide which rows the user
// may read.
const PB_PRIVATE_DATA_SURFACE = /^\/(?:admin|signature-view)(?:\.html)?\/?$/i.test(location.pathname);

const PB_FAST_CACHE_MS = {
  courts: 60000,
  settings: 30000,
  blockedDates: 30000,
  bookings: 3500,
  bookingHistory: 30000,
  openPlay: 3500,
  demandSlotOffers: 3500,
  demandFeaturedOffers: 3500,
  featuredCourtHour: 3500,
};
const PB_PUBLIC_OFFER_TIMEOUT_MS = 1500;
const _pbPublicOfferRequests = new Map();
const _pbPublicOfferEpochs = new Map();

function _pbSharedPublicOfferRequest(key, loader, needed = () => true) {
  if (!needed()) return Promise.resolve(null);
  const epoch = _pbPublicOfferEpochs.get(key) || 0;
  const existing = _pbPublicOfferRequests.get(key);
  if (existing) {
    if (existing.epoch === epoch) return existing.promise;
    // A forced validation after a timeout cannot reuse a snapshot requested
    // before invalidation. Wait for that transport, then share one fresh read.
    return existing.promise.then(() => _pbSharedPublicOfferRequest(key, loader, needed));
  }
  // The optional UI gives up after 1.5 seconds, but the bounded transport may
  // still be active. Cache invalidation/force must not start an overlapping RPC.
  const request = Promise.resolve().then(loader).catch(() => null).finally(() => {
    if (_pbPublicOfferRequests.get(key)?.promise === request) _pbPublicOfferRequests.delete(key);
  });
  _pbPublicOfferRequests.set(key, { epoch, promise: request });
  return request;
}
const PB_FEATURED_COURT_SESSION_KEY = 'pb_featured_court_session_v1';
const _pbFastCache = new Map();
const PB_RECEIPT_URL_CACHE_MS = 4 * 60 * 1000;
const _pbReceiptUrlCache = new Map();

function _pbClone(value) {
  if (value == null) return value;
  try {
    if (typeof structuredClone === 'function') return structuredClone(value);
  } catch(_) {}
  try { return JSON.parse(JSON.stringify(value)); } catch(_) { return value; }
}

function _pbCacheKey(scope, params = {}) {
  const suffix = Object.entries(params || {})
    .filter(([, value]) => value !== undefined && value !== null && value !== '')
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => `${key}=${Array.isArray(value) ? value.join(',') : String(value)}`)
    .join('&');
  return suffix ? `${scope}:${suffix}` : scope;
}

async function _pbCached(scope, params, ttlMs, loader) {
  const key = _pbCacheKey(scope, params);
  const hit = _pbFastCache.get(key);
  const now = Date.now();
  if (hit?.promise) return _pbClone(await hit.promise);
  if (hit && now - hit.at < ttlMs) return _pbClone(hit.value);

  const promise = Promise.resolve()
    .then(loader)
    .then(value => {
      // A live update or a newer request may invalidate this read in flight.
      // Never let its late response replace the new snapshot.
      if (_pbFastCache.get(key)?.promise === promise) {
        _pbFastCache.set(key, { at: Date.now(), value });
      }
      return value;
    })
    .catch(err => {
      if (_pbFastCache.get(key)?.promise === promise) _pbFastCache.delete(key);
      throw err;
    });
  _pbFastCache.set(key, { at: now, promise });
  return _pbClone(await promise);
}

function _pbClearFastCache(scopes = []) {
  const list = Array.isArray(scopes) ? scopes.filter(Boolean) : [scopes].filter(Boolean);
  const allScopes = list.length === 0;
  if (list.some(scope => [
    'courts',
    'bookings',
    'publicBookingSlots',
    'blockedDates',
    'settings',
    'publicDemandCampaignSlotOffers',
    'publicDemandCampaignFeaturedOffers',
  ].includes(scope)) && !list.includes('publicFeaturedCourtHour')) {
    list.push('publicFeaturedCourtHour');
  }
  for (const scope of ['publicDemandCampaignFeaturedOffers', 'publicFeaturedCourtHour']) {
    if (allScopes || list.includes(scope)) _pbPublicOfferEpochs.set(scope, (_pbPublicOfferEpochs.get(scope) || 0) + 1);
  }
  if (allScopes) { _pbFastCache.clear(); return; }
  for (const key of [..._pbFastCache.keys()]) {
    if (list.some(scope => key === scope || key.startsWith(`${scope}:`))) _pbFastCache.delete(key);
  }
}

async function _pbHasAuthSession() {
  try {
    const { data } = await _sb.auth.getSession();
    return !!data?.session?.access_token;
  } catch(_) {
    return false;
  }
}

async function _pbCanReadPrivateData() {
  return PB_PRIVATE_DATA_SURFACE && await _pbHasAuthSession();
}

async function _pbRestHeaders(extra = {}) {
  const { data } = await _sb.auth.getSession();
  const accessToken = data?.session?.access_token || SUPABASE_ANON_KEY;
  return {
    apikey: SUPABASE_ANON_KEY,
    Authorization: `Bearer ${accessToken}`,
    ...extra,
  };
}

function _safeJsonParse(v) {
  try { return JSON.parse(v); } catch(_) { return null; }
}

function _pbFileToDataUrl(file) {
  return new Promise((resolve, reject) => {
    if (!file) { reject(new Error('Receipt screenshot is required.')); return; }
    if (typeof FileReader !== 'function') { reject(new Error('This browser cannot read the selected receipt.')); return; }
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error || new Error('Could not read the selected receipt.'));
    reader.readAsDataURL(file);
  });
}

async function _pbPrepareReceiptImage(file) {
  if (!file) throw new Error('Receipt screenshot is required.');
  const rawType = String(file.type || '').toLowerCase();
  const type = rawType === 'image/jpg' ? 'image/jpeg' : rawType;
  const directlySupported = ['image/jpeg', 'image/png', 'image/webp'].includes(type);
  const targetBytes = 1250 * 1024;

  // Small normal screenshots should stay byte-for-byte unchanged. Normalize
  // the non-standard image/jpg MIME label because Storage expects image/jpeg.
  if (file.size <= targetBytes && directlySupported) {
    if (rawType === type) return file;
    try { return file.slice(0, file.size, type); } catch (_) { return file; }
  }

  // Reduce large phone screenshots before crossing a fragile embedded-browser
  // bridge. If the WebView cannot decode/canvas the image, retain the original
  // and let the multipart/Base64 transport fallback handle it.
  if (typeof document === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return file;
  let objectUrl = '';
  try {
    objectUrl = URL.createObjectURL(file);
    const img = await new Promise((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('The selected receipt image could not be decoded.'));
      el.src = objectUrl;
    });
    const maxDimension = 1800;
    const scale = Math.min(1, maxDimension / Math.max(img.naturalWidth || img.width, img.naturalHeight || img.height));
    const width = Math.max(1, Math.round((img.naturalWidth || img.width) * scale));
    const height = Math.max(1, Math.round((img.naturalHeight || img.height) * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return file;
    ctx.drawImage(img, 0, 0, width, height);
    const encode = quality => new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
    let encoded = await encode(0.84);
    if (encoded?.size > targetBytes) encoded = await encode(0.72);
    return encoded?.size ? encoded : file;
  } catch (_) {
    return file;
  } finally {
    if (objectUrl) URL.revokeObjectURL(objectUrl);
  }
}

async function _pbVerifyReceiptBase64Fallback(fnUrl, payload, imageFile) {
  const imageBase64 = await _pbFileToDataUrl(imageFile);
  const fallbackPayload = {
    action: String(payload?.action || 'verify'),
    bookingRef: String(payload?.bookingRef || ''),
    provider: String(payload?.provider || 'gcash'),
    contentType: imageFile?.type || payload?.contentType || 'image/jpeg',
    imageBase64,
    ...(payload?.bookingData ? { bookingData: payload.bookingData } : {}),
  };
  const res = await _pbFetchWithTimeout(fnUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'apikey': SUPABASE_ANON_KEY,
      'Authorization': `Bearer ${SUPABASE_ANON_KEY}`,
    },
    body: JSON.stringify(fallbackPayload),
  }, PB_RECEIPT_TIMEOUT_MS);
  const txt = await res.text();
  const json = _safeJsonParse(txt);
  if (!res.ok) throw new Error(json?.error || txt || `HTTP ${res.status}`);
  if (!json) throw new Error('Receipt verification returned an invalid response.');
  return json;
}

function _extractFnError(err, fallback = 'Edge Function request failed') {
  if (!err) return fallback;
  if (typeof err === 'string') return err;
  if (err.message) return String(err.message);
  if (err.error_description) return String(err.error_description);
  if (err.error) return String(err.error);
  if (err.context) {
    const parsed = _safeJsonParse(err.context);
    if (parsed?.error) return String(parsed.error);
    if (typeof err.context === 'string') return err.context;
  }
  try { return JSON.stringify(err); } catch(_) { return fallback; }
}

async function _invokePaymentSessionFallback(payload) {
  const fnUrl = `${SUPABASE_URL.replace(/\/+$/, '')}/functions/v1/create-payment-session`;
  const sess = await _sb.auth.getSession();
  const accessToken = sess?.data?.session?.access_token || '';
  const authHeader = accessToken ? `Bearer ${accessToken}` : `Bearer ${SUPABASE_ANON_KEY}`;

  let res;
  try {
    res = await _pbFetch(fnUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'apikey': SUPABASE_ANON_KEY,
        'Authorization': authHeader,
      },
      body: JSON.stringify(payload),
    });
  } catch (networkErr) {
    throw new Error(`Cannot reach Edge Function endpoint (${fnUrl}). ${_extractFnError(networkErr, 'Network error')}`);
  }

  const txt = await res.text();
  const json = _safeJsonParse(txt);
  if (!res.ok) {
    const reason = json?.error || txt || `HTTP ${res.status}`;
    throw new Error(`Edge Function HTTP ${res.status}: ${reason}`);
  }
  if (!json || json.ok !== true || !json.checkoutUrl) {
    throw new Error(`Invalid Edge Function response: ${txt || 'empty body'}`);
  }
  return json;
}

async function _invokeEdgeFunction(name, payload = {}, { allowFailure = false, preferDirect = false } = {}) {
  let data = null;
  let error = null;
  if (!preferDirect) {
    try {
      ({ data, error } = await _sb.functions.invoke(name, { body: payload }));
    } catch (invokeErr) {
      error = invokeErr;
    }
    if (!error && data) return data;
  }

  const fnUrl = `${SUPABASE_URL.replace(/\/+$/, '')}/functions/v1/${name}`;
  const sess = await _sb.auth.getSession();
  const accessToken = sess?.data?.session?.access_token || '';
  const authHeader = accessToken ? `Bearer ${accessToken}` : `Bearer ${SUPABASE_ANON_KEY}`;

  try {
    const res = await _pbFetch(fnUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'apikey': SUPABASE_ANON_KEY,
        'Authorization': authHeader,
      },
      body: JSON.stringify(payload),
    });
    const txt = await res.text();
    const json = _safeJsonParse(txt) || {};
    if (!res.ok) throw new Error(json.error || txt || `HTTP ${res.status}`);
    return json;
  } catch (fallbackErr) {
    const fallbackReason = _extractFnError(fallbackErr, 'Fallback call failed');
    const reason = error ? `${_extractFnError(error, 'Function invoke failed')}. ${fallbackReason}` : fallbackReason;
    if (allowFailure) return { ok: false, error: reason };
    throw new Error(reason);
  }
}

async function _authRestHeaders(extra = {}) {
  const sess = await _sb.auth.getSession();
  const accessToken = sess?.data?.session?.access_token || '';
  return {
    apikey: SUPABASE_ANON_KEY,
    Authorization: `Bearer ${accessToken || SUPABASE_ANON_KEY}`,
    ...extra,
  };
}

function _bookingEmailPayload(b) {
  const items = Array.isArray(b.items) && b.items.length
    ? b.items
    : Array.isArray(b.groupItems) && b.groupItems.length
      ? b.groupItems
      : [];
  return {
    bookingRef: b.displayRef || b.ref,
    email: b.email,
    fullName: b.fullName,
    courtName: b.courtName,
    date: b.date,
    startTime: b.startTime,
    endTime: b.endTime,
    duration: b.duration,
    total: b.total,
    downpayment: b.paymentStatus === 'paid' ? Number(b.total || 0) : (b.downpayment || Math.round((b.total || 0) * 0.5)),
    hostBooking: !!b.hostBooking,
    balanceDueAt: b.balanceDueAt || null,
    remainingBalance: b.paymentStatus === 'paid' ? 0 : Math.max(0, Number(b.total || 0) - Number(b.downpayment || 0)),
    contactNumber: b.contactNumber,
    bookingItems: items.map(item => ({
      courtName: item.courtName,
      date: item.date,
      startTime: item.startTime,
      endTime: item.endTime,
      duration: item.duration,
      total: item.total,
      downpayment: item.downpayment,
    })),
  };
}

function _telegramBookingPayload(b, extras = {}) {
  return {
    bookingRef: b.ref,
    fullName: b.fullName,
    contactNumber: b.contactNumber,
    courtName: b.courtName,
    date: b.date,
    startTime: b.startTime,
    endTime: b.endTime,
    duration: b.duration,
    total: b.total,
    downpayment: b.downpayment || Math.round((b.total || 0) * 0.5),
    paymentMethod: b.paymentMethod,
    paymentStatus: b.paymentStatus,
    bookingStatus: b.status,
    gcashRef: b.gcashRef || null,
    ...extras,
  };
}

// =============================================
// ROW ↔ JS OBJECT MAPPING
// SQL uses snake_case; JS objects use camelCase
// =============================================
const PB_DIGITAL_PAYMENT_METHODS = ['gcash', 'bdopay', 'maya', 'bpi', 'maribank', 'gotyme', 'pnb'];

// Ordinary booking screens never need the potentially large OCR extraction
// JSON. Keep the familiar booking object shape (rowToBooking supplies null for
// receiptExtracted), then fetch one complete row only when an admin opens a
// receipt. This substantially reduces repeated history transfers without
// changing booking, payment, grouping, or reporting behavior.
const PB_BOOKING_SUMMARY_COLUMNS = [
  'ref',
  'booking_group_ref',
  'full_name',
  'contact_number',
  'email',
  'court_id',
  'court_name',
  'date',
  'slots',
  'start_time',
  'end_time',
  'duration',
  'rate',
  'total',
  'voucher_id',
  'voucher_code_snapshot',
  'voucher_discount_amount',
  'voucher_gross_total',
  'demand_campaign_id',
  'demand_campaign_discount_percent_snapshot',
  'demand_campaign_discount_amount',
  'demand_campaign_gross_total',
  'analytics_eligible',
  'booking_fee_amount_snapshot',
  'payment_method',
  'received_account',
  'payment_flow',
  'payment_status',
  'payment_provider',
  'payment_session_id',
  'payment_checkout_url',
  'paid_at',
  'gcash_ref',
  'downpayment',
  'balance_due_at',
  'forfeited_at',
  'forfeiture_reason',
  'host_booking',
  'host_user_id',
  'host_name',
  'host_email',
  'created_via',
  'created_by_user_id',
  'created_by_role',
  'created_by_name',
  'created_by_email',
  'receipt_status',
  'receipt_flags',
  'receipt_confidence',
  'receipt_image_url',
  'receipt_verified_at',
  'billed_at',
  'weekly_fee_id',
  'confirmation_email_id',
  'confirmation_email_sent_at',
  'confirmation_email_last_event',
  'status',
  'created_at',
].join(',');

function normalizePaymentKey(value, fallback = '') {
  return String(value || fallback || '').toLowerCase().trim();
}

function receivedAccountForBooking(b = {}) {
  const explicit = normalizePaymentKey(b.receivedAccount || b.received_account);
  if (explicit) return explicit;

  const method = normalizePaymentKey(b.paymentMethod || b.payment_method, 'cash');
  if (method === 'cash') return 'cash';
  return 'gcash';
}

function _fmtBookingHour(h) {
  const hour = Number(h);
  if (!Number.isFinite(hour)) return '';
  const normalized = ((hour % 24) + 24) % 24;
  const labelHour = normalized % 12 || 12;
  const suffix = normalized < 12 ? 'AM' : 'PM';
  return `${labelHour}:00 ${suffix}`;
}

function _bookingSlotsTimeLabel(slots, fallbackStart = '', fallbackEnd = '') {
  const sorted = [...(slots || [])].map(Number).filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return fallbackStart && fallbackEnd ? `${fallbackStart} - ${fallbackEnd}` : '';
  const groups = [];
  sorted.forEach(h => {
    const last = groups[groups.length - 1];
    if (last && h === last.end) last.end = h + 1;
    else groups.push({ start: h, end: h + 1 });
  });
  return groups.map(g => `${_fmtBookingHour(g.start)} - ${_fmtBookingHour(g.end)}`).join(', ');
}

function rowToBooking(r) {
  const slots = r.slots || [];
  return {
    ref:           r.ref,
    groupRef:      r.booking_group_ref || null,
    fullName:      r.full_name,
    contactNumber: r.contact_number,
    email:         r.email,
    courtId:       r.court_id,
    courtName:     r.court_name,
    date:          r.date,
    slots,
    startTime:     r.start_time,
    endTime:       r.end_time,
    timeLabel:     _bookingSlotsTimeLabel(slots, r.start_time, r.end_time),
    duration:      r.duration,
    rate:          r.rate,
    total:         r.total,
    grossTotal:    r.demand_campaign_gross_total != null
      ? Number(r.demand_campaign_gross_total)
      : r.voucher_gross_total != null ? Number(r.voucher_gross_total) : Number(r.total || 0),
    voucherId:     r.voucher_id || null,
    voucherCode:   r.voucher_code_snapshot || null,
    voucherDiscountAmount: Number(r.voucher_discount_amount || 0),
    demandCampaignId: r.demand_campaign_id || null,
    demandCampaignDiscountPercent: r.demand_campaign_discount_percent_snapshot != null
      ? Number(r.demand_campaign_discount_percent_snapshot) : null,
    demandCampaignDiscountAmount: Number(r.demand_campaign_discount_amount || 0),
    demandCampaignGrossTotal: r.demand_campaign_gross_total != null
      ? Number(r.demand_campaign_gross_total) : null,
    analyticsEligible: r.analytics_eligible !== false,
    bookingFeeAmountSnapshot: r.booking_fee_amount_snapshot != null ? Number(r.booking_fee_amount_snapshot) : null,
    paymentMethod: r.payment_method,
    receivedAccount: receivedAccountForBooking(r),
    paymentFlow:   r.payment_flow || null,
    paymentStatus: r.payment_status || 'unpaid',
    paymentProvider: r.payment_provider || null,
    paymentSessionId: r.payment_session_id || null,
    paymentCheckoutUrl: r.payment_checkout_url || null,
    paidAt:        r.paid_at || null,
    gcashRef:      r.gcash_ref || null,
    downpayment:   r.downpayment || null,
    balanceDueAt:  r.balance_due_at || null,
    forfeitedAt:   r.forfeited_at || null,
    forfeitureReason: r.forfeiture_reason || null,
    hostBooking:   !!r.host_booking,
    hostUserId:    r.host_user_id || null,
    hostName:      r.host_name || null,
    hostEmail:     r.host_email || null,
    createdVia:    r.created_via || 'customer',
    createdByUserId: r.created_by_user_id || null,
    createdByRole:   r.created_by_role || null,
    createdByName:   r.created_by_name || null,
    createdByEmail:  r.created_by_email || null,
    receiptStatus:     r.receipt_status || 'none',
    receiptFlags:      r.receipt_flags || [],
    receiptExtracted:  r.receipt_extracted || null,
    receiptConfidence: r.receipt_confidence != null ? Number(r.receipt_confidence) : null,
    receiptImageUrl:   r.receipt_image_url || null,
    receiptVerifiedAt: r.receipt_verified_at || null,
    billedAt:      r.billed_at || null,
    weeklyFeeId:   r.weekly_fee_id || null,
    confirmationEmailId: r.confirmation_email_id || null,
    confirmationEmailSentAt: r.confirmation_email_sent_at || null,
    confirmationEmailLastEvent: r.confirmation_email_last_event || null,
    status:        r.status,
    createdAt:     r.created_at,
  };
}

const HOST_BOOKING_BALANCE_PAYMENT_HISTORY_COLUMNS = [
  'id',
  'verification_ref',
  'booking_key',
  'booking_ref',
  'booking_group_ref',
  'booking_refs',
  'host_user_id',
  'status',
  'total_amount',
  'original_paid_amount',
  'expected_amount',
  'balance_due_at',
  'expires_at',
  'payment_provider',
  'payment_reference',
  'customer_name',
  'customer_email',
  'booking_date',
  'court_label',
  'schedule_label',
  'receipt_verification_id',
  'receipt_result',
  'receipt_image_hash',
  'receipt_flags',
  'receipt_extracted',
  'receipt_confidence',
  'submitted_at',
  'reviewed_at',
  'reviewed_by_user_id',
  'reviewed_by_role',
  'review_reason',
  'approved_at',
  'rejected_at',
  'created_at',
  'updated_at',
].join(',');

function hostBookingBalanceIdentifier(value, label, maxLength) {
  const raw = String(value ?? '');
  if (/[\u0000-\u001f\u007f]/.test(raw)) throw new Error(`${label} contains invalid characters.`);
  const clean = raw.trim();
  if (!clean || clean.length > maxLength) throw new Error(`${label} is invalid.`);
  return clean;
}

function hostBookingBalanceMoney(value) {
  const amount = Number(value);
  return Number.isFinite(amount) ? Math.max(0, Math.round(amount * 100) / 100) : 0;
}

function rowToHostBookingBalancePayment(r = {}) {
  const status = String(r.status || '').trim().toLowerCase();
  const totalAmount = hostBookingBalanceMoney(r.total_amount ?? r.totalAmount);
  const originalPaidAmount = hostBookingBalanceMoney(
    r.original_paid_amount ?? r.originalPaidAmount,
  );
  const expectedAmount = hostBookingBalanceMoney(r.expected_amount ?? r.expectedAmount);
  const id = String(r.id ?? r.paymentId ?? '').trim();
  const receiptConfidenceValue = r.receipt_confidence ?? r.receiptConfidence;
  const receiptConfidence = receiptConfidenceValue == null
    ? null
    : Number(receiptConfidenceValue);
  return {
    id,
    paymentId: id,
    verificationRef: r.verification_ref ?? r.verificationRef ?? null,
    bookingKey: r.booking_key ?? r.bookingKey ?? null,
    bookingRef: r.booking_ref ?? r.bookingRef ?? null,
    bookingGroupRef: r.booking_group_ref ?? r.bookingGroupRef ?? null,
    bookingRefs: Array.isArray(r.booking_refs ?? r.bookingRefs)
      ? [...(r.booking_refs ?? r.bookingRefs)]
      : [],
    hostUserId: r.host_user_id ?? r.hostUserId ?? null,
    status,
    totalAmount,
    originalPaidAmount,
    expectedAmount,
    balanceAmount: expectedAmount,
    paidAmount: status === 'approved' ? totalAmount : originalPaidAmount,
    remainingAmount: status === 'approved' ? 0 : expectedAmount,
    balanceDueAt: r.balance_due_at ?? r.balanceDueAt ?? null,
    expiresAt: r.expires_at ?? r.expiresAt ?? null,
    paymentProvider: r.payment_provider ?? r.paymentProvider ?? null,
    paymentReference: r.payment_reference ?? r.paymentReference ?? null,
    customerName: r.customer_name ?? r.customerName ?? null,
    customerEmail: r.customer_email ?? r.customerEmail ?? null,
    bookingDate: r.booking_date ?? r.bookingDate ?? null,
    courtLabel: r.court_label ?? r.courtLabel ?? null,
    scheduleLabel: r.schedule_label ?? r.scheduleLabel ?? null,
    receiptVerificationId:
      r.receipt_verification_id ?? r.receiptVerificationId ?? null,
    receiptStatus: r.receipt_result ?? r.receiptStatus ?? null,
    receiptImageHash: r.receipt_image_hash ?? r.receiptImageHash ?? null,
    receiptFlags: Array.isArray(r.receipt_flags ?? r.receiptFlags)
      ? [...(r.receipt_flags ?? r.receiptFlags)]
      : [],
    receiptExtracted: r.receipt_extracted ?? r.receiptExtracted ?? null,
    receiptConfidence: Number.isFinite(receiptConfidence) ? receiptConfidence : null,
    submittedAt: r.submitted_at ?? r.submittedAt ?? null,
    reviewedAt: r.reviewed_at ?? r.reviewedAt ?? null,
    reviewedByUserId: r.reviewed_by_user_id ?? r.reviewedByUserId ?? null,
    reviewedByRole: r.reviewed_by_role ?? r.reviewedByRole ?? null,
    reviewReason: r.review_reason ?? r.reviewReason ?? null,
    approvedAt: r.approved_at ?? r.approvedAt ?? null,
    rejectedAt: r.rejected_at ?? r.rejectedAt ?? null,
    createdAt: r.created_at ?? r.createdAt ?? null,
    updatedAt: r.updated_at ?? r.updatedAt ?? null,
  };
}

function archivePayloadToBooking(payload) {
  if (!payload || typeof payload !== 'object') return null;
  return Object.prototype.hasOwnProperty.call(payload, 'full_name') || Object.prototype.hasOwnProperty.call(payload, 'court_id')
    ? rowToBooking(payload)
    : payload;
}

function rowToDeletedBookingArchive(r) {
  return {
    id: r.id,
    bookingRef: r.booking_ref,
    source: r.source,
    originalBooking: archivePayloadToBooking(r.original_booking),
    originalBookingRow: r.original_booking || null,
    recoveredBooking: archivePayloadToBooking(r.recovered_booking),
    recoveredBookingRow: r.recovered_booking || null,
    recoveryStatus: r.recovery_status,
    recoveredFrom: r.recovered_from,
    notes: r.notes,
    voidedFeeAmount: r.voided_fee_amount,
    voidReason: r.void_reason,
    voidedAt: r.voided_at,
    voidedBy: r.voided_by,
    deletedAt: r.deleted_at,
    archivedAt: r.archived_at,
    restoredAt: r.restored_at,
    restoredBy: r.restored_by,
    createdAt: r.created_at,
  };
}

function publicSlotToBooking(r) {
  const hour = Number(r.hour);
  const status = r.status === 'processing'
    ? 'verifying'
    : r.status === 'booked'
    ? 'confirmed'
    : (r.status || 'confirmed');
  return {
    ref:           `public:${r.court_id}:${r.date}:${hour}`,
    fullName:      '',
    contactNumber: '',
    email:         '',
    courtId:       String(r.court_id || ''),
    courtName:     '',
    date:          r.date,
    slots:         [hour],
    startTime:     '',
    endTime:       '',
    duration:      1,
    rate:          0,
    total:         0,
    paymentMethod: '',
    paymentFlow:   null,
    paymentStatus: '',
    paymentProvider: null,
    paymentSessionId: null,
    paymentCheckoutUrl: null,
    paidAt:        null,
    gcashRef:      null,
    downpayment:   null,
    receiptStatus: 'none',
    receiptFlags:  [],
    receiptExtracted: null,
    receiptConfidence: null,
    receiptImageUrl: null,
    receiptVerifiedAt: null,
    billedAt:      null,
    weeklyFeeId:   null,
    status,
    createdAt:     new Date().toISOString(),
  };
}

function publicDemandCampaignSlotOfferFromRow(r) {
  const courtId = String(r?.court_id || '').trim();
  const offerDate = String(r?.offer_date || '').trim();
  const slotHour = Number(r?.slot_hour);
  const discountPercent = Number(r?.discount_percent);
  const regularRate = Number(r?.regular_rate);
  const offerRate = Number(r?.offer_rate);
  const endsAt = String(r?.ends_at || '').trim();
  const endsAtMs = Date.parse(endsAt);
  if (!courtId || !/^\d{4}-\d{2}-\d{2}$/.test(offerDate)) return null;
  if (!Number.isInteger(slotHour) || slotHour < 0 || slotHour > 23) return null;
  if (!Number.isFinite(discountPercent) || discountPercent <= 0 || discountPercent > 10) return null;
  if (!Number.isFinite(regularRate) || regularRate <= 0) return null;
  if (!Number.isFinite(offerRate) || offerRate < 0 || offerRate >= regularRate) return null;
  if (!Number.isFinite(endsAtMs) || endsAtMs <= Date.now()) return null;
  return {
    courtId,
    offerDate,
    slotHour,
    discountPercent,
    regularRate,
    offerRate,
    endsAt,
  };
}

function publicDemandCampaignFeaturedOfferFromRow(r) {
  const normalized = publicDemandCampaignSlotOfferFromRow(r);
  const courtName = String(r?.court_name || '').trim();
  if (!normalized || !courtName) return null;
  return {
    courtId: normalized.courtId,
    courtName,
    offerDate: normalized.offerDate,
    slotHour: normalized.slotHour,
    discountPercent: normalized.discountPercent,
    regularRate: normalized.regularRate,
    offerRate: normalized.offerRate,
    endsAt: normalized.endsAt,
  };
}

function publicFeaturedCourtHourFromRow(r) {
  const placementToken = String(r?.placement_token || '').trim();
  const courtId = String(r?.court_id || '').trim();
  const courtName = String(r?.court_name || '').trim();
  const playDate = String(r?.play_date || '').trim();
  const slotHour = Number(r?.slot_hour);
  const endHour = Number(r?.end_hour);
  const regularRate = Number(r?.regular_rate);
  const expiresAt = String(r?.expires_at || '').trim();
  const expiresAtMs = Date.parse(expiresAt);
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(placementToken)) return null;
  if (!courtId || !courtName || !/^\d{4}-\d{2}-\d{2}$/.test(playDate)) return null;
  if (!Number.isInteger(slotHour) || slotHour < 0 || slotHour > 23) return null;
  if (!Number.isInteger(endHour) || endHour !== slotHour + 1 || endHour > 24) return null;
  if (!Number.isFinite(regularRate) || regularRate <= 0) return null;
  if (!Number.isFinite(expiresAtMs) || expiresAtMs <= Date.now()) return null;
  return {
    placementToken,
    courtId,
    courtName,
    playDate,
    slotHour,
    endHour,
    regularRate,
    expiresAt,
  };
}

function _pbSecureRandomUuid() {
  try {
    if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID().toLowerCase();
    if (!globalThis.crypto?.getRandomValues) return '';
    const bytes = new Uint8Array(16);
    globalThis.crypto.getRandomValues(bytes);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = [...bytes].map(value => value.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  } catch (_) {
    return '';
  }
}

function _pbFeaturedCourtSessionToken() {
  try {
    const existing = String(sessionStorage.getItem(PB_FEATURED_COURT_SESSION_KEY) || '').trim();
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(existing)) return existing;
    const created = _pbSecureRandomUuid();
    if (!created) return '';
    sessionStorage.setItem(PB_FEATURED_COURT_SESSION_KEY, created);
    return sessionStorage.getItem(PB_FEATURED_COURT_SESSION_KEY) === created ? created : '';
  } catch (_) {
    // Funnel measurement is optional. Storage restrictions must never affect booking.
    return '';
  }
}

function _pbFeaturedCourtSource() {
  try {
    const params = new URLSearchParams(location.search || '');
    const source = String(params.get('utm_source') || '').trim().toLowerCase();
    const medium = String(params.get('utm_medium') || '').trim().toLowerCase();
    if (source === 'qr' || medium === 'qr') return 'qr';
    if (source === 'facebook' || source === 'fb' || params.has('fbclid')) return 'facebook';
    const referrer = String(document.referrer || '').toLowerCase();
    if (!referrer) return 'direct';
    const referrerHost = new URL(referrer).hostname.toLowerCase();
    if (/(^|\.)facebook\.com$|(^|\.)fb\.com$/.test(referrerHost)) return 'facebook';
    if (/google\.|bing\.com$|duckduckgo\.com$|yahoo\./.test(referrerHost)) return 'organic';
    return 'unknown';
  } catch (_) {
    return 'unknown';
  }
}

const PB_RESERVATION_HOLD_MINUTES = 15;

function bookingHoldsSlotForConflict(b) {
  if (!b || b.status === 'cancelled' || b.status === 'forfeited') return false;
  if (b.status !== 'verifying') return true;

  const created = b.created_at || b.createdAt;
  if (!created) return true;

  const createdMs = new Date(created).getTime();
  if (!Number.isFinite(createdMs)) return true;

  return (Date.now() - createdMs) < PB_RESERVATION_HOLD_MINUTES * 60 * 1000;
}

function hasSlotConflict(existingBookings, booking) {
  const requested = new Set((booking.slots || []).map(Number));
  if (requested.size === 0) return false;

  return (existingBookings || [])
    .filter(bookingHoldsSlotForConflict)
    .flatMap(b => b.slots || [])
    .some(slot => requested.has(Number(slot)));
}

function bookingToRow(b) {
  const row = {
    ref:            b.ref,
    booking_group_ref: b.groupRef || null,
    full_name:      b.fullName,
    contact_number: b.contactNumber,
    email:          b.email,
    court_id:       b.courtId,
    court_name:     b.courtName,
    date:           b.date,
    slots:          b.slots,
    start_time:     b.startTime,
    end_time:       b.endTime,
    duration:       b.duration,
    rate:           b.rate,
    total:          b.total,
    payment_method: b.paymentMethod,
    received_account: receivedAccountForBooking(b),
    payment_flow:   b.paymentFlow || null,
    payment_status: b.paymentStatus || 'unpaid',
    payment_provider: b.paymentProvider || null,
    payment_session_id: b.paymentSessionId || null,
    payment_checkout_url: b.paymentCheckoutUrl || null,
    paid_at:        b.paidAt || null,
    gcash_ref:      b.gcashRef || null,
    downpayment:    b.downpayment || null,
    host_booking:   !!b.hostBooking,
    host_user_id:   b.hostUserId || null,
    host_name:      b.hostName || null,
    host_email:     b.hostEmail || null,
    created_via:    b.createdVia || 'customer',
    created_by_user_id: b.createdByUserId || null,
    created_by_role:    b.createdByRole || null,
    created_by_name:    b.createdByName || null,
    created_by_email:   b.createdByEmail || null,
    status:         b.status,
  };

  if (b.analyticsEligible !== undefined) {
    row.analytics_eligible = b.analyticsEligible !== false;
  }

  // Customer and host holds use the database default (`now()`), so phone clock
  // drift can never make an otherwise-valid reservation fail its RLS window.
  // Admin and import writes keep their existing timestamp behavior.
  if (!shouldDatabaseSetBookingCreatedAt(b) && b.createdAt !== undefined) {
    row.created_at = b.createdAt;
  }

  return row;
}

function withoutOptionalBookingColumns(row) {
  const copy = { ...row };
  delete copy.host_booking;
  delete copy.host_user_id;
  delete copy.host_name;
  delete copy.host_email;
  delete copy.created_via;
  delete copy.created_by_user_id;
  delete copy.created_by_role;
  delete copy.created_by_name;
  delete copy.created_by_email;
  return copy;
}

function isMissingOptionalBookingColumnError(error) {
  return /host_booking|host_user_id|host_name|host_email|created_via|created_by_user_id|created_by_role|created_by_name|created_by_email/i.test(error?.message || '');
}

function isMissingBookingSummaryColumnError(error) {
  const code = String(error?.code || '').toUpperCase();
  const message = String(error?.message || '');
  return ['42703', 'PGRST204'].includes(code)
    || /column .* does not exist|could not find .* column|schema cache/i.test(message);
}

function rowToCourt(r) {
  return {
    id:           r.id,
    name:         r.name,
    desc:         r.description,
    rate:         r.rate,
    blocked:      r.blocked,
    feats:        r.feats || [],
    photo:        r.photo || '',
    rateSchedule: r.rate_schedule || null,
  };
}

function courtToRow(c) {
  return {
    id:            c.id,
    name:          c.name,
    description:   c.desc,
    rate:          c.rate,
    blocked:       c.blocked,
    feats:         c.feats || [],
    photo:         c.photo || null,
    rate_schedule: c.rateSchedule || null,
  };
}

function rowToAccount(r) {
  return {
    id:        r.id,
    username:  r.username,
    role:      r.role,
    status:    r.status || 'active',
    fullName:  r.full_name,
    email:     r.email,
    createdAt: r.created_at,
  };
}

function _remittanceProofUpload(dataUrl) {
  const match = String(dataUrl || '').match(/^data:(image\/[a-z0-9.+-]+);base64,([a-z0-9+/=\r\n]+)$/i);
  if (!match) throw new Error('Choose a valid receipt image.');
  const mimeType = match[1].toLowerCase();
  const binary = atob(match[2].replace(/\s/g, ''));
  if (!binary.length) throw new Error('The receipt image is empty.');
  if (binary.length > 5 * 1024 * 1024) throw new Error('Receipt image must be 5 MB or smaller.');
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  const extByType = {
    'image/jpeg': 'jpg',
    'image/jpg': 'jpg',
    'image/png': 'png',
    'image/webp': 'webp',
    'image/heic': 'heic',
    'image/heif': 'heif',
  };
  if (!extByType[mimeType]) {
    throw new Error('Receipt must be a JPG, PNG, WebP, HEIC, or HEIF image.');
  }
  return { bytes, mimeType, extension: extByType[mimeType] };
}

function _remittanceIdempotencyKey(prefix = 'remit') {
  const random = globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  return `${prefix}-${random}`;
}

function rowToHostFinanceAccount(r = {}) {
  const id = r.id || r.host_user_id || r.hostUserId || null;
  return {
    id,
    fullName:  r.full_name ?? r.fullName ?? '',
    email:     r.email ?? '',
    role:      'host',
    status:    r.status || 'active',
    createdAt: r.created_at ?? r.createdAt ?? null,
  };
}

function accountToRow(a) {
  return {
    id:         a.id,
    username:   a.username,
    role:       a.role,
    status:     a.status || 'active',
    full_name:  a.fullName,
    email:      a.email,
    created_at: a.createdAt,
  };
}

function rowToOpenPlayHostApplication(r) {
  return {
    id: r.id,
    fullName: r.full_name,
    contactNumber: r.contact_number,
    email: r.email,
    hostUserId: r.host_user_id || null,
    gcashNumber: r.gcash_number || '',
    validIdFileName: r.valid_id_file_name || '',
    validIdFileType: r.valid_id_file_type || '',
    validIdFileSize: r.valid_id_file_size || null,
    validIdPath: r.valid_id_path || '',
    preferredSchedule: r.preferred_schedule || '',
    notes: r.notes || '',
    status: r.status || 'pending',
    reviewedBy: r.reviewed_by || null,
    reviewedAt: r.reviewed_at || null,
    reviewNote: r.review_note || '',
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function hostApplicationToRow(app) {
  return {
    full_name: app.fullName,
    contact_number: app.contactNumber,
    email: app.email,
    gcash_number: app.gcashNumber || null,
    valid_id_file_name: app.validIdFileName || null,
    valid_id_file_type: app.validIdFileType || null,
    valid_id_file_size: app.validIdFileSize || null,
    valid_id_path: app.validIdPath || null,
    preferred_schedule: app.preferredSchedule || null,
    notes: app.notes || null,
    status: app.status || 'pending',
    review_note: app.reviewNote || null,
  };
}

function rowToOpenPlayHostSession(r) {
  return {
    id: r.id,
    hostUserId: r.host_user_id || null,
    hostName: r.host_name,
    hostEmail: r.host_email || '',
    title: r.title,
    date: r.date,
    startHour: Number(r.start_hour),
    endHour: Number(r.end_hour),
    courtIds: r.court_ids || [],
    courtNames: r.court_names || [],
    maxPlayers: Number(r.max_players || 0),
    feePerPlayer: Number(r.fee_per_player || 0),
    status: r.status || 'published',
    notes: r.notes || '',
    paymentInstructions: r.payment_instructions || '',
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function hostSessionToRow(session) {
  return {
    host_user_id: session.hostUserId || null,
    host_name: session.hostName,
    host_email: session.hostEmail || null,
    title: session.title,
    date: session.date,
    start_hour: session.startHour,
    end_hour: session.endHour,
    court_ids: session.courtIds || [],
    court_names: session.courtNames || [],
    max_players: session.maxPlayers || 16,
    fee_per_player: session.feePerPlayer || 0,
    status: session.status || 'published',
    notes: session.notes || null,
    payment_instructions: session.paymentInstructions || null,
  };
}

function rowToOpenPlayHostSessionRegistration(r) {
  return {
    id: r.id,
    sessionId: r.session_id,
    fullName: r.full_name,
    contactNumber: r.contact_number || '',
    paymentMethod: r.payment_method || 'gcash',
    gcashRef: r.gcash_ref || null,
    paymentStatus: r.payment_status || 'pending',
    amount: Number(r.amount || 0),
    receiptImageUrl: r.receipt_image_url || null,
    receiptImageHash: r.receipt_image_hash || null,
    receiptVerificationId: r.receipt_verification_id ?? null,
    receiptPhash: r.receipt_phash || null,
    receiptStatus: r.receipt_status || 'none',
    receiptFlags: r.receipt_flags || [],
    receiptExtracted: r.receipt_extracted || null,
    receiptConfidence: r.receipt_confidence != null ? Number(r.receipt_confidence) : null,
    receiptVerifiedAt: r.receipt_verified_at || null,
    capacityException: Boolean(r.capacity_exception),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function _normalizeOpenPlayGamePlayerRows(players, { allowLocalSourceIds = false } = {}) {
  if (!Array.isArray(players)) throw new Error('Open Play Rotation players must be a list.');
  if (players.length > 500) throw new Error('Open Play Rotation supports up to 500 players per session.');
  const validStatuses = new Set(['active', 'no_show', 'break', 'removed']);
  const maxBigint = BigInt('9223372036854775807');
  const seenIds = new Set();
  const seenSources = new Set();
  return players.map((player, index) => {
    const rawId = String(player.id || '').trim();
    const id = rawId
      ? (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(rawId)
          ? rawId.toLowerCase()
          : rawId)
      : null;
    const fullName = String(player.fullName || player.full_name || '').trim();
    const rawSource = player.sourceRegistrationId ?? player.source_registration_id ?? null;
    let sourceRegistrationId = null;
    if (rawSource !== '' && rawSource != null) {
      const sourceText = String(rawSource).trim();
      if (allowLocalSourceIds && /^[a-z0-9][a-z0-9_-]{0,127}$/i.test(sourceText) && !/^[0-9]+$/.test(sourceText)) {
        sourceRegistrationId = sourceText.toUpperCase();
      } else if (!/^[0-9]+$/.test(sourceText)) {
        throw new Error('A paid Open Play registration ID is invalid.');
      } else {
        const sourceValue = BigInt(sourceText);
        if (sourceValue <= 0 || sourceValue > maxBigint) {
          throw new Error('A paid Open Play registration ID is invalid.');
        }
        sourceRegistrationId = sourceValue.toString();
      }
    }
    const status = String(player.status || 'active');
    const rawProfile = player.profile && typeof player.profile === 'object' ? player.profile : {};
    const skillLevel = Math.max(0, Math.min(6, Number(rawProfile.skillLevel ?? rawProfile.skill_level ?? player.skillLevel ?? player.skill_level ?? 0) || 0));
    const genderValue = String(rawProfile.gender ?? player.gender ?? 'unspecified').toLowerCase();
    const gender = ['male', 'female', 'other', 'unspecified'].includes(genderValue) ? genderValue : 'unspecified';
    const groupName = String(rawProfile.groupName ?? rawProfile.group_name ?? player.groupName ?? player.group_name ?? '').trim().slice(0, 50);
    const lockedPartnerId = String(rawProfile.lockedPartnerId ?? rawProfile.locked_partner_id ?? player.lockedPartnerId ?? player.locked_partner_id ?? '').trim() || null;
    const duprId = String(rawProfile.duprId ?? rawProfile.dupr_id ?? player.duprId ?? player.dupr_id ?? '').trim().slice(0, 40);
    const checkedInAt = rawProfile.checkedInAt ?? rawProfile.checked_in_at ?? player.checkedInAt ?? player.checked_in_at ?? null;
    if (!fullName) throw new Error('Every saved rotation player needs a name.');
    if (!validStatuses.has(status)) throw new Error(`Invalid rotation player status: ${status}`);
    if (id && seenIds.has(id)) throw new Error('The same rotation player appears more than once.');
    if (id) seenIds.add(id);
    if (sourceRegistrationId != null) {
      if (seenSources.has(sourceRegistrationId)) throw new Error('The same paid registration appears more than once.');
      seenSources.add(sourceRegistrationId);
    }
    return {
      id,
      full_name: fullName,
      source_registration_id: sourceRegistrationId,
      status,
      seed_order: index,
      profile: {
        skillLevel,
        gender,
        groupName,
        lockedPartnerId,
        duprId,
        checkedInAt,
      },
    };
  });
}

// =============================================
// DB — Async Data Layer (replaces localStorage)
// =============================================
window.DB = {

  // ---- COURTS ----
  async getCourts() {
    return _pbCached('courts', {}, PB_FAST_CACHE_MS.courts, async () => {
      const { data, error } = await _sb.from('courts').select('*').order('id');
      if (error) { console.error('getCourts:', error); throw error; }
      return data.map(rowToCourt);
    });
  },

  async saveCourt(court) {
    const { error } = await _sb.from('courts').upsert(courtToRow(court));
    if (error) { console.error('saveCourt:', error); throw error; }
    _pbClearFastCache(['courts', 'publicDemandCampaignFeaturedOffers', 'publicFeaturedCourtHour']);
  },

  async deleteCourt(id) {
    const { error } = await _sb.from('courts').delete().eq('id', id);
    if (error) console.error('deleteCourt:', error);
    _pbClearFastCache(['courts', 'publicDemandCampaignFeaturedOffers', 'publicFeaturedCourtHour']);
  },

  // ---- BOOKINGS ----
  async getBookings(filters = {}) {
    const opts = filters || {};
    if (!(await _pbCanReadPrivateData())) {
      if (!opts.date) return [];
      return _pbCached('publicBookingSlots', {
        date: opts.date,
        courtId: opts.courtId ? String(opts.courtId) : '',
      }, PB_FAST_CACHE_MS.bookings, async () => {
        const { data, error } = await _sb.rpc('public_booking_slots', {
          p_date: opts.date,
          p_court_id: opts.courtId ? String(opts.courtId) : null,
        });
        if (error) { console.error('public_booking_slots:', error); throw error; }
        return (data || []).map(publicSlotToBooking);
      });
    }
    const cacheMs = opts.activeOnly ? PB_FAST_CACHE_MS.bookings : PB_FAST_CACHE_MS.bookingHistory;
    return _pbCached('bookings', opts, cacheMs, async () => {
      // Supabase caps each response, including cancelled bookings and temporary
      // holds. Load every page before the dashboard filters or groups the rows.
      const pageSize = 1000;
      const rows = [];
      const refs = new Set();
      let offset = 0;
      let totalRows = null;
      do {
        const loadPage = columns => {
          let query = _sb.from('bookings')
            .select(columns, offset === 0 ? { count: 'exact' } : {})
            .order('created_at', { ascending: false })
            .order('ref', { ascending: false });
          if (opts.date) query = query.eq('date', opts.date);
          if (opts.dateFrom) query = query.gte('date', opts.dateFrom);
          if (opts.dateTo) query = query.lte('date', opts.dateTo);
          if (opts.courtId) query = query.eq('court_id', String(opts.courtId));
          if (opts.hostUserId) query = query.eq('host_user_id', String(opts.hostUserId));
          if (opts.activeOnly) query = query.neq('status', 'cancelled').neq('status', 'forfeited');
          return query.range(offset, offset + pageSize - 1);
        };
        let response = await loadPage(PB_BOOKING_SUMMARY_COLUMNS);
        if (response.error && isMissingBookingSummaryColumnError(response.error)) {
          // Availability and admin operations must remain usable if a deployment
          // briefly reaches the frontend before an additive database migration.
          // The fallback costs more egress, but it is safer than an empty grid.
          console.warn('getBookings: optimized columns unavailable; using compatibility read');
          response = await loadPage('*');
        }
        const { data, error, count } = response;
        if (error) {
          console.error('getBookings:', error);
          // Never return a partial history when a later page fails. Host history
          // must also keep surfacing authenticated RLS/schema failures.
          if (opts.hostUserId || opts.activeOnly) throw error;
          return [];
        }
        if (offset === 0 && Number.isFinite(count)) totalRows = count;
        if (!data?.length) break;
        for (const row of data) {
          // A new booking between requests can shift an earlier row into this page.
          if (!refs.has(row.ref)) { refs.add(row.ref); rows.push(row); }
        }
        // The server may enforce a smaller cap than the requested page size.
        offset += data.length;
      } while (totalRows === null || rows.length < totalRows);
      return rows.map(rowToBooking);
    });
  },

  invalidateBookingsCache() {
    _pbClearFastCache(['bookings']);
  },

  async getPublicDemandCampaignSlotOffers(date) {
    const offerDate = String(date || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(offerDate)) return [];

    try {
      return await _pbCached(
        'publicDemandCampaignSlotOffers',
        { date: offerDate },
        PB_FAST_CACHE_MS.demandSlotOffers,
        async () => {
          let timeoutId = null;
          const timedOut = Symbol('public-demand-offer-timeout');
          try {
            const request = Promise.resolve(
              _publicBookingSb.rpc('get_public_demand_campaign_slot_offers', {
                p_date: offerDate,
              }),
            ).catch(() => null);
            const timeout = new Promise(resolve => {
              timeoutId = setTimeout(
                () => resolve(timedOut),
                PB_PUBLIC_OFFER_TIMEOUT_MS,
              );
            });
            const response = await Promise.race([request, timeout]);
            if (response === timedOut || !response || response.error) return [];
            return (Array.isArray(response.data) ? response.data : [])
              .map(publicDemandCampaignSlotOfferFromRow)
              .filter(Boolean);
          } finally {
            if (timeoutId) clearTimeout(timeoutId);
          }
        },
      );
    } catch (_) {
      // Slot promotions are display-only. Availability and normal-price
      // booking must remain usable when this optional read is unavailable.
      return [];
    }
  },

  async getPublicDemandCampaignFeaturedOffers() {
    try {
      return await _pbCached(
        'publicDemandCampaignFeaturedOffers',
        {},
        PB_FAST_CACHE_MS.demandFeaturedOffers,
        async () => {
          let timeoutId = null;
          let waiting = true;
          const timedOut = Symbol('public-demand-featured-offer-timeout');
          try {
            const request = _pbSharedPublicOfferRequest('publicDemandCampaignFeaturedOffers', () =>
              _publicBookingSb.rpc(
                'get_public_demand_campaign_featured_offers',
                {},
              ), () => waiting,
            );
            const timeout = new Promise(resolve => {
              timeoutId = setTimeout(
                () => resolve(timedOut),
                PB_PUBLIC_OFFER_TIMEOUT_MS,
              );
            });
            const response = await Promise.race([request, timeout]);
            if (response === timedOut || !response || response.error) return [];
            return (Array.isArray(response.data) ? response.data : [])
              .map(publicDemandCampaignFeaturedOfferFromRow)
              .filter(Boolean)
              .slice(0, 6);
          } finally {
            waiting = false;
            if (timeoutId) clearTimeout(timeoutId);
          }
        },
      );
    } catch (_) {
      // Featured offers drive optional promotion only. A failed discovery read
      // must never interrupt availability, selection, or normal-price booking.
      return [];
    }
  },

  async getPublicFeaturedCourtHour(options = {}) {
    if (options?.force === true) _pbClearFastCache(['publicFeaturedCourtHour']);
    try {
      return await _pbCached(
        'publicFeaturedCourtHour',
        {},
        PB_FAST_CACHE_MS.featuredCourtHour,
        async () => {
          let timeoutId = null;
          let waiting = true;
          const timedOut = Symbol('public-featured-court-timeout');
          try {
            const request = _pbSharedPublicOfferRequest('publicFeaturedCourtHour', () =>
              _publicBookingSb.rpc('get_public_featured_court_hour', {}), () => waiting,
            );
            const timeout = new Promise(resolve => {
              timeoutId = setTimeout(
                () => resolve(timedOut),
                PB_PUBLIC_OFFER_TIMEOUT_MS,
              );
            });
            const response = await Promise.race([request, timeout]);
            if (response === timedOut || !response || response.error) return null;
            const row = Array.isArray(response.data) ? response.data[0] : null;
            return publicFeaturedCourtHourFromRow(row);
          } finally {
            waiting = false;
            if (timeoutId) clearTimeout(timeoutId);
          }
        },
      );
    } catch (_) {
      // The placement is optional. Its discovery read must never block booking.
      return null;
    }
  },

  async recordFeaturedCourtPlacementEvent(placementToken, eventType) {
    const token = String(placementToken || '').trim();
    const event = String(eventType || '').trim().toLowerCase();
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(token)) {
      return { recorded: false };
    }
    if (!['impression', 'open', 'slot_click', 'booking_started'].includes(event)) {
      return { recorded: false };
    }
    const sessionToken = _pbFeaturedCourtSessionToken();
    if (!sessionToken) return { recorded: false };

    let timeoutId = null;
    const timedOut = Symbol('public-featured-court-event-timeout');
    try {
      const request = Promise.resolve(
        _publicBookingSb.rpc('record_public_featured_court_event', {
          p_placement_token: token,
          p_event_type: event,
          p_session_token: sessionToken,
          p_source: _pbFeaturedCourtSource(),
        }),
      ).catch(() => null);
      const timeout = new Promise(resolve => {
        timeoutId = setTimeout(
          () => resolve(timedOut),
          PB_PUBLIC_OFFER_TIMEOUT_MS,
        );
      });
      const response = await Promise.race([request, timeout]);
      if (response === timedOut || !response || response.error) return { recorded: false };
      return response.data && typeof response.data === 'object'
        ? response.data
        : { recorded: false };
    } catch (_) {
      // Analytics are deliberately fail-soft and cannot interrupt booking.
      return { recorded: false };
    } finally {
      if (timeoutId) clearTimeout(timeoutId);
    }
  },

  async getOwnerIntelligence(filters = {}) {
    if (!(await _pbHasAuthSession())) {
      throw new Error('An authenticated owner session is required to load Insights.');
    }
    const opts = filters || {};
    const { data, error } = await _sb.rpc('get_owner_intelligence', {
      p_from: opts.from || null,
      p_to: opts.to || null,
      p_court_id: opts.courtId ? String(opts.courtId) : null,
    });
    if (error) {
      console.error('getOwnerIntelligence:', error);
      throw error;
    }
    return data || {};
  },

  // Profit Learning V2 is deliberately narrower than Owner Intelligence: the
  // database returns paid-play aggregates at one-hour granularity, one
  // revalidated action, and PII-free experiment progress. It never participates
  // in booking, receipt, voucher, or payment writes.
  async getDemandGrowthIntelligence(filters = {}) {
    if (!(await _pbHasAuthSession())) {
      throw new Error('An authenticated owner session is required to load Demand Intelligence.');
    }
    const opts = filters || {};
    const args = {
      p_from: opts.from || null,
      p_to: opts.to || null,
      p_court_id: opts.courtId ? String(opts.courtId) : null,
    };
    // Close a finished one-hour action before requesting the next Best Move.
    // This RPC is analytics-only and never writes booking or pricing data.
    const advance = await _sb.rpc('advance_profit_learning_best_move');
    const advanceMissing = advance.error && (advance.error.code === 'PGRST202' ||
      /schema cache|could not find the function/i.test(String(advance.error.message || '')));
    if (advance.error && !advanceMissing) {
      console.warn('advanceProfitLearningBestMove:', advance.error);
    }
    if (advance.data?.completed === true) {
      _pbClearFastCache(['publicFeaturedCourtHour']);
    }
    let { data, error } = await _sb.rpc('get_profit_learning_v2_intelligence', args);
    const v2Missing = error && (error.code === 'PGRST202' ||
      /schema cache|could not find the function/i.test(String(error.message || '')));
    if (v2Missing) {
      ({ data, error } = await _sb.rpc('get_demand_growth_intelligence', args));
    }
    if (error) {
      console.error('getDemandGrowthIntelligence:', JSON.stringify({
        code: error.code || '',
        message: error.message || '',
        details: error.details || '',
        hint: error.hint || '',
      }));
      throw error;
    }
    return data || {};
  },

  async createProfitLearningExperimentFromRecommendation(recommendationId, options = {}) {
    if (!(await _pbHasAuthSession())) {
      throw new Error('An authenticated owner session is required to start a protected growth test.');
    }
    const { data, error } = await _sb.rpc('create_profit_learning_experiment_from_recommendation', {
      p_recommendation_id: String(recommendationId || '').trim().toUpperCase(),
      p_court_id: options.courtId ? String(options.courtId) : null,
    });
    if (error) {
      console.error('createProfitLearningExperimentFromRecommendation:', error);
      throw error;
    }
    _pbClearFastCache(['demandGrowthIntelligence', 'publicFeaturedCourtHour']);
    return data || {};
  },

  async recordProfitLearningFacebookPublication(experimentId, occurrenceIds = [], metadata = {}) {
    if (!(await _pbHasAuthSession())) {
      throw new Error('An authenticated owner session is required to record a Facebook promotion.');
    }
    const ids = [...new Set((occurrenceIds || []).map(String).filter(Boolean))];
    if (!ids.length) throw new Error('Choose at least one promoted occurrence.');
    const { data, error } = await _sb.rpc('record_profit_learning_facebook_publication', {
      p_experiment_id: experimentId,
      p_occurrence_ids: ids,
      p_metadata: metadata || {},
    });
    if (error) {
      console.error('recordProfitLearningFacebookPublication:', error);
      throw error;
    }
    _pbClearFastCache(['demandGrowthIntelligence', 'publicFeaturedCourtHour']);
    return data || {};
  },

  async finalizeProfitLearningOccurrenceOutcomes(experimentId) {
    if (!(await _pbHasAuthSession())) {
      throw new Error('An authenticated owner session is required to refresh growth-test outcomes.');
    }
    const { data, error } = await _sb.rpc('finalize_profit_learning_occurrence_outcomes', {
      p_experiment_id: experimentId,
    });
    if (error) {
      console.error('finalizeProfitLearningOccurrenceOutcomes:', error);
      throw error;
    }
    _pbClearFastCache(['demandGrowthIntelligence']);
    return data || {};
  },

  async getProfitLearningExperimentResults(experimentId) {
    if (!(await _pbHasAuthSession())) {
      throw new Error('An authenticated owner session is required to view growth-test results.');
    }
    const { data, error } = await _sb.rpc('get_profit_learning_experiment_results', {
      p_experiment_id: experimentId,
    });
    if (error) {
      console.error('getProfitLearningExperimentResults:', error);
      throw error;
    }
    return data || {};
  },

  async endProfitLearningExperiment(experimentId) {
    if (!(await _pbHasAuthSession())) {
      throw new Error('An authenticated owner session is required to end a protected growth test.');
    }
    const { data, error } = await _sb.rpc('end_profit_learning_experiment', {
      p_experiment_id: experimentId,
    });
    if (error) {
      console.error('endProfitLearningExperiment:', error);
      throw error;
    }
    _pbClearFastCache(['demandGrowthIntelligence', 'publicFeaturedCourtHour']);
    return data || {};
  },

  async createDemandCampaignFromRecommendation(recommendationId, options = {}) {
    if (!(await _pbHasAuthSession())) {
      throw new Error('An authenticated owner session is required to apply a demand recommendation.');
    }
    const { data, error } = await _sb.rpc('create_demand_campaign_from_recommendation', {
      p_recommendation_id: String(recommendationId || '').trim().toUpperCase(),
      p_court_id: options.courtId ? String(options.courtId) : null,
    });
    if (error) {
      console.error('createDemandCampaignFromRecommendation:', error);
      throw error;
    }
    _pbClearFastCache([
      'demandGrowthIntelligence',
      'publicDemandCampaignSlotOffers',
      'publicDemandCampaignFeaturedOffers',
    ]);
    return data || {};
  },

  async endDemandCampaign(campaignId) {
    if (!(await _pbHasAuthSession())) {
      throw new Error('An authenticated owner session is required to end a demand campaign.');
    }
    const { data, error } = await _sb.rpc('end_demand_campaign', {
      p_campaign_id: campaignId,
    });
    if (error) {
      console.error('endDemandCampaign:', error);
      throw error;
    }
    _pbClearFastCache([
      'demandGrowthIntelligence',
      'publicDemandCampaignSlotOffers',
      'publicDemandCampaignFeaturedOffers',
    ]);
    return data || {};
  },

  async applyMatchingDemandCampaign(bookingRefs, options = {}) {
    const client = options.asHost === true ? _sb : _publicBookingSb;
    const refs = Array.isArray(bookingRefs) ? bookingRefs.map(String) : [];
    const { data, error } = await client.rpc('apply_matching_demand_campaign', {
      p_booking_refs: refs,
    });
    if (error) {
      console.error('applyMatchingDemandCampaign:', error);
      throw error;
    }
    _pbClearFastCache([
      'bookings',
      'publicBookingSlots',
      'publicDemandCampaignSlotOffers',
      'publicDemandCampaignFeaturedOffers',
    ]);
    return data || { applied: false };
  },

  // Host booking history is intentionally separate from getBookings(). The
  // public booking page must never be promoted to a general private-data
  // surface just because a host is signed in. The RPC derives ownership from
  // auth.uid() and only returns rows belonging to that active host account.
  async getMyHostBookings() {
    if (!(await _pbHasAuthSession())) {
      throw new Error('Your host session has expired. Please log in again.');
    }
    const { data, error } = await _sb.rpc('get_my_host_bookings');
    if (error) {
      console.error('getMyHostBookings:', error);
      throw error;
    }
    return (data || []).map(rowToBooking);
  },

  async addBooking(booking) {
    const client = bookingMutationClient(booking);
    const returnInsertedBooking = !isBookingHoldWrite(booking);

    // Customer and host reservations may insert a tightly constrained hold,
    // but hardened RLS intentionally limits which booking rows they can read.
    // Requesting a representation here turns the insert into INSERT ...
    // RETURNING and makes Postgres apply SELECT policy to the new row. Holds
    // already own their reference, and use the database clock for created_at,
    // so they do not need a private representation returned here.
    const insertBookingRow = async value => {
      const query = client.from('bookings').insert(value);
      return returnInsertedBooking
        ? query.select('ref, created_at').single()
        : query;
    };

    // Check for slot conflicts before inserting
    const { data: existing } = await client
      .from('bookings')
      .select('ref, status, slots, created_at')
      .eq('court_id', booking.courtId)
      .eq('date', booking.date)
      .neq('status', 'cancelled')
      .neq('status', 'forfeited');

    if (hasSlotConflict(existing, booking)) {
      throw new Error('One or more time slots are no longer available. Please refresh and choose a different time.');
    }

    const row = bookingToRow(booking);
    let { data, error } = await insertBookingRow(row);
    if (error && isMissingOptionalBookingColumnError(error) && !booking.hostBooking) {
      ({ data, error } = await insertBookingRow(withoutOptionalBookingColumns(row)));
    }
    if (error) { console.error('addBooking:', error); throw error; }
    _pbClearFastCache(['bookings', 'publicBookingSlots', 'publicDemandCampaignFeaturedOffers']);
    return {
      ref: data?.ref || booking.ref,
      createdAt: data?.created_at || booking.createdAt || null,
    };
  },

  async getBookingByRef(ref) {
    if (!(await _pbCanReadPrivateData())) return null;
    const { data, error } = await _sb.from('bookings').select('*').eq('ref', ref).single();
    if (error) { console.error('getBookingByRef:', error); return null; }
    return rowToBooking(data);
  },

  // Every court of one reservation, read straight from the database. Emails and
  // status changes must cover the whole group, so a failure throws instead of
  // returning fewer courts.
  async getBookingsByGroupRef(groupRef) {
    const key = String(groupRef || '').trim();
    if (!key) return [];
    if (!(await _pbCanReadPrivateData())) return [];
    const { data, error } = await _sb.from('bookings').select('*').eq('booking_group_ref', key);
    if (error) { console.error('getBookingsByGroupRef:', error); throw error; }
    return (data || []).map(rowToBooking);
  },

  // ---- BOOKING VOUCHERS ----
  async getVouchers() {
    const { data, error } = await _sb.from('vouchers').select('*').order('created_at', { ascending: false });
    if (error) { console.error('getVouchers:', error); throw error; }
    return data || [];
  },

  async saveVoucher(voucher) {
    const row = {
      code: String(voucher.code || '').trim().toUpperCase(),
      name: String(voucher.name || '').trim(),
      description: String(voucher.description || '').trim() || null,
      discount_type: voucher.discountType,
      discount_value: Number(voucher.discountValue),
      max_discount: voucher.maxDiscount == null || voucher.maxDiscount === '' ? null : Number(voucher.maxDiscount),
      minimum_spend: Number(voucher.minimumSpend || 0),
      usage_limit: voucher.usageLimit == null || voucher.usageLimit === '' ? null : Number(voucher.usageLimit),
      applicable_court_ids: Array.isArray(voucher.courtIds) ? voucher.courtIds.map(String) : [],
      starts_at: voucher.startsAt || null,
      ends_at: voucher.endsAt || null,
      active: voucher.active !== false,
      archived_at: voucher.archivedAt || null,
    };
    const request = voucher.id
      ? _sb.from('vouchers').update(row).eq('id', voucher.id)
      : _sb.from('vouchers').insert(row);
    const { data, error } = await request.select('*').single();
    if (error) { console.error('saveVoucher:', error); throw error; }
    return data;
  },

  async setVoucherActive(id, active) {
    const { data, error } = await _sb.from('vouchers').update({ active: !!active }).eq('id', id).select('*').single();
    if (error) { console.error('setVoucherActive:', error); throw error; }
    return data;
  },

  async getVoucherRedemptions(voucherId = null) {
    let query = _sb.from('voucher_redemptions').select('*').order('created_at', { ascending: false }).limit(500);
    if (voucherId) query = query.eq('voucher_id', voucherId);
    const { data, error } = await query;
    if (error) { console.error('getVoucherRedemptions:', error); throw error; }
    return data || [];
  },

  async applyBookingVoucher(code, bookingRefs, options = {}) {
    const client = options.asHost === true ? _sb : _publicBookingSb;
    const { data, error } = await client.rpc('apply_booking_voucher', {
      p_code: String(code || '').trim().toUpperCase(),
      p_booking_refs: bookingRefs,
    });
    if (error) throw error;
    _pbClearFastCache(['bookings', 'publicBookingSlots']);
    return data;
  },

  async removeBookingVoucher(bookingRefs, options = {}) {
    const client = options.asHost === true ? _sb : _publicBookingSb;
    const { data, error } = await client.rpc('remove_booking_voucher', { p_booking_refs: bookingRefs });
    if (error) throw error;
    _pbClearFastCache(['bookings', 'publicBookingSlots']);
    return data;
  },

  async finalizeBookingVoucher(bookingRefs, customerEmail, options = {}) {
    const client = options.asHost === true ? _sb : _publicBookingSb;
    const { error } = await client.rpc('finalize_booking_voucher', {
      p_booking_refs: bookingRefs,
      p_customer_email: customerEmail,
    });
    if (error) throw error;
  },

  async updateBooking(ref, updates, options = {}) {
    const client = bookingMutationClient(updates, options);

    // Hardened production RLS intentionally prevents anonymous clients from
    // selecting private booking rows. PostgreSQL also needs SELECT visibility
    // to target a direct UPDATE, so public holds are finalized through narrow
    // security-definer RPCs that validate the hold and expose no private row.
    if (client === _publicBookingSb) {
      const cancelling = updates.status === 'cancelled';
      const { data, error } = cancelling
        ? await _publicBookingSb.rpc('cancel_public_booking_hold', {
            p_ref: ref,
          })
        : await _publicBookingSb.rpc('finalize_public_booking_hold', {
            p_ref: ref,
            p_full_name: updates.fullName,
            p_contact_number: updates.contactNumber,
            p_email: updates.email,
            p_payment_method: updates.paymentMethod,
            p_payment_reference: updates.gcashRef || '',
            p_downpayment: updates.downpayment,
          });
      if (error) { console.error('updateBooking public hold:', error); throw error; }
      if (!data?.ref) {
        const denied = new Error(`Booking ${ref} was not updated. It may have expired or changed.`);
        denied.code = 'BOOKING_UPDATE_NOT_ALLOWED';
        throw denied;
      }
      _pbClearFastCache(['bookings', 'publicBookingSlots', 'publicDemandCampaignFeaturedOffers']);
      return data;
    }

    // Map only the fields provided (camelCase → snake_case)
    const row = {};
    if (updates.status    !== undefined) row.status = updates.status;
    if (updates.groupRef  !== undefined) row.booking_group_ref = updates.groupRef;
    if (updates.fullName  !== undefined) row.full_name = updates.fullName;
    if (updates.contactNumber !== undefined) row.contact_number = updates.contactNumber;
    if (updates.email     !== undefined) row.email = updates.email;
    if (updates.total     !== undefined) row.total = updates.total;
    if (updates.paymentMethod !== undefined) row.payment_method = updates.paymentMethod;
    if (updates.receivedAccount !== undefined) row.received_account = receivedAccountForBooking(updates);
    else if (updates.paymentMethod !== undefined) row.received_account = receivedAccountForBooking(updates);
    if (updates.paymentStatus !== undefined) row.payment_status = updates.paymentStatus;
    if (updates.paymentFlow !== undefined) row.payment_flow = updates.paymentFlow;
    if (updates.paymentProvider !== undefined) row.payment_provider = updates.paymentProvider;
    if (updates.paymentSessionId !== undefined) row.payment_session_id = updates.paymentSessionId;
    if (updates.paymentCheckoutUrl !== undefined) row.payment_checkout_url = updates.paymentCheckoutUrl;
    if (updates.paidAt !== undefined) row.paid_at = updates.paidAt;
    if (updates.gcashRef !== undefined) row.gcash_ref = updates.gcashRef;
    if (updates.downpayment !== undefined) row.downpayment = updates.downpayment;
    if (updates.balanceDueAt !== undefined) row.balance_due_at = updates.balanceDueAt;
    if (updates.forfeitedAt !== undefined) row.forfeited_at = updates.forfeitedAt;
    if (updates.forfeitureReason !== undefined) row.forfeiture_reason = updates.forfeitureReason;
    if (updates.hostBooking !== undefined) row.host_booking = !!updates.hostBooking;
    if (updates.hostUserId !== undefined) row.host_user_id = updates.hostUserId;
    if (updates.hostName !== undefined) row.host_name = updates.hostName;
    if (updates.hostEmail !== undefined) row.host_email = updates.hostEmail;
    if (updates.createdVia !== undefined) row.created_via = updates.createdVia;
    if (updates.createdByUserId !== undefined) row.created_by_user_id = updates.createdByUserId;
    if (updates.createdByRole !== undefined) row.created_by_role = updates.createdByRole;
    if (updates.createdByName !== undefined) row.created_by_name = updates.createdByName;
    if (updates.createdByEmail !== undefined) row.created_by_email = updates.createdByEmail;
    if (updates.date !== undefined) row.date = updates.date;
    if (updates.startTime !== undefined) row.start_time = updates.startTime;
    if (updates.endTime !== undefined) row.end_time = updates.endTime;
    if (updates.duration !== undefined) row.duration = updates.duration;
    if (updates.slots !== undefined) row.slots = updates.slots;
    if (updates.billedAt !== undefined) row.billed_at = updates.billedAt;
    if (updates.weeklyFeeId !== undefined) row.weekly_fee_id = updates.weeklyFeeId;
    if (updates.confirmationEmailId !== undefined) row.confirmation_email_id = updates.confirmationEmailId;
    if (updates.confirmationEmailSentAt !== undefined) row.confirmation_email_sent_at = updates.confirmationEmailSentAt;
    if (updates.confirmationEmailLastEvent !== undefined) row.confirmation_email_last_event = updates.confirmationEmailLastEvent;
    let { data, error } = await client.from('bookings').update(row).eq('ref', ref).select('ref');
    if (error && isMissingOptionalBookingColumnError(error) && !updates.hostBooking && updates.createdVia !== 'host') {
      ({ data, error } = await client.from('bookings').update(withoutOptionalBookingColumns(row)).eq('ref', ref).select('ref'));
    }
    if (error) { console.error('updateBooking:', error); throw error; }
    if (!Array.isArray(data) || data.length === 0) {
      const denied = new Error(`Booking ${ref} was not updated. It may have expired or this account does not have permission to change it.`);
      denied.code = 'BOOKING_UPDATE_NOT_ALLOWED';
      console.error('updateBooking:', denied);
      throw denied;
    }
    _pbClearFastCache(['bookings', 'publicBookingSlots', 'publicDemandCampaignFeaturedOffers']);
  },

  async rescheduleBookingGroup(refs, updates) {
    const bookingRefs = [...new Set((Array.isArray(refs) ? refs : []).map(String).filter(Boolean))];
    if (!bookingRefs.length) throw new Error('No booking references were supplied.');

    const { data, error } = await _sb.rpc('reschedule_booking_group', {
      p_booking_refs: bookingRefs,
      p_new_date: updates.date,
      p_start_hour: Number((updates.slots || [])[0]),
      p_duration: Number(updates.duration),
      p_new_court_id: updates.courtId ? String(updates.courtId) : null,
    });
    if (error) { console.error('rescheduleBookingGroup:', error); throw error; }
    _pbClearFastCache(['bookings', 'publicBookingSlots', 'publicDemandCampaignFeaturedOffers']);
    return data;
  },

  // Per-court reschedule: each entry moves one court row of a reservation to
  // its own date, start hour and (optionally) court. All moves are checked and
  // applied together by the database; paid hours and money fields never change.
  async rescheduleBookingItems(moves) {
    const list = (Array.isArray(moves) ? moves : []).map(move => ({
      ref: String(move?.ref || ''),
      date: move?.date,
      start_hour: Number(move?.startHour),
      court_id: move?.courtId ? String(move.courtId) : null,
    }));
    if (!list.length) throw new Error('Choose at least one court to reschedule.');
    const { data, error } = await _sb.rpc('reschedule_booking_items', { p_moves: list });
    if (error) { console.error('rescheduleBookingItems:', error); throw error; }
    _pbClearFastCache(['bookings', 'publicBookingSlots', 'publicDemandCampaignFeaturedOffers']);
    return data;
  },

  // Stamp a set of bookings as billed on a given weekly statement (idempotent
  // audit trail; a booking is only ever billed once).
  async markBookingsBilled(refs, weeklyFeeId) {
    if (!Array.isArray(refs) || refs.length === 0) return;
    const { error } = await _sb.from('bookings')
      .update({ billed_at: new Date().toISOString(), weekly_fee_id: weeklyFeeId })
      .in('ref', refs);
    if (error) { console.error('markBookingsBilled:', error); throw error; }
    _pbClearFastCache(['bookings']);
  },

  async deleteBooking(ref) {
    const { error } = await _sb.from('bookings').delete().eq('ref', ref);
    if (error) { console.error('deleteBooking:', error); throw error; }
    _pbClearFastCache(['bookings', 'publicBookingSlots', 'publicDemandCampaignFeaturedOffers']);
  },

  async voidDeleteBookingGroup(ref, reason) {
    const { data, error } = await _sb.rpc('void_delete_booking_group', {
      p_booking_ref: ref,
      p_reason: reason,
    });
    if (error) { console.error('voidDeleteBookingGroup:', error); throw error; }
    _pbClearFastCache(['bookings', 'publicBookingSlots', 'publicDemandCampaignFeaturedOffers']);
    return data || null;
  },

  async getDeletedBookingArchive(filters = {}) {
    const opts = filters || {};
    let query = _sb
      .from('deleted_booking_archive')
      .select('*')
      .order('deleted_at', { ascending: false })
      .limit(Number(opts.limit || 250));
    if (opts.status) query = query.eq('recovery_status', opts.status);
    if (opts.bookingRef) query = query.eq('booking_ref', opts.bookingRef);
    const { data, error } = await query;
    if (error) { console.error('getDeletedBookingArchive:', error); throw error; }
    return (data || []).map(rowToDeletedBookingArchive);
  },

  async restoreDeletedBookingArchive(id) {
    const { data, error } = await _sb.rpc('restore_deleted_booking_archive', { p_archive_id: id });
    if (error) { console.error('restoreDeletedBookingArchive:', error); throw error; }
    _pbClearFastCache(['bookings', 'publicBookingSlots', 'publicDemandCampaignFeaturedOffers']);
    return data ? rowToBooking(data) : null;
  },

  // ---- OPEN PLAY REGISTRATIONS ----
  async getOpenPlayRegistrations() {
    if (!(await _pbCanReadPrivateData())) return [];
    return _pbCached('openPlayRegistrations', {}, PB_FAST_CACHE_MS.openPlay, async () => {
      const { data, error } = await _sb.from('open_play_registrations').select('*').order('created_at', { ascending: false });
      if (error) { console.error('getOpenPlayRegistrations:', error); return []; }
      return data;
    });
  },

  async addOpenPlayRegistration(reg) {
    const method = normalizePaymentKey(reg.paymentMethod, 'cash');
    if (PB_DIGITAL_PAYMENT_METHODS.includes(method)) {
      const receiptVerificationId = Number(reg.receiptVerificationId);
      if (!Number.isSafeInteger(receiptVerificationId) || receiptVerificationId <= 0) {
        throw new Error('The receipt verification expired or is incomplete. Please upload the receipt again.');
      }
      const result = await _invokeEdgeFunction('verify-gcash-receipt', {
        action: 'persist_open_play_registration',
        registration: {
          fullName: reg.fullName,
          courtId: String(reg.courtId),
          courtName: reg.courtName,
          date: reg.date,
          hour: reg.hour,
          timeLabel: reg.timeLabel,
          paymentType: reg.paymentType,
          paymentMethod: method,
          gcashRef: reg.gcashRef || null,
          amount: reg.amount,
          receiptVerificationId,
          receiptImageUrl: reg.receiptImageUrl || null,
          receiptImageHash: reg.receiptImageHash || null,
        },
      }, { preferDirect: true });
      const saved = result?.registration || result?.data ||
        (result?.id ? result : null);
      if (!result?.ok || !saved?.id) {
        throw new Error(result?.error || 'Open Play registration was not saved.');
      }
      _pbClearFastCache(['openPlayRegistrations', 'openPlayCount', 'openPlayCounts']);
      return saved;
    }

    const { data, error } = await _sb.from('open_play_registrations').insert({
      full_name: reg.fullName,
      court_id: String(reg.courtId),
      court_name: reg.courtName,
      date: reg.date,
      hour: reg.hour,
      time_label: reg.timeLabel,
      payment_type: reg.paymentType,
      payment_method: reg.paymentMethod || 'cash',
      gcash_ref: reg.gcashRef || null,
      payment_status: reg.paymentStatus || 'pending',
      amount: reg.amount,
      receipt_image_url: reg.receiptImageUrl || null,
      receipt_image_hash: reg.receiptImageHash || null,
      receipt_phash: reg.receiptPhash || null,
      receipt_status: reg.receiptStatus || 'none',
      receipt_flags: reg.receiptFlags || [],
      receipt_extracted: reg.receiptExtracted || null,
      receipt_confidence: reg.receiptConfidence ?? null,
      receipt_verified_at: reg.receiptVerifiedAt || null,
      created_at: new Date().toISOString(),
    }).select('id,court_id,date,payment_status').single();
    if (error) { console.error('addOpenPlayRegistration:', error); throw error; }
    _pbClearFastCache(['openPlayRegistrations', 'openPlayCount', 'openPlayCounts']);
    return data;
  },

  async updateOpenPlayRegistration(id, updates) {
    const row = {};
    if (updates.paymentStatus !== undefined) row.payment_status = updates.paymentStatus;
    if (updates.gcashRef      !== undefined) row.gcash_ref      = updates.gcashRef;
    if (updates.receiptImageUrl !== undefined) row.receipt_image_url = updates.receiptImageUrl;
    if (updates.receiptImageHash !== undefined) row.receipt_image_hash = updates.receiptImageHash;
    if (updates.receiptPhash !== undefined) row.receipt_phash = updates.receiptPhash;
    if (updates.receiptStatus !== undefined) row.receipt_status = updates.receiptStatus;
    if (updates.receiptFlags !== undefined) row.receipt_flags = updates.receiptFlags;
    if (updates.receiptExtracted !== undefined) row.receipt_extracted = updates.receiptExtracted;
    if (updates.receiptConfidence !== undefined) row.receipt_confidence = updates.receiptConfidence;
    if (updates.receiptVerifiedAt !== undefined) row.receipt_verified_at = updates.receiptVerifiedAt;
    const { error } = await _sb.from('open_play_registrations').update(row).eq('id', id);
    if (error) { console.error('updateOpenPlayRegistration:', error); throw error; }
    _pbClearFastCache(['openPlayRegistrations', 'openPlayCount', 'openPlayCounts']);
  },

  async getOpenPlayCountForDate(date, courtId = null) {
    return _pbCached('openPlayCount', { date, courtId: courtId || '' }, PB_FAST_CACHE_MS.openPlay, async () => {
      const { data: securedCount, error: securedCountError } = await _sb.rpc(
        'count_open_play_registrations',
        {
          p_date: date,
          p_court_id: courtId ? String(courtId) : null,
        }
      );
      if (!securedCountError) return Number(securedCount || 0);

      // Keep the pre-migration site working while the secured count RPC rolls
      // out. Once available, the RPC also serves logged-in hosts without
      // exposing player or payment columns.
      let query = _sb.from('open_play_registrations')
        .select('id', { count: 'exact', head: true })
        .eq('date', date)
        .or('payment_status.is.null,payment_status.neq.rejected');
      if (courtId) query = query.eq('court_id', String(courtId));
      const { count, error } = await query;
      if (error) {
        console.error('getOpenPlayCountForDate:', securedCountError, error);
        return 0;
      }
      return count || 0;
    });
  },

  async getOpenPlayCountsForDate(date) {
    return _pbCached('openPlayCounts', { date }, PB_FAST_CACHE_MS.openPlay, async () => {
      const { data, error } = await _sb.rpc('public_open_play_counts', { p_date: date });
      if (error) { console.error('public_open_play_counts:', error); return {}; }
      return (data || []).reduce((counts, row) => {
        const key = String(row.court_id || '');
        counts[key] = Number(row.player_count || 0);
        return counts;
      }, {});
    });
  },

  async deleteOpenPlayRegistration(id) {
    const { error } = await _sb.from('open_play_registrations').delete().eq('id', id);
    if (error) console.error('deleteOpenPlayRegistration:', error);
    _pbClearFastCache(['openPlayRegistrations', 'openPlayCount', 'openPlayCounts']);
  },

  // ---- OPEN PLAY HOSTS ----
  async getOpenPlayHostApplications() {
    const { data, error } = await _sb.from('open_play_host_applications').select('*').order('created_at', { ascending: false });
    if (error) { console.error('getOpenPlayHostApplications:', error); return []; }
    return (data || []).map(rowToOpenPlayHostApplication);
  },

  async addOpenPlayHostApplication(app) {
    if (app.password || app.validIdBase64) {
      return this.submitOpenPlayHostSignup(app);
    }
    const row = {
      ...hostApplicationToRow(app),
      status: 'pending',
      created_at: new Date().toISOString(),
    };
    let { error } = await _sb.from('open_play_host_applications').insert(row);
    if (error && /gcash_number|valid_id_|host_user_id/i.test(error.message || '')) {
      const fallback = {
        full_name: row.full_name,
        contact_number: row.contact_number,
        email: row.email,
        preferred_schedule: row.preferred_schedule,
        notes: row.notes,
        status: row.status,
        created_at: row.created_at,
      };
      ({ error } = await _sb.from('open_play_host_applications').insert(fallback));
    }
    if (error) { console.error('addOpenPlayHostApplication:', error); throw error; }
  },

  async submitOpenPlayHostSignup(app) {
    const data = await _invokeEdgeFunction('host-application', {
      action: 'signup',
      fullName: app.fullName,
      contactNumber: app.contactNumber,
      email: app.email,
      password: app.password,
      gcashNumber: app.gcashNumber,
      validIdBase64: app.validIdBase64,
      validIdFileName: app.validIdFileName,
      validIdFileType: app.validIdFileType,
      validIdFileSize: app.validIdFileSize,
      notes: app.notes || '',
    }, { preferDirect: true });
    if (data?.error) throw new Error(data.error);
    return data;
  },

  async getOpenPlayHostIdSignedUrl(applicationId) {
    const data = await _invokeEdgeFunction('host-application', { action: 'sign-valid-id', applicationId }, { preferDirect: true });
    if (!data?.url) throw new Error(data?.error || 'No valid ID available.');
    return data.url;
  },

  async updateOpenPlayHostApplication(id, updates) {
    const row = {};
    if (updates.status !== undefined) row.status = updates.status;
    if (updates.reviewNote !== undefined) row.review_note = updates.reviewNote;
    if (updates.reviewedBy !== undefined) row.reviewed_by = updates.reviewedBy;
    if (updates.reviewedAt !== undefined) row.reviewed_at = updates.reviewedAt;
    const { data, error } = await _sb.from('open_play_host_applications').update(row).eq('id', id).select('*').single();
    if (error) { console.error('updateOpenPlayHostApplication:', error); throw error; }
    return data ? rowToOpenPlayHostApplication(data) : null;
  },

  async reviewOpenPlayHostApplication(id, status, reviewNote = '') {
    const data = await _invokeEdgeFunction('host-application', { action: 'review', applicationId: id, status, reviewNote }, { preferDirect: true });
    if (data?.error) throw new Error(data.error);
    if (!data?.ok) throw new Error('Host review did not return a successful activation result.');
    return data;
  },

  async repairOpenPlayHostActivation(id) {
    const data = await _invokeEdgeFunction('host-application', {
      action: 'repair-activation',
      applicationId: id,
    }, { preferDirect: true });
    if (data?.error) throw new Error(data.error);
    if (!data?.ok) throw new Error('Host login repair did not complete successfully.');
    return data;
  },

  async getOpenPlayHostSessions() {
    const { data, error } = await _sb.from('open_play_host_sessions').select('*').order('date', { ascending: true }).order('start_hour', { ascending: true });
    if (error) { console.error('getOpenPlayHostSessions:', error); return []; }
    return (data || []).map(rowToOpenPlayHostSession);
  },

  async createOpenPlayHostSession(session) {
    const { data, error } = await _sb.from('open_play_host_sessions').insert(hostSessionToRow(session)).select('*').single();
    if (error) { console.error('createOpenPlayHostSession:', error); throw error; }
    return rowToOpenPlayHostSession(data);
  },

  async updateOpenPlayHostSession(id, updates) {
    const row = {};
    if (updates.status !== undefined) row.status = updates.status;
    if (updates.title !== undefined) row.title = updates.title;
    if (updates.date !== undefined) row.date = updates.date;
    if (updates.startHour !== undefined) row.start_hour = updates.startHour;
    if (updates.endHour !== undefined) row.end_hour = updates.endHour;
    if (updates.courtIds !== undefined) row.court_ids = updates.courtIds;
    if (updates.courtNames !== undefined) row.court_names = updates.courtNames;
    if (updates.maxPlayers !== undefined) row.max_players = updates.maxPlayers;
    if (updates.feePerPlayer !== undefined) row.fee_per_player = updates.feePerPlayer;
    if (updates.notes !== undefined) row.notes = updates.notes;
    if (updates.paymentInstructions !== undefined) row.payment_instructions = updates.paymentInstructions;
    const { data, error } = await _sb.from('open_play_host_sessions').update(row).eq('id', id).select('*').single();
    if (error) { console.error('updateOpenPlayHostSession:', error); throw error; }
    return data ? rowToOpenPlayHostSession(data) : null;
  },

  async getOpenPlayHostSessionRegistrations(sessionId = null) {
    let query = _sb.from('open_play_host_session_registrations').select('*').order('created_at', { ascending: false });
    if (sessionId) query = query.eq('session_id', sessionId);
    const { data, error } = await query;
    if (error) { console.error('getOpenPlayHostSessionRegistrations:', error); return []; }
    return (data || []).map(rowToOpenPlayHostSessionRegistration);
  },

  async getOpenPlayHostSessionRegistrationCount(sessionId) {
    const { data, error } = await _sb.rpc('count_open_play_host_session_registrations', { p_session_id: sessionId });
    if (error) { console.error('getOpenPlayHostSessionRegistrationCount:', error); return 0; }
    return Number(data || 0);
  },

  async addOpenPlayHostSessionRegistration(reg) {
    const method = normalizePaymentKey(reg.paymentMethod, 'gcash');
    const digital = PB_DIGITAL_PAYMENT_METHODS.includes(method) && Number(reg.amount || 0) > 0;
    const receiptVerificationId = Number(reg.receiptVerificationId);
    if (
      digital &&
      (!Number.isSafeInteger(receiptVerificationId) || receiptVerificationId <= 0)
    ) {
      throw new Error('The receipt verification expired or is incomplete. Please upload the receipt again.');
    }
    if (digital) {
      const result = await _invokeEdgeFunction('verify-gcash-receipt', {
        action: 'persist_host_session_registration',
        registration: {
          sessionId: reg.sessionId,
          fullName: reg.fullName,
          contactNumber: reg.contactNumber || null,
          paymentMethod: method,
          gcashRef: reg.gcashRef || null,
          amount: reg.amount || 0,
          receiptVerificationId,
          receiptImageUrl: reg.receiptImageUrl || null,
          receiptImageHash: reg.receiptImageHash || null,
        },
      }, { preferDirect: true });
      const saved = result?.registration || result?.data ||
        (result?.id ? result : null);
      if (!result?.ok || !saved?.id) {
        throw new Error(result?.error || 'Host-session registration was not saved.');
      }
      return rowToOpenPlayHostSessionRegistration(saved);
    }

    const insertRow = {
      session_id: reg.sessionId,
      full_name: reg.fullName,
      contact_number: reg.contactNumber || null,
      payment_method: method,
      gcash_ref: reg.gcashRef || null,
      payment_status: reg.paymentStatus || 'pending',
      amount: reg.amount || 0,
      receipt_image_url: reg.receiptImageUrl || null,
      receipt_image_hash: reg.receiptImageHash || null,
      receipt_phash: reg.receiptPhash || null,
      receipt_status: reg.receiptStatus || 'none',
      receipt_flags: reg.receiptFlags || [],
      receipt_extracted: reg.receiptExtracted || null,
      receipt_confidence: reg.receiptConfidence ?? null,
      receipt_verified_at: reg.receiptVerifiedAt || null,
    };
    const { data, error } = await _sb.from('open_play_host_session_registrations')
      .insert(insertRow);
    if (error) {
      console.error('addOpenPlayHostSessionRegistration:', error);
      throw error;
    }
    return rowToOpenPlayHostSessionRegistration(data?.[0] || insertRow);
  },

  // ---- OPEN PLAY ROTATION ----
  async getOpenPlayGameSessions() {
    const { data, error } = await _sb.from('open_play_game_sessions').select('*').order('date', { ascending: false }).order('created_at', { ascending: false });
    if (error) { console.error('getOpenPlayGameSessions:', error); throw error; }
    return data || [];
  },

  async createOpenPlayGameSession(session) {
    const row = {
      date: session.date,
      time_label: session.timeLabel || null,
      court_ids: session.courtIds || [],
      court_names: session.courtNames || [],
      mode: session.mode || 'doubles:balanced',
      status: session.status || 'draft',
      current_round: session.currentRound || 0,
      location: session.location || null,
      settings: session.settings || {},
      share_enabled: session.shareEnabled !== false,
    };
    const { data, error } = await _sb.from('open_play_game_sessions').insert(row).select('*').single();
    if (error) { console.error('createOpenPlayGameSession:', error); throw error; }
    return data;
  },

  async createOrOpenPlayGameSession(session) {
    const { data, error } = await _sb.rpc('create_or_open_play_game_session', {
      p_date: session.date,
      p_time_label: session.timeLabel || null,
      p_court_ids: session.courtIds || [],
      p_court_names: session.courtNames || [],
      p_mode: session.mode || 'doubles:balanced',
    });
    if (!error) return Array.isArray(data) ? data[0] : data;
    const rpcMissing = error.code === 'PGRST202' ||
      /schema cache|could not find the function/i.test(String(error.message || ''));
    if (rpcMissing) {
      throw new Error('Apply the latest Open Play Rotation database migration before creating a session.');
    }
    console.error('createOrOpenPlayGameSession rpc:', error);
    throw error;
  },

  async updateOpenPlayGameSession(id, updates) {
    const row = {};
    if (updates.date !== undefined) row.date = updates.date;
    if (updates.timeLabel !== undefined) row.time_label = updates.timeLabel;
    if (updates.courtIds !== undefined) row.court_ids = updates.courtIds;
    if (updates.courtNames !== undefined) row.court_names = updates.courtNames;
    if (updates.mode !== undefined) row.mode = updates.mode;
    if (updates.status !== undefined) row.status = updates.status;
    if (updates.currentRound !== undefined) row.current_round = updates.currentRound;
    if (updates.location !== undefined) row.location = updates.location || null;
    if (updates.settings !== undefined) row.settings = updates.settings || {};
    if (updates.shareEnabled !== undefined) row.share_enabled = Boolean(updates.shareEnabled);
    const { data, error } = await _sb.from('open_play_game_sessions').update(row).eq('id', id).select('*').single();
    if (error) { console.error('updateOpenPlayGameSession:', error); throw error; }
    return data;
  },

  async transitionOpenPlayGameSession(id, expectedStatus, nextStatus) {
    const { data, error } = await _sb.rpc('transition_open_play_game_session', {
      p_session_id: id,
      p_expected_status: expectedStatus,
      p_next_status: nextStatus,
    });
    if (!error) return Array.isArray(data) ? data[0] : data;
    const rpcMissing = error.code === 'PGRST202' ||
      /schema cache|could not find the function/i.test(String(error.message || ''));
    if (rpcMissing) {
      throw new Error('Apply the latest Open Play Rotation database migration before changing session status.');
    }
    console.error('transitionOpenPlayGameSession rpc:', error);
    throw error;
  },

  async getOpenPlayGamePlayers(sessionId) {
    const { data, error } = await _sb.from('open_play_game_players').select('*').eq('session_id', sessionId).order('seed_order');
    if (error) { console.error('getOpenPlayGamePlayers:', error); throw error; }
    return data || [];
  },

  async replaceOpenPlayGamePlayers(sessionId, players) {
    const normalizedInput = _normalizeOpenPlayGamePlayerRows(players);
    const rpcPayload = normalizedInput.map(player => ({
      id: player.id,
      full_name: player.full_name,
      source_registration_id: player.source_registration_id,
      status: player.status,
      profile: player.profile || {},
    }));
    const { data: rpcData, error: rpcError } = await _sb.rpc('replace_open_play_game_players', {
      p_session_id: sessionId,
      p_players: rpcPayload,
    });
    if (!rpcError) return rpcData || [];
    const rpcMissing = rpcError.code === 'PGRST202' ||
      /schema cache|could not find the function/i.test(String(rpcError.message || ''));
    if (rpcMissing) {
      throw new Error('Apply the latest Open Play Rotation database migration before saving a roster.');
    }
    console.error('replaceOpenPlayGamePlayers rpc:', rpcError);
    throw rpcError;
  },

  async resetOpenPlayGameRoster(sessionId, players) {
    const normalizedInput = _normalizeOpenPlayGamePlayerRows(players);
    const rpcPayload = normalizedInput.map(player => ({
      id: player.id,
      full_name: player.full_name,
      source_registration_id: player.source_registration_id,
      status: player.status,
      profile: player.profile || {},
    }));
    const { data, error } = await _sb.rpc('reset_open_play_game_roster', {
      p_session_id: sessionId,
      p_players: rpcPayload,
    });
    if (!error) return data || [];
    const rpcMissing = error.code === 'PGRST202' ||
      /schema cache|could not find the function/i.test(String(error.message || ''));
    if (rpcMissing) {
      throw new Error('Apply the latest Open Play Rotation database migration before resetting a roster with saved rounds.');
    }
    console.error('resetOpenPlayGameRoster rpc:', error);
    throw error;
  },

  async getOpenPlayGameRounds(sessionId) {
    const { data, error } = await _sb.from('open_play_game_rounds').select('*').eq('session_id', sessionId).order('round_no');
    if (error) { console.error('getOpenPlayGameRounds:', error); throw error; }
    return data || [];
  },

  async addOpenPlayGameRound(round) {
    const row = {
      session_id: round.sessionId,
      round_no: round.roundNo,
      assignments: round.assignments || [],
      queue_snapshot: round.queueSnapshot || [],
      partner_history: round.partnerHistory || {},
      opponent_history: round.opponentHistory || {},
      completed_at: round.completedAt || null,
    };
    const { data: rpcData, error: rpcError } = await _sb.rpc('add_open_play_game_round', {
      p_session_id: row.session_id,
      p_round_no: row.round_no,
      p_assignments: row.assignments,
      p_queue_snapshot: row.queue_snapshot,
      p_partner_history: row.partner_history,
      p_opponent_history: row.opponent_history,
      p_completed_at: row.completed_at,
    });
    if (!rpcError) return Array.isArray(rpcData) ? rpcData[0] : rpcData;
    const rpcMissing = rpcError.code === 'PGRST202' ||
      /schema cache|could not find the function/i.test(String(rpcError.message || ''));
    if (rpcMissing) {
      throw new Error('Apply the latest Open Play Rotation database migration before starting a round.');
    }
    console.error('addOpenPlayGameRound rpc:', rpcError);
    throw rpcError;
  },

  async updateOpenPlayGameRound(id, updates, expected) {
    if (!expected || !Array.isArray(expected.assignments) || !Array.isArray(expected.queueSnapshot)) {
      throw new Error('Reload the live rotation before recording a result or queue change.');
    }
    const assignments = updates.assignments !== undefined ? updates.assignments : expected.assignments;
    const queueSnapshot = updates.queueSnapshot !== undefined ? updates.queueSnapshot : expected.queueSnapshot;
    const { data, error } = await _sb.rpc('update_open_play_game_round', {
      p_round_id: id,
      p_expected_assignments: expected.assignments,
      p_expected_queue_snapshot: expected.queueSnapshot,
      p_assignments: assignments,
      p_queue_snapshot: queueSnapshot,
    });
    if (!error) return Array.isArray(data) ? data[0] : data;
    const rpcMissing = error.code === 'PGRST202' ||
      /schema cache|could not find the function/i.test(String(error.message || ''));
    if (rpcMissing) {
      throw new Error('Apply the latest Open Play Rotation database migration before recording live results.');
    }
    console.error('updateOpenPlayGameRound rpc:', error);
    throw error;
  },

  async deleteLatestOpenPlayGameRound(sessionId) {
    const { data, error } = await _sb.rpc('undo_latest_open_play_game_round', {
      p_session_id: sessionId,
    });
    if (!error) return Array.isArray(data) ? (data[0] || null) : (data || null);
    const rpcMissing = error.code === 'PGRST202' ||
      /schema cache|could not find the function/i.test(String(error.message || ''));
    if (rpcMissing) {
      throw new Error('Apply the latest Open Play Rotation database migration before undoing a round.');
    }
    console.error('deleteLatestOpenPlayGameRound rpc:', error);
    throw error;
  },

  async clearOpenPlayGameRounds(sessionId) {
    const { error } = await _sb.from('open_play_game_rounds').delete().eq('session_id', sessionId);
    if (error) { console.error('clearOpenPlayGameRounds:', error); throw error; }
    await this.updateOpenPlayGameSession(sessionId, { currentRound: 0, status: 'draft' }).catch(() => {});
  },

  // ---- PADDLE RAGE PLAY MANAGER COMPATIBILITY ----
  // These methods back the imported manager while retaining this project's
  // booking, finance, and authentication adapters.
  async setOpenPlayGamePublicShare(sessionId, enabled) {
    const { data, error } = await _sb.rpc('set_open_play_game_public_share', {
      p_session_id: sessionId,
      p_enabled: Boolean(enabled),
    });
    if (error) {
      console.error('setOpenPlayGamePublicShare:', error);
      throw error;
    }
    return data || null;
  },

  async rotateOpenPlayGamePublicShare(sessionId) {
    const { data, error } = await _sb.rpc('rotate_open_play_game_public_share', {
      p_session_id: sessionId,
    });
    if (error) {
      console.error('rotateOpenPlayGamePublicShare:', error);
      throw error;
    }
    return data || null;
  },

  async getPublicOpenPlayGameLiveBoard(shareToken) {
    const token = String(shareToken || '').trim();
    if (!/^[0-9a-f]{64}$/.test(token)) return null;
    const { data, error } = await _sb.rpc('get_public_open_play_game_live_board', {
      p_share_token: token,
    });
    if (error) {
      console.error('getPublicOpenPlayGameLiveBoard:', error);
      throw error;
    }
    return data || null;
  },

  async createOpenPlayGameSession(session) {
    const row = {
      date: session.date,
      time_label: session.timeLabel || null,
      court_ids: session.courtIds || [],
      court_names: session.courtNames || [],
      mode: session.mode || 'smart_random_mixer',
      ranking_mode: normalizeOpenPlayRankingMode(
        session.rankingMode ?? session.ranking_mode ?? 'competitive'
      ),
      status: session.status || 'draft',
      current_round: session.currentRound || 0,
      performance_rating_version: 'pr-performance-v1',
      performance_rating_k: 24,
      performance_rating_scale: 400,
      performance_rating_min_games: 2,
    };
    const { data, error } = await _sb.from('open_play_game_sessions').insert(row).select('*').single();
    if (error) { console.error('createOpenPlayGameSession:', error); throw error; }
    return data;
  },

  async updateOpenPlayGameSession(id, updates) {
    const row = {};
    if (updates.date !== undefined) row.date = updates.date;
    if (updates.timeLabel !== undefined) row.time_label = updates.timeLabel;
    if (updates.courtIds !== undefined) row.court_ids = updates.courtIds;
    if (updates.courtNames !== undefined) row.court_names = updates.courtNames;
    if (updates.mode !== undefined) row.mode = updates.mode;
    if (updates.rankingMode !== undefined || updates.ranking_mode !== undefined) {
      row.ranking_mode = normalizeOpenPlayRankingMode(
        updates.rankingMode ?? updates.ranking_mode
      );
    }
    if (updates.status !== undefined) row.status = updates.status;
    if (updates.currentRound !== undefined) row.current_round = updates.currentRound;
    const { data, error } = await _sb.from('open_play_game_sessions').update(row).eq('id', id).select('*').single();
    if (error) { console.error('updateOpenPlayGameSession:', error); throw error; }
    return data;
  },

  async addOpenPlayGamePlayer(sessionId, player) {
    const skillLevel = normalizeOpenPlaySkillLevel(player.skillLevel ?? player.skill_level);
    const row = {
      session_id: sessionId,
      full_name: player.fullName || player.full_name,
      source_registration_id: player.sourceRegistrationId || player.source_registration_id || null,
      status: player.status || 'active',
      seed_order: Number(player.seedOrder ?? player.seed_order ?? 0),
      skill_level: skillLevel,
      performance_seed_rating: openPlayPerformanceSeed(skillLevel),
    };
    const { data, error } = await _sb.from('open_play_game_players').insert(row).select('*').single();
    if (error) { console.error('addOpenPlayGamePlayer:', error); throw error; }
    return data;
  },

  async updateOpenPlayGamePlayer(id, updates) {
    const row = {};
    if (updates.fullName !== undefined || updates.full_name !== undefined) {
      row.full_name = String(updates.fullName ?? updates.full_name).trim();
    }
    if (updates.skillLevel !== undefined || updates.skill_level !== undefined) {
      row.skill_level = normalizeOpenPlaySkillLevel(updates.skillLevel ?? updates.skill_level);
    }
    const { data, error } = await _sb
      .from('open_play_game_players')
      .update(row)
      .eq('id', id)
      .select('*')
      .single();
    if (error) { console.error('updateOpenPlayGamePlayer:', error); throw error; }
    return data;
  },

  async replaceOpenPlayGamePlayers(sessionId, players) {
    const { error: delError } = await _sb.from('open_play_game_players').delete().eq('session_id', sessionId);
    if (delError) { console.error('replaceOpenPlayGamePlayers delete:', delError); throw delError; }
    if (!players.length) return [];
    const rows = players.map((player, index) => {
      const skillLevel = normalizeOpenPlaySkillLevel(player.skillLevel ?? player.skill_level);
      return {
        session_id: sessionId,
        full_name: player.fullName || player.full_name,
        source_registration_id: player.sourceRegistrationId || player.source_registration_id || null,
        status: player.status || 'active',
        seed_order: index,
        skill_level: skillLevel,
        performance_seed_rating: openPlayPerformanceSeed(skillLevel),
      };
    });
    const { data, error } = await _sb.from('open_play_game_players').insert(rows).select('*').order('seed_order');
    if (error) { console.error('replaceOpenPlayGamePlayers insert:', error); throw error; }
    return data || [];
  },

  async syncOpenPlayGameQueueWaitTimes(sessionId, queuePlayerIds) {
    const { data, error } = await _sb.rpc('sync_open_play_game_queue_wait_times', {
      p_session_id: sessionId,
      p_queue_player_ids: (queuePlayerIds || []).map(String),
    });
    if (error) { console.error('syncOpenPlayGameQueueWaitTimes:', error); throw error; }
    return data || [];
  },

  async addOpenPlayGameRound(round) {
    const row = {
      session_id: round.sessionId,
      round_no: round.roundNo,
      assignments: round.assignments || [],
      queue_snapshot: round.queueSnapshot || [],
      partner_history: round.partnerHistory || {},
      opponent_history: round.opponentHistory || {},
      completed_at: round.completedAt || null,
    };
    const { data, error } = await _sb.from('open_play_game_rounds').insert(row).select('*').single();
    if (error) { console.error('addOpenPlayGameRound:', error); throw error; }
    return data;
  },

  async updateOpenPlayGameRound(id, updates) {
    const row = {};
    if (updates.assignments !== undefined) row.assignments = updates.assignments;
    if (updates.queueSnapshot !== undefined) row.queue_snapshot = updates.queueSnapshot;
    if (updates.partnerHistory !== undefined) row.partner_history = updates.partnerHistory;
    if (updates.opponentHistory !== undefined) row.opponent_history = updates.opponentHistory;
    if (updates.completedAt !== undefined) row.completed_at = updates.completedAt;
    const { data, error } = await _sb.from('open_play_game_rounds').update(row).eq('id', id).select('*').single();
    if (error) { console.error('updateOpenPlayGameRound:', error); throw error; }
    return data;
  },

  async updateOpenPlayGameRoundIfCurrent(id, expected, updates) {
    const { data, error } = await _sb.rpc('update_open_play_game_round_if_current', {
      p_round_id: id,
      p_expected_assignments: expected.assignments || [],
      p_expected_queue_snapshot: expected.queueSnapshot ?? expected.queue_snapshot ?? [],
      p_assignments: updates.assignments || [],
      p_queue_snapshot: updates.queueSnapshot ?? updates.queue_snapshot ?? [],
    });
    if (error) { console.error('updateOpenPlayGameRoundIfCurrent:', error); throw error; }
    return data;
  },

  async replaceOpenPlayGameCourtPlayer(id, expected, replacement) {
    const { data, error } = await _sb.rpc('replace_open_play_game_court_player', {
      p_round_id: id,
      p_expected_assignments: expected.assignments || [],
      p_expected_queue_snapshot: expected.queueSnapshot ?? expected.queue_snapshot ?? [],
      p_court_index: Number(replacement.courtIndex),
      p_team: replacement.team,
      p_slot_index: Number(replacement.slotIndex),
      p_outgoing_player_id: replacement.outgoingPlayerId,
      p_incoming_player_id: replacement.incomingPlayerId || null,
      p_incoming_player_name: replacement.incomingPlayerName || null,
      p_mark_outgoing_removed: replacement.markOutgoingRemoved === true,
    });
    if (error) { console.error('replaceOpenPlayGameCourtPlayer:', error); throw error; }
    return data;
  },

  async correctOpenPlayGameMatchWinner(id, expected, correction) {
    const { data, error } = await _sb.rpc('correct_open_play_game_match_winner', {
      p_round_id: id,
      p_expected_assignments: expected.assignments || [],
      p_court_index: Number(correction.courtIndex),
      p_completed_game_index: correction.completedGameIndex ?? null,
      p_expected_winner: correction.expectedWinner,
      p_new_winner: correction.newWinner,
    });
    if (error) { console.error('correctOpenPlayGameMatchWinner:', error); throw error; }
    return data;
  },

  async deleteLatestOpenPlayGameRound(sessionId) {
    const { data, error } = await _sb.rpc('delete_latest_open_play_game_round_guarded', {
      p_session_id: sessionId,
    });
    if (error) { console.error('deleteLatestOpenPlayGameRound:', error); throw error; }
    return data || null;
  },

  async clearOpenPlayGameRounds(sessionId) {
    const { error } = await _sb.rpc('clear_open_play_game_rounds_guarded', {
      p_session_id: sessionId,
    });
    if (error) { console.error('clearOpenPlayGameRounds:', error); throw error; }
  },

  // ---- BLOCKED DATES ----
  async getBlockedDates() {
    return _pbCached('blockedDates', {}, PB_FAST_CACHE_MS.blockedDates, async () => {
      const { data, error } = await _sb.from('blocked_dates').select('date').order('date');
      if (error) { console.error('getBlockedDates:', error); throw error; }
      return data.map(r => r.date);
    });
  },

  async addBlockedDate(date) {
    const { error } = await _sb.from('blocked_dates').insert({ date, created_at: new Date().toISOString() });
    if (error) console.error('addBlockedDate:', error);
    _pbClearFastCache(['blockedDates', 'publicDemandCampaignFeaturedOffers']);
  },

  async removeBlockedDate(date) {
    const { error } = await _sb.from('blocked_dates').delete().eq('date', date);
    if (error) console.error('removeBlockedDate:', error);
    _pbClearFastCache(['blockedDates', 'publicDemandCampaignFeaturedOffers']);
  },

  // ---- ACCOUNTS ----
  async getAccounts() {
    const { data, error } = await _sb.from('accounts').select('*').order('created_at');
    if (error) { console.error('getAccounts:', error); return []; }
    return data.map(rowToAccount);
  },

  async getHostFinanceAccounts() {
    const { data, error } = await _sb.rpc('get_host_finance_accounts');
    if (error) {
      console.error('getHostFinanceAccounts:', error);
      throw error;
    }
    return (data || []).map(rowToHostFinanceAccount).filter(account => account.id);
  },

  async getHostFinanceBookings(hostUserId) {
    const id = String(hostUserId || '').trim();
    if (!id) throw new Error('A host account is required to load finance bookings.');
    const { data, error } = await _sb.rpc('get_host_finance_bookings', { p_host_user_id: id });
    if (error) {
      console.error('getHostFinanceBookings:', error);
      throw error;
    }
    return (data || []).map(rowToBooking);
  },

  async getHostBookingBalancePaymentHistory(bookingKey) {
    const key = hostBookingBalanceIdentifier(bookingKey, 'Booking reference', 160);
    const { data, error } = await _sb
      .from('host_booking_balance_payments')
      .select(HOST_BOOKING_BALANCE_PAYMENT_HISTORY_COLUMNS)
      .eq('booking_key', key)
      .order('created_at', { ascending: true })
      .order('id', { ascending: true });
    if (error) {
      console.error('getHostBookingBalancePaymentHistory:', error);
      throw new Error(_extractFnError(error, 'Could not load balance payment history'));
    }
    return (data || []).map(rowToHostBookingBalancePayment);
  },

  async getHostBookingBalanceReceiptSignedUrl(paymentId) {
    const id = hostBookingBalanceIdentifier(paymentId, 'Balance payment id', 80);
    const result = await _invokeEdgeFunction('integration-status', {
      api: 'host_booking_balance_payment',
      action: 'receipt_url',
      paymentId: id,
    });
    if (result?.ok === false) {
      throw new Error(result.error || 'Could not load balance payment receipt.');
    }
    const rawUrl = String(result?.url || result?.data?.url || '').trim();
    if (!rawUrl) throw new Error(result?.error || 'No balance payment receipt is available.');
    let url;
    try {
      url = new URL(rawUrl);
    } catch (_) {
      throw new Error('The balance payment receipt link is invalid.');
    }
    if (url.protocol !== 'https:') throw new Error('The balance payment receipt link is not secure.');
    return url.href;
  },

  async saveAccount(account) {
    const { error } = await _sb.from('accounts').upsert(accountToRow(account));
    if (error) { console.error('saveAccount:', error); throw error; }
  },

  async deleteAccount(id) {
    const { error } = await _sb.from('accounts').delete().eq('id', id);
    if (error) console.error('deleteAccount:', error);
  },

  // ---- SETTINGS ----
  async getSettings() {
    return _pbCached('settings', {}, PB_FAST_CACHE_MS.settings, async () => {
      const canReadPrivate = await _pbCanReadPrivateData();
      const request = canReadPrivate
        ? _sb.from('settings').select('*')
        : _sb.rpc('public_settings');
      const { data, error } = await request;
      if (error) { console.error(canReadPrivate ? 'getSettings:' : 'public_settings:', error); throw error; }
      const out = {};
      data.forEach(r => out[r.key] = r.value);
      return out;
    });
  },

  async saveSetting(key, value) {
    const { error } = await _sb.from('settings').upsert({ key, value });
    if (error) { console.error('saveSetting:', error); throw error; }
    _pbClearFastCache(['settings']);
  },

  async getPublicOpenPlayGameSession(sessionId) {
    const { data, error } = await _sb.rpc('get_public_open_play_game_session', {
      p_session_id: sessionId,
    });
    if (!error) return data || null;
    const rpcMissing = error.code === 'PGRST202' ||
      /schema cache|could not find the function/i.test(String(error.message || ''));
    if (rpcMissing) {
      throw new Error('Apply the latest Open Play Rotation parity migration before sharing a live session.');
    }
    console.error('getPublicOpenPlayGameSession rpc:', error);
    throw error;
  },

  async publicCheckInOpenPlayPlayer(sessionId, playerId) {
    const { data, error } = await _sb.rpc('public_check_in_open_play_player', {
      p_session_id: sessionId,
      p_player_id: playerId,
    });
    if (!error) return Array.isArray(data) ? data[0] : data;
    const rpcMissing = error.code === 'PGRST202' ||
      /schema cache|could not find the function/i.test(String(error.message || ''));
    if (rpcMissing) {
      throw new Error('Player self check-in is not available until the latest rotation migration is applied.');
    }
    console.error('publicCheckInOpenPlayPlayer rpc:', error);
    throw error;
  },

  async correctOpenPlayGameResult(roundId, gameId) {
    const { data, error } = await _sb.rpc('correct_open_play_game_result', {
      p_round_id: roundId,
      p_game_id: gameId,
    });
    if (!error) return Array.isArray(data) ? data[0] : data;
    const rpcMissing = error.code === 'PGRST202' ||
      /schema cache|could not find the function/i.test(String(error.message || ''));
    if (rpcMissing) {
      throw new Error('Apply the latest Open Play Rotation parity migration before correcting an older result.');
    }
    console.error('correctOpenPlayGameResult rpc:', error);
    throw error;
  },

  async getOpenPlayGameAllPlayers() {
    const { data, error } = await _sb.from('open_play_game_players').select('*').order('created_at');
    if (error) { console.error('getOpenPlayGameAllPlayers:', error); throw error; }
    return data || [];
  },

  async getOpenPlayGameAllRounds() {
    const { data, error } = await _sb.from('open_play_game_rounds').select('*').order('created_at');
    if (error) { console.error('getOpenPlayGameAllRounds:', error); throw error; }
    return data || [];
  },

  async manageDeviceNotifications(action, data = {}) {
    return _invokeEdgeFunction('manage-device-notifications', { ...data, action });
  },

  async getPaymentReviewNotificationSettings() {
    return _invokeEdgeFunction('manage-payment-review-notification', { action: 'get' });
  },

  async savePaymentReviewNotificationEmail(email) {
    return _invokeEdgeFunction('manage-payment-review-notification', {
      action: 'save',
      email: String(email || ''),
    });
  },

  async sendPaymentReviewNotificationTest() {
    return _invokeEdgeFunction('manage-payment-review-notification', { action: 'test' });
  },

  clearCache(scopes = []) {
    _pbClearFastCache(scopes);
  },

  async expireStaleVerifyingBookings() {
    const { error } = await _sb.rpc('expire_stale_verifying_bookings');
    if (error) console.error('expireStaleVerifyingBookings:', error);
    _pbClearFastCache(['bookings', 'publicBookingSlots', 'publicDemandCampaignFeaturedOffers']);
  },

  async createPaymentSession(payload) {
    if (!SUPABASE_URL || !SUPABASE_ANON_KEY) {
      throw new Error('Supabase configuration missing (SUPABASE_URL / SUPABASE_ANON_KEY).');
    }
    const { data, error } = await _sb.functions.invoke('create-payment-session', { body: payload });
    if (!error && data) return data;

    // Fallback path: direct HTTP call to the function endpoint. This helps diagnose
    // invoke-wrapper issues and still allows checkout if endpoint is reachable.
    try {
      return await _invokePaymentSessionFallback(payload);
    } catch (fallbackErr) {
      const baseReason = _extractFnError(error, 'Failed to send a request to the Edge Function');
      const fbReason = _extractFnError(fallbackErr, 'Fallback call failed');
      console.error('createPaymentSession.invokeError:', error);
      console.error('createPaymentSession.fallbackError:', fallbackErr);
      throw new Error(`${baseReason}. Fallback failed: ${fbReason}`);
    }
  },

  async sendConfirmationEmail(booking, options = {}) {
    if (!booking?.email) return { ok: false, skipped: true, reason: 'No customer email' };
    return _invokeEdgeFunction('send-confirmation-email', _bookingEmailPayload(booking), {
      allowFailure: !!options.allowFailure,
    });
  },

  async sendRescheduleEmail(payload, options = {}) {
    if (!payload?.email) return { ok: false, skipped: true, reason: 'No customer email' };
    return _invokeEdgeFunction('send-reschedule-email', payload, {
      allowFailure: !!options.allowFailure,
    });
  },

  async sendTelegramNotification(payload, options = {}) {
    if (!PB_TELEGRAM_BOOKING_NOTIFICATIONS_ENABLED) {
      return { ok: true, skipped: true, reason: 'Telegram booking notifications are disabled' };
    }
    return _invokeEdgeFunction('send-telegram-notification', payload, {
      allowFailure: options.allowFailure !== false,
    });
  },

  async notifyBookingSubmitted(booking) {
    if (window.PB_USE_LOCAL_DATA) return { ok: true, skipped: true, reason: 'Local data mode' };
    return this.sendTelegramNotification(_telegramBookingPayload(booking, { event: 'new_booking' }), { allowFailure: true });
  },

  async notifyBookingUpdate(booking, event, note = '') {
    if (window.PB_USE_LOCAL_DATA) return { ok: true, skipped: true, reason: 'Local data mode' };
    return this.sendTelegramNotification(_telegramBookingPayload(booking, { type: 'booking_update', event, note }), { allowFailure: true });
  },

  async markHostBookingGroupFullyPaid(bookingRef) {
    const ref = String(bookingRef || '').trim();
    if (!ref) throw new Error('A booking reference is required.');
    const { data, error } = await _sb.rpc('mark_host_booking_group_fully_paid', {
      p_booking_ref: ref,
    });
    if (error) { console.error('markHostBookingGroupFullyPaid:', error); throw error; }
    _pbClearFastCache(['bookings']);
    return data;
  },

  async restoreForfeitedHostBookingAsFullyPaid(bookingRef, reason) {
    const ref = String(bookingRef || '').trim();
    const note = String(reason || '').trim();
    if (!ref) throw new Error('A booking reference is required.');
    if (note.length < 10) throw new Error('Enter a correction reason of at least 10 characters.');
    const { data, error } = await _sb.rpc('restore_forfeited_host_booking_as_fully_paid', {
      p_booking_ref: ref,
      p_reason: note,
    });
    if (error) { console.error('restoreForfeitedHostBookingAsFullyPaid:', error); throw error; }
    _pbClearFastCache(['bookings', 'publicBookingSlots', 'publicDemandCampaignFeaturedOffers']);
    return data;
  },

  async reviewPaymentReceipt(bookingRef, decision, reason = '', options = {}) {
    const normalizedDecision = String(decision || '').trim().toLowerCase();
    if (!['approve', 'reject'].includes(normalizedDecision)) {
      throw new Error('Choose a valid payment-review decision.');
    }
    const result = await _invokeEdgeFunction('review-payment-receipt', {
      bookingRef: String(bookingRef || '').trim(),
      decision: normalizedDecision,
      reason: String(reason || '').trim(),
      manualProviderConfirmation: options?.manualProviderConfirmation === true,
    });
    if (result?.ok) _pbClearFastCache(['bookings']);
    return result;
  },

  async reviewOpenPlayPaymentReceipt(registrationId, decision, reason = '') {
    const id = Number(registrationId);
    const normalizedDecision = String(decision || '').trim().toLowerCase();
    if (!Number.isSafeInteger(id) || id <= 0) {
      throw new Error('Choose a valid Open Play registration.');
    }
    if (!['approve', 'reject'].includes(normalizedDecision)) {
      throw new Error('Choose a valid payment-review decision.');
    }
    const result = await _invokeEdgeFunction('review-payment-receipt', {
      contextType: 'open_play',
      registrationId: id,
      decision: normalizedDecision,
      reason: String(reason || '').trim(),
    });
    if (result?.ok) {
      _pbClearFastCache([
        'openPlayRegistrations',
        'openPlayCount',
        'openPlayCounts',
      ]);
    }
    return result;
  },

  async reviewHostSessionPaymentReceipt(registrationId, decision, reason = '') {
    const id = String(registrationId || '').trim().toLowerCase();
    const normalizedDecision = String(decision || '').trim().toLowerCase();
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id)) {
      throw new Error('Choose a valid host-session registration.');
    }
    if (!['approve', 'reject'].includes(normalizedDecision)) {
      throw new Error('Choose a valid payment-review decision.');
    }
    const result = await _invokeEdgeFunction('review-payment-receipt', {
      contextType: 'host_session',
      registrationId: id,
      decision: normalizedDecision,
      reason: String(reason || '').trim(),
    });
    return result;
  },

  async getIntegrationStatus() {
    return _invokeEdgeFunction('integration-status', { action: 'status' }, { allowFailure: true });
  },

  // Upload the selected court-booking receipt immediately. Verification and
  // booking state changes remain separate until Continue is pressed.
  async stageBookingReceipt(payload) {
    if (!payload?.imageFile) throw new Error('Receipt screenshot is required.');
    const fnUrl = `${SUPABASE_URL.replace(/\/+$/, '')}/functions/v1/verify-gcash-receipt`;
    const imageFile = await _pbPrepareReceiptImage(payload.imageFile);
    const stagePayload = { ...payload, action: 'stage' };
    const form = new FormData();
    form.append('action', 'stage');
    form.append('bookingRef', String(payload.bookingRef || ''));
    form.append('contentType', imageFile.type || payload.contentType || 'image/jpeg');
    try {
      form.append('receipt', imageFile, imageFile.name || 'receipt.jpg');
    } catch (_) {
      return _pbVerifyReceiptBase64Fallback(fnUrl, stagePayload, imageFile);
    }

    let res;
    try {
      res = await _pbFetchWithTimeout(fnUrl, {
        method: 'POST',
        headers: {
          'apikey': SUPABASE_ANON_KEY,
          'Authorization': `Bearer ${SUPABASE_ANON_KEY}`,
        },
        body: form,
      }, PB_RECEIPT_TIMEOUT_MS);
    } catch (transportError) {
      if (/timed out/i.test(String(transportError?.message || ''))) throw transportError;
      return _pbVerifyReceiptBase64Fallback(fnUrl, stagePayload, imageFile);
    }
    const txt = await res.text();
    const json = _safeJsonParse(txt);
    if (!res.ok) {
      const reason = String(json?.error || txt || `HTTP ${res.status}`);
      const missingMultipartImage = [400, 415, 422].includes(res.status) &&
        /receipt file|multipart body|empty image/i.test(reason);
      if (missingMultipartImage) {
        return _pbVerifyReceiptBase64Fallback(fnUrl, stagePayload, imageFile);
      }
      throw new Error(reason);
    }
    if (!json?.stagedReceiptPath) throw new Error('Receipt upload did not return a storage checkpoint.');
    return json;
  },

  async recoverBookingReceipt(payload) {
    const bookingRef = String(payload?.bookingRef || '').trim();
    const stagedReceiptPath = String(payload?.stagedReceiptPath || '').trim();
    if (!bookingRef) throw new Error('A booking reference is required for receipt recovery.');
    const fnUrl = `${SUPABASE_URL.replace(/\/+$/, '')}/functions/v1/verify-gcash-receipt`;
    const res = await _pbFetchWithTimeout(fnUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'apikey': SUPABASE_ANON_KEY,
        'Authorization': `Bearer ${SUPABASE_ANON_KEY}`,
      },
      body: JSON.stringify({
        action: 'recover_court_booking_receipt',
        bookingRef,
        provider: String(payload?.provider || 'gcash'),
        ...(stagedReceiptPath ? { stagedReceiptPath } : {}),
      }),
    }, Math.min(PB_RECEIPT_TIMEOUT_MS, 30000));
    const txt = await res.text();
    const json = _safeJsonParse(txt);
    if (!res.ok) throw new Error(json?.error || txt || `HTTP ${res.status}`);
    if (!json?.receiptImageUrl) throw new Error('Stored receipt recovery did not finish.');
    return json;
  },

  // Verify an uploaded GCash/GoTyme/PNB receipt image via the Edge Function.
  // payload: { bookingRef, provider, imageFile, contentType }.
  // imageBase64 remains supported for older deployed clients.
  // Returns: { ok, status, flags, extracted, confidence, message }
  async verifyGcashReceipt(payload) {
    // Do not use `instanceof Blob` here. Facebook/Messenger WebViews can hand
    // us a File from a different JavaScript realm, where that check is false.
    if (payload?.imageFile) {
      const fnUrl = `${SUPABASE_URL.replace(/\/+$/, '')}/functions/v1/verify-gcash-receipt`;
      const imageFile = await _pbPrepareReceiptImage(payload.imageFile);
      const form = new FormData();
      form.append('action', 'verify');
      form.append('bookingRef', String(payload.bookingRef || ''));
      form.append('provider', String(payload.provider || 'gcash'));
      form.append('contentType', imageFile.type || payload.contentType || 'image/jpeg');
      if (payload.bookingData) form.append('bookingData', JSON.stringify(payload.bookingData));
      try {
        form.append('receipt', imageFile, imageFile.name || 'receipt.jpg');
      } catch (_) {
        // Older embedded WebViews may expose a file-like object that FormData
        // refuses. Base64 is a compatibility fallback, not the normal path.
        return _pbVerifyReceiptBase64Fallback(fnUrl, payload, imageFile);
      }

      let res;
      try {
        res = await _pbFetchWithTimeout(fnUrl, {
          method: 'POST',
          headers: {
            'apikey': SUPABASE_ANON_KEY,
            'Authorization': `Bearer ${SUPABASE_ANON_KEY}`,
          },
          body: form,
        }, PB_RECEIPT_TIMEOUT_MS);
      } catch (transportError) {
        // Some iPhone and embedded browsers preview a PNG correctly but fail
        // while bridging that File into a multipart request. Retry immediate
        // transport failures as Base64. Do not retry a 90-second timeout: the
        // server may already be processing it, and the caller will recover the
        // durable receipt checkpoint from the booking row instead.
        if (/timed out/i.test(String(transportError?.message || ''))) throw transportError;
        return _pbVerifyReceiptBase64Fallback(fnUrl, payload, imageFile);
      }
      const txt = await res.text();
      const json = _safeJsonParse(txt);
      if (!res.ok) {
        const reason = String(json?.error || txt || `HTTP ${res.status}`);
        // A small set of WebViews sends multipart headers but drops the File
        // part. Retry only when the server explicitly says it got no image;
        // never retry an uncertain timeout/network request.
        const missingMultipartImage = [400, 415, 422].includes(res.status) &&
          /receipt file|multipart body|empty image/i.test(reason);
        if (missingMultipartImage) return _pbVerifyReceiptBase64Fallback(fnUrl, payload, imageFile);
        throw new Error(reason);
      }
      if (!json) throw new Error('Receipt verification returned an invalid response.');
      return json;
    }

    const { data, error } = await _sb.functions.invoke('verify-gcash-receipt', { body: payload });
    if (!error && data) return data;

    // Fallback: direct HTTP call (mirrors createPaymentSession fallback).
    const fnUrl = `${SUPABASE_URL.replace(/\/+$/, '')}/functions/v1/verify-gcash-receipt`;
    const sess = await _sb.auth.getSession();
    const accessToken = sess?.data?.session?.access_token || '';
    const authHeader = accessToken ? `Bearer ${accessToken}` : `Bearer ${SUPABASE_ANON_KEY}`;
    const res = await _pbFetchWithTimeout(fnUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'apikey': SUPABASE_ANON_KEY, 'Authorization': authHeader },
      body: JSON.stringify(payload),
    }, PB_RECEIPT_TIMEOUT_MS);
    const txt = await res.text();
    const json = _safeJsonParse(txt);
    if (!res.ok) throw new Error(json?.error || `HTTP ${res.status}`);
    return json;
  },

  // Request a short-lived signed URL to view a stored receipt (admin only).
  async getReceiptSignedUrl(bookingRef) {
    const cacheKey = String(bookingRef || '').trim();
    const cached = _pbReceiptUrlCache.get(cacheKey);
    if (cached && Date.now() - cached.at < PB_RECEIPT_URL_CACHE_MS) return cached.url;
    const { data, error } = await _sb.functions.invoke('verify-gcash-receipt', {
      body: { action: 'sign', bookingRef: cacheKey },
    });
    if (error) throw new Error(_extractFnError(error, 'Could not load receipt'));
    if (!data?.url) throw new Error(data?.error || 'No receipt available');
    _pbReceiptUrlCache.set(cacheKey, { at: Date.now(), url: _pbRelayUrl(data.url) });
    return _pbRelayUrl(data.url);
  },

  async getOpenPlayReceiptSignedUrl(registrationId) {
    const { data, error } = await _sb.functions.invoke('verify-gcash-receipt', {
      body: { action: 'sign', openPlayRegistrationId: registrationId },
    });
    if (error) throw new Error(_extractFnError(error, 'Could not load receipt'));
    if (!data?.url) throw new Error(data?.error || 'No receipt available');
    return _pbRelayUrl(data.url);
  },

  async getHostSessionReceiptSignedUrl(registrationId) {
    const { data, error } = await _sb.functions.invoke('verify-gcash-receipt', {
      body: { action: 'sign', hostSessionRegistrationId: registrationId },
    });
    if (error) throw new Error(_extractFnError(error, 'Could not load receipt'));
    if (!data?.url) throw new Error(data?.error || 'No receipt available');
    return _pbRelayUrl(data.url);
  },

  // ---- SEED DEFAULT DATA (runs once on first load) ----
  async seedDefaultData() {
    const courts = await this.getCourts();
    if (courts.length === 0) {
      await _sb.from('courts').insert([
        { id: 'c1', name: 'Court Alpha', description: 'Outdoor · Air passing through · Standard Flooring', rate: 350, blocked: false, feats: ['Outdoor','Open Air','Standard Floor'], photo: null },
        { id: 'c2', name: 'Court Beta',  description: 'Outdoor · Air passing through · Standard Flooring', rate: 280, blocked: false, feats: ['Outdoor','Open Air','Standard Floor'], photo: null },
      ]);
    }
  },

  // Check if user has accepted the current agreement version
  async getAgreement(userId, version = 1) {
    const { data } = await _sb.from('agreements').select('id, full_name, agreed_at').eq('user_id', userId).eq('version', version).maybeSingle();
    return data || null;
  },

  // Save signed agreement
  async saveAgreement({ userId, email, fullName, role, signatureData, ipAddress, userAgent, version = 1 }) {
    const { error } = await _sb.from('agreements').upsert({
      user_id:        userId,
      email,
      full_name:      fullName,
      role,
      version,
      signature_data: signatureData,
      ip_address:     ipAddress || null,
      user_agent:     userAgent || null,
      agreed_at:      new Date().toISOString(),
    }, { onConflict: 'user_id,version' });
    if (error) throw error;
  },

  // ---- ACCUMULATED BOOKING-FEE REMITTANCE ----
  // Financial mutations are RPC-only so the cutoff, immutable booking items,
  // proof attempts, and audit events are committed in one database transaction.
  async getBookingFeeRemittanceDashboard() {
    const [dashboardResult, historyResult, legacyResult] = await Promise.all([
      _sb.rpc('get_booking_fee_remittance_dashboard'),
      _sb.rpc('get_booking_fee_remittance_history', { p_limit: 100, p_before: null }),
      _sb.from('weekly_fees')
        .select('id,court_owner_email,week_start,week_end,bookings_count,fee_per_booking,amount_due,status,billed_refs,generated_at,sent_at,due_at,paid_at,paid_ref,paid_note,paid_by_user_id')
        .eq('status', 'paid')
        .order('paid_at', { ascending: false }),
    ]);
    if (dashboardResult.error) throw new Error(_extractFnError(dashboardResult.error, 'Could not load remittance dashboard'));
    if (historyResult.error) throw new Error(_extractFnError(historyResult.error, 'Could not load remittance history'));
    const dashboard = dashboardResult.data || {};
    const allHistory = Array.isArray(historyResult.data) ? historyResult.data : [];
    const active = Array.isArray(dashboard.open_remittances) ? dashboard.open_remittances : [];
    const legacyPaid = legacyResult.error ? [] : (legacyResult.data || []).map(row => {
      const refs = Array.isArray(row.billed_refs) ? row.billed_refs : [];
      const amount = Number(row.amount_due) || 0;
      return {
        id: `legacy-${row.id}`,
        legacy_weekly_fee_id: row.id,
        is_legacy: true,
        remittance_ref: `LEGACY-${String(row.week_start || '').replace(/-/g, '')}-${String(row.id || '').slice(0, 6).toUpperCase()}`,
        status: 'settled',
        coverage_start_at: row.week_start ? `${row.week_start}T00:00:00+08:00` : null,
        cutoff_at: row.week_end ? `${row.week_end}T23:59:59+08:00` : null,
        cycle_due_on: String(row.due_at || row.week_end || '').slice(0, 10) || null,
        bookings_count: Number(row.bookings_count) || refs.length,
        amount_due: amount,
        amount_settled: amount,
        remaining_balance: 0,
        prepared_at: row.generated_at || row.sent_at || null,
        prepared_by_email: row.court_owner_email || null,
        settled_at: row.paid_at || null,
        billed_refs: refs,
        latest_payment: {
          amount_submitted: amount,
          amount_accepted: amount,
          payment_method: 'legacy',
          payment_reference: row.paid_ref || '',
          note: row.paid_note || 'Imported from the previous statement ledger.',
          status: 'accepted',
          reviewed_at: row.paid_at || null,
          reviewed_by_user_id: row.paid_by_user_id || null,
        },
      };
    });
    const history = [
      ...allHistory.filter(row => ['settled', 'cancelled'].includes(String(row?.status || '').toLowerCase())),
      ...legacyPaid,
    ].sort((a, b) => new Date(b.settled_at || b.prepared_at || 0) - new Date(a.settled_at || a.prepared_at || 0));
    const historySettledTotal = history
      .filter(row => String(row?.status || '').toLowerCase() === 'settled')
      .reduce((sum, row) => sum + (Number(row?.amount_settled ?? row?.amount_due) || 0), 0);
    const legacySettledTotal = legacyPaid.reduce((sum, row) => sum + (Number(row.amount_settled) || 0), 0);
    const newSettledTotal = dashboard.settled_total == null
      ? historySettledTotal - legacySettledTotal
      : (Number(dashboard.settled_total) || 0);
    return {
      ...dashboard,
      live: dashboard.accumulated || {},
      active,
      history,
      settled_total: newSettledTotal + legacySettledTotal,
    };
  },

  async sendHostBalanceNotice(bookingRef, eventType = 'reminder_1d', options = {}) {
    return _invokeEdgeFunction('process-host-balance-deadlines', {
      action: 'manual', bookingRef, eventType,
    }, { allowFailure: !!options.allowFailure });
  },

  async processHostBalanceDeadlines(options = {}) {
    return _invokeEdgeFunction('process-host-balance-deadlines', {
      action: 'process', source: 'admin',
    }, { allowFailure: options.allowFailure !== false });
  },

  async getBookingBalanceNotifications(bookingKey) {
    if (!bookingKey) return [];
    const { data, error } = await _sb.from('booking_balance_notifications')
      .select('*').eq('booking_key', bookingKey).order('created_at', { ascending: false });
    if (error) { console.error('getBookingBalanceNotifications:', error); return []; }
    return data || [];
  },

  async getBookingFeeRemittanceHistory({ limit = 30, before = null } = {}) {
    const { data, error } = await _sb.rpc('get_booking_fee_remittance_history', {
      p_limit: Math.max(1, Math.min(100, Number(limit) || 30)),
      p_before: before || null,
    });
    if (error) throw new Error(_extractFnError(error, 'Could not load remittance history'));
    return Array.isArray(data) ? data : (data || []);
  },

  async getBookingFeeRemittanceDetail(remittanceId) {
    const { data, error } = await _sb.rpc('get_booking_fee_remittance_detail', {
      p_remittance_id: remittanceId,
    });
    if (error) throw new Error(_extractFnError(error, 'Could not load remittance details'));
    return data || null;
  },

  async prepareBookingFeeRemittance({ ownerOverride = false, overrideDueOn = null, overrideReason = null, cutoffAt = null } = {}) {
    const { data, error } = await _sb.rpc('prepare_booking_fee_remittance', {
      p_idempotency_key: _remittanceIdempotencyKey('prepare'),
      p_owner_override: ownerOverride === true,
      p_override_due_on: overrideDueOn || null,
      p_override_reason: overrideReason || null,
      p_cutoff_at: cutoffAt || null,
    });
    if (error) throw new Error(_extractFnError(error, 'Could not prepare remittance'));
    return data || null;
  },

  async submitBookingFeeRemittance(remittanceId, {
    amount = null,
    paymentMethod = 'gcash',
    paymentRef = '',
    proofUrl = '',
    proofData = '',
    note = '',
  } = {}) {
    const image = _remittanceProofUpload(proofData || proofUrl);
    const { data: authData, error: authError } = await _sb.auth.getUser();
    if (authError || !authData?.user?.id) throw new Error('Your session expired. Please sign in again.');

    const safeRemittanceId = String(remittanceId || '').replace(/[^a-z0-9-]/gi, '');
    if (!safeRemittanceId) throw new Error('Remittance record is missing.');
    const objectName = `${Date.now()}-${_remittanceIdempotencyKey('proof').replace(/[^a-z0-9-]/gi, '')}.${image.extension}`;
    const proofPath = `${safeRemittanceId}/${authData.user.id}/${objectName}`;
    const { error: uploadError } = await _sb.storage
      .from('remittance-proofs')
      .upload(proofPath, image.bytes, { contentType: image.mimeType, upsert: false });
    if (uploadError) throw new Error(_extractFnError(uploadError, 'Could not upload remittance receipt'));

    const { data, error } = await _sb.rpc('submit_booking_fee_remittance', {
      p_remittance_id: remittanceId,
      p_amount: amount == null ? null : Number(amount),
      p_payment_method: String(paymentMethod || 'gcash').toLowerCase(),
      p_payment_reference: String(paymentRef || '').trim(),
      p_proof_path: proofPath,
      p_note: String(note || '').trim() || null,
      p_idempotency_key: _remittanceIdempotencyKey('submit'),
    });
    if (error) {
      throw new Error(_extractFnError(error, 'Could not submit remittance proof'));
    }
    return data || null;
  },

  // System owner records a payment the court owner made to them directly.
  async recordBookingFeeRemittanceDirectPayment(remittanceId, {
    amount = null,
    paymentMethod = 'cash',
    paymentRef = '',
    paidAt = null,
    proofData = '',
    note = '',
  } = {}) {
    let proofPath = null;
    if (proofData) {
      const image = _remittanceProofUpload(proofData);
      const { data: authData, error: authError } = await _sb.auth.getUser();
      if (authError || !authData?.user?.id) throw new Error('Your session expired. Please sign in again.');
      const safeRemittanceId = String(remittanceId || '').replace(/[^a-z0-9-]/gi, '');
      if (!safeRemittanceId) throw new Error('Remittance record is missing.');
      const objectName = `${Date.now()}-${_remittanceIdempotencyKey('direct').replace(/[^a-z0-9-]/gi, '')}.${image.extension}`;
      proofPath = `${safeRemittanceId}/${authData.user.id}/${objectName}`;
      const { error: uploadError } = await _sb.storage
        .from('remittance-proofs')
        .upload(proofPath, image.bytes, { contentType: image.mimeType, upsert: false });
      if (uploadError) throw new Error(_extractFnError(uploadError, 'Could not upload the receipt'));
    }
    const { data, error } = await _sb.rpc('record_booking_fee_remittance_direct_payment', {
      p_remittance_id: remittanceId,
      p_amount: amount == null ? null : Number(amount),
      p_payment_method: String(paymentMethod || 'cash').toLowerCase(),
      p_payment_reference: String(paymentRef || '').trim() || null,
      p_paid_at: paidAt || null,
      p_proof_path: proofPath,
      p_note: String(note || '').trim() || null,
      p_idempotency_key: _remittanceIdempotencyKey('direct'),
    });
    if (error) throw new Error(_extractFnError(error, 'Could not record the direct payment'));
    return data || null;
  },

  async getBookingFeeRemittanceProofUrl(proofPath, expiresIn = 300) {
    const path = String(proofPath || '').trim();
    if (!path) throw new Error('No remittance receipt is attached.');
    const { data, error } = await _sb.storage
      .from('remittance-proofs')
      .createSignedUrl(path, Math.max(60, Math.min(900, Number(expiresIn) || 300)));
    if (error || !data?.signedUrl) throw new Error(_extractFnError(error, 'Could not open remittance receipt'));
    return _pbRelayUrl(data.signedUrl);
  },

  async getBookingFeeRemittanceProofSignedUrl(proofPath, expiresIn = 300) {
    return this.getBookingFeeRemittanceProofUrl(proofPath, expiresIn);
  },

  async reviewBookingFeeRemittancePayment(paymentId, {
    approve = false,
    decision = null,
    amountAccepted = null,
    note = '',
  } = {}) {
    const requestedDecision = String(decision || (approve ? 'accept' : 'reject')).toLowerCase();
    const normalizedDecision = requestedDecision === 'approve' ? 'accept' : requestedDecision;
    const { data, error } = await _sb.rpc('review_booking_fee_remittance_payment', {
      p_payment_id: paymentId,
      p_decision: normalizedDecision,
      p_amount_accepted: amountAccepted == null ? null : Number(amountAccepted),
      p_review_note: String(note || '').trim() || null,
      p_idempotency_key: _remittanceIdempotencyKey('review'),
    });
    if (error) throw new Error(_extractFnError(error, 'Could not review remittance payment'));
    return data || null;
  },

  async cancelBookingFeeRemittance(remittanceId, reason = '') {
    const { data, error } = await _sb.rpc('cancel_booking_fee_remittance', {
      p_remittance_id: remittanceId,
      p_reason: String(reason || '').trim(),
      p_idempotency_key: _remittanceIdempotencyKey('cancel'),
    });
    if (error) throw new Error(_extractFnError(error, 'Could not cancel remittance'));
    return data || null;
  },

  // ---- LEGACY MONTHLY BILLING (read-only compatibility) ----
  async getWeeklyFees() {
    try {
      // Use REST API directly to bypass schema cache
      const res = await _pbFetch(`${SUPABASE_URL}/rest/v1/weekly_fees?order=week_start.desc,created_at.desc`, {
        headers: await _authRestHeaders(),
      });
      if (!res.ok) {
        console.error('getWeeklyFees REST error:', res.status, res.statusText);
        return [];
      }
      return await res.json();
    } catch (err) {
      console.error('getWeeklyFees:', err);
      return [];
    }
  },

  async saveWeeklyFee(statement) {
    const row = {
      court_owner_user_id: statement.courtOwnerUserId,
      court_owner_email: statement.courtOwnerEmail || null,
      week_start: statement.weekStart,
      week_end: statement.weekEnd,
      bookings_count: statement.bookingsCount || 0,
      fee_per_booking: statement.feePerBooking,
      amount_due: statement.amountDue,
      billed_refs: statement.billedRefs || [],
      status: statement.status || 'sent',
      generated_at: statement.generatedAt || new Date().toISOString(),
      due_at: statement.dueAt || null,
      sent_at: statement.sentAt || null,
      paid_at: statement.paidAt || null,
      paid_ref: statement.paidRef || null,
      paid_note: statement.paidNote || null,
      paid_by_user_id: statement.paidByUserId || null,
    };

    try {
      // Use REST API directly to bypass schema cache
      const res = await _pbFetch(`${SUPABASE_URL}/rest/v1/weekly_fees`, {
        method: 'POST',
        headers: await _authRestHeaders({
          'Content-Type': 'application/json',
          Prefer: 'return=representation',
        }),
        body: JSON.stringify(row),
      });
      if (!res.ok) {
        const errText = await res.text();
        console.error('saveWeeklyFee error:', res.status, errText);
        throw new Error(`HTTP ${res.status}: ${errText}`);
      }
      const data = await res.json();
      return Array.isArray(data) ? data[0] : data;
    } catch (err) {
      console.error('saveWeeklyFee:', err);
      throw err;
    }
  },

  async updateWeeklyFee(id, updates) {
    const row = {};
    if (updates.courtOwnerUserId !== undefined) row.court_owner_user_id = updates.courtOwnerUserId;
    if (updates.courtOwnerEmail !== undefined) row.court_owner_email = updates.courtOwnerEmail;
    if (updates.status !== undefined) row.status = updates.status;
    if (updates.paidAt !== undefined) row.paid_at = updates.paidAt;
    if (updates.paidRef !== undefined) row.paid_ref = updates.paidRef;
    if (updates.paidNote !== undefined) row.paid_note = updates.paidNote;
    if (updates.paidByUserId !== undefined) row.paid_by_user_id = updates.paidByUserId;
    if (updates.sentAt !== undefined) row.sent_at = updates.sentAt;
    if (updates.dueAt !== undefined) row.due_at = updates.dueAt;
    if (updates.bookingsCount !== undefined) row.bookings_count = updates.bookingsCount;
    if (updates.amountDue !== undefined) row.amount_due = updates.amountDue;
    if (updates.feePerBooking !== undefined) row.fee_per_booking = updates.feePerBooking;
    if (updates.billedRefs !== undefined) row.billed_refs = updates.billedRefs;
    if (updates.generatedAt !== undefined) row.generated_at = updates.generatedAt;

    try {
      // Use REST API directly to bypass schema cache
      const res = await _pbFetch(`${SUPABASE_URL}/rest/v1/weekly_fees?id=eq.${id}`, {
        method: 'PATCH',
        headers: await _authRestHeaders({
          'Content-Type': 'application/json',
        }),
        body: JSON.stringify(row),
      });
      if (!res.ok) {
        const errText = await res.text();
        console.error('updateWeeklyFee error:', res.status, errText);
        throw new Error(`HTTP ${res.status}: ${errText}`);
      }
    } catch (err) {
      console.error('updateWeeklyFee:', err);
      throw err;
    }
  },

  // Court owner submits a payment proof for their statement
  async submitWeeklyFeePayment(id, { submittedRef, submittedNote, submittedProofUrl }) {
    const row = {
      status: 'submitted',
      submitted_at: new Date().toISOString(),
      submitted_ref: submittedRef || null,
      submitted_note: submittedNote || null,
      submitted_proof_url: submittedProofUrl || null,
    };
    try {
      const res = await _pbFetch(`${SUPABASE_URL}/rest/v1/weekly_fees?id=eq.${id}`, {
        method: 'PATCH',
        headers: await _authRestHeaders({
          'Content-Type': 'application/json',
        }),
        body: JSON.stringify(row),
      });
      if (!res.ok) {
        const errText = await res.text();
        console.error('submitWeeklyFeePayment error:', res.status, errText);
        throw new Error(`HTTP ${res.status}: ${errText}`);
      }
    } catch (err) {
      console.error('submitWeeklyFeePayment:', err);
      throw err;
    }
  },
};

// =============================================
// AUTH — Supabase Auth (email + password)
// Admin accounts are managed in Supabase Dashboard → Authentication → Users
// The accounts table stores role/display info linked by email.
// =============================================
// =============================================
// LOCAL DATA MODE
// Enable only on localhost with localStorage.setItem('pb_data_mode', 'local')
// or by opening a local page with ?localData=1. Disable with ?remoteData=1.
// =============================================
(function installLocalDataMode() {
  if (!window.PB_USE_LOCAL_DATA) return;

  const STORE_KEY = 'pb_local_db_v1';
  const LOCAL_DEMO_PASSWORD_KEY = 'pb_local_demo_owner_password';
  const nowIso = () => new Date().toISOString();
  const localRef = prefix => `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`.toUpperCase();
  const localDemoPassword = () => {
    let password = localStorage.getItem(LOCAL_DEMO_PASSWORD_KEY);
    if (!password) {
      password = `local-${Math.random().toString(36).slice(2, 10)}`;
      localStorage.setItem(LOCAL_DEMO_PASSWORD_KEY, password);
      console.info(`[Korte DOS] Local data owner password: ${password}`);
    }
    return password;
  };

  const defaultCourts = () => Array.from({ length: 10 }, (_, i) => {
    const n = i + 1;
    return {
      id: `c${n}`,
      name: n === 1 ? 'Korte DOS' : `Court ${n}`,
      desc: 'Outdoor',
      rate: n <= 5 ? 60 : 90,
      blocked: false,
      feats: ['Outdoor'],
      photo: '',
      rateSchedule: [
        { from: 6, to: 18, rate: 60 },
        { from: 18, to: 23, rate: 90 },
      ],
    };
  });

  const defaultSettings = () => ({
    open_hour: '6',
    close_hour: '24',
    open_play_config: JSON.stringify({
      enabled: true,
      start: 6,
      end: 23,
      days: [0, 6],
      specificDates: ['2026-06-20'],
      courtIds: [],
      fee: 25,
      maxPlayers: 16,
    }),
    payment_acceptance_mode: 'full_payment_only',
    payment_method_cash: '0',
    payment_method_gcash: '1',
    payment_method_bdopay: '1',
    payment_method_maya: '1',
    payment_method_bpi: '1',
    payment_method_maribank: '1',
    payment_method_gotyme: '1',
    gotyme_auto_approve: '1',
    gotyme_recipient_name: 'Korte DOS',
    gotyme_destination_suffix: 'A1BS',
    payment_method_pnb: '0',
    payment_review_notification_email: '',
    gcash_merchant_number: '09XXXXXXXXX',
    gcash_merchant_name: 'Court Owner Name',
    gcash_qr_account_id: 'DWQM4TK496R3UA1BS',
    service_fee_rate: '15',
    maintenance_fee: '5',
    fee_type: 'per_hour',
  });

  const defaultAccounts = () => ([
    {
      id: 'owner_001',
      username: 'developer',
      password: localDemoPassword(),
      role: 'owner',
      status: 'active',
      fullName: 'System Owner',
      email: 'owner@kortedos.local',
      createdAt: nowIso(),
    },
    {
      id: 'host_test_001',
      username: 'host.test',
      password: localDemoPassword(),
      role: 'host',
      status: 'active',
      fullName: 'Open Play Test Host',
      email: 'host.test@kortedos.local',
      createdAt: nowIso(),
    },
  ]);

  const defaultHostDemoBookings = () => {
    const makeHostBooking = ({ ref, groupRef = null, courtId, courtName, date, slots, rate, method = 'gcash', gcashRef = '', paymentStatus = 'downpayment_paid', status = 'confirmed', createdDaysAgo = 0 }) => {
      const duration = slots.length;
      const courtFee = duration * rate;
      const serviceFee = duration * 5;
      const total = courtFee + serviceFee;
      const downpayment = Math.round((courtFee * 0.25) + serviceFee);
      const start = Math.min(...slots);
      const end = Math.max(...slots) + 1;
      return {
        ref,
        groupRef,
        fullName: 'Open Play Test Host',
        contactNumber: '09171234567',
        email: 'host.test@kortedos.local',
        courtId,
        courtName,
        date,
        slots,
        startTime: _fmtBookingHour(start),
        endTime: _fmtBookingHour(end),
        timeLabel: `${_fmtBookingHour(start)} - ${_fmtBookingHour(end)}`,
        duration,
        rate,
        total,
        paymentMethod: method,
        paymentFlow: method,
        gcashRef,
        downpayment: paymentStatus === 'paid' ? total : downpayment,
        hostBooking: true,
        hostUserId: 'host_test_001',
        hostName: 'Open Play Test Host',
        hostEmail: 'host.test@kortedos.local',
        paymentStatus,
        status,
        createdAt: new Date(Date.now() - createdDaysAgo * 86400000).toISOString(),
      };
    };
    return [
      makeHostBooking({ ref: 'HOST-DEMO-001', courtId: 'c1', courtName: 'Korte DOS', date: '2026-07-12', slots: [14, 15], rate: 60, gcashRef: '1234567890123', createdDaysAgo: 1 }),
      makeHostBooking({ ref: 'HOST-DEMO-002', courtId: 'c2', courtName: 'Court 2', date: '2026-07-14', slots: [18, 19, 20], rate: 90, gcashRef: '9876543210123', createdDaysAgo: 2 }),
      makeHostBooking({ ref: 'HOST-DEMO-003', courtId: 'c3', courtName: 'Court 3', date: '2026-07-18', slots: [8, 9], rate: 60, method: 'cash', paymentStatus: 'unpaid', status: 'pending', createdDaysAgo: 0 }),
      makeHostBooking({ ref: 'HOST-DEMO-004', courtId: 'c4', courtName: 'Court 4', date: '2026-07-04', slots: [16, 17], rate: 60, gcashRef: '2223334445556', paymentStatus: 'paid', createdDaysAgo: 6 }),
      makeHostBooking({ ref: 'HOST-DEMO-005', courtId: 'c5', courtName: 'Court 5', date: '2026-06-29', slots: [19, 20, 21], rate: 90, gcashRef: '3334445556667', paymentStatus: 'downpayment_paid', createdDaysAgo: 12 }),
      makeHostBooking({ ref: 'HOST-DEMO-006', courtId: 'c6', courtName: 'Court 6', date: '2026-07-20', slots: [10, 11, 12], rate: 90, gcashRef: '4445556667778', paymentStatus: 'for_verification', status: 'verifying', createdDaysAgo: 0 }),
      makeHostBooking({ ref: 'HOST-DEMO-MULTI-001-A', groupRef: 'HOST-DEMO-MULTI-001', courtId: 'c7', courtName: 'Court 7', date: '2026-07-25', slots: [17, 18, 19, 20], rate: 90, gcashRef: '5556667778889', createdDaysAgo: 0 }),
      makeHostBooking({ ref: 'HOST-DEMO-MULTI-001-B', groupRef: 'HOST-DEMO-MULTI-001', courtId: 'c8', courtName: 'Court 8', date: '2026-07-25', slots: [17, 18, 19, 20], rate: 90, gcashRef: '5556667778889', createdDaysAgo: 0 }),
      makeHostBooking({ ref: 'HOST-DEMO-MULTI-001-C', groupRef: 'HOST-DEMO-MULTI-001', courtId: 'c9', courtName: 'Court 9', date: '2026-07-25', slots: [17, 18, 19, 20], rate: 90, gcashRef: '5556667778889', createdDaysAgo: 0 }),
    ];
  };

  function freshDb() {
    return {
      courts: defaultCourts(),
      bookings: defaultHostDemoBookings(),
      hostBookingBalancePayments: [],
      openPlayRegistrations: [],
      openPlayHostApplications: [],
      openPlayHostSessions: [],
      openPlayHostSessionRegistrations: [],
      openPlayGameSessions: [],
      openPlayGamePlayers: [],
      openPlayGameRounds: [],
      blockedDates: [],
      deletedBookingArchive: [],
      accounts: defaultAccounts(),
      vouchers: [],
      voucherRedemptions: [],
      demandCampaigns: [],
      demandCampaignRedemptions: [],
      profitLearningExperiments: [],
      profitLearningOccurrences: [],
      profitLearningOccurrenceEvents: [],
      profitLearningPublicPlacementEvents: [],
      profitLearningOccurrenceOutcomes: [],
      settings: defaultSettings(),
      agreements: [],
      weeklyFees: [],
    };
  }

  function readDb() {
    const parsed = _safeJsonParse(localStorage.getItem(STORE_KEY));
    if (!parsed || typeof parsed !== 'object') {
      const db = freshDb();
      localStorage.setItem(STORE_KEY, JSON.stringify(db));
      return db;
    }
    const accounts = Array.isArray(parsed.accounts) && parsed.accounts.length ? parsed.accounts : defaultAccounts();
    const bookings = Array.isArray(parsed.bookings) ? parsed.bookings : [];
    let localSeedChanged = false;
    for (const defaultAccount of defaultAccounts()) {
      if (!accounts.some(a => String(a.id) === String(defaultAccount.id))) {
        accounts.push(defaultAccount);
        localSeedChanged = true;
      }
    }
    for (const demoBooking of defaultHostDemoBookings()) {
      if (!bookings.some(b => String(b.ref) === String(demoBooking.ref))) {
        bookings.push(demoBooking);
        localSeedChanged = true;
      }
    }
    const db = {
      ...freshDb(),
      ...parsed,
      settings: { ...defaultSettings(), ...(parsed.settings || {}) },
      courts: Array.isArray(parsed.courts) && parsed.courts.length ? parsed.courts : defaultCourts(),
      bookings,
      hostBookingBalancePayments: Array.isArray(parsed.hostBookingBalancePayments)
        ? parsed.hostBookingBalancePayments
        : [],
      openPlayRegistrations: Array.isArray(parsed.openPlayRegistrations) ? parsed.openPlayRegistrations : [],
      openPlayHostApplications: Array.isArray(parsed.openPlayHostApplications) ? parsed.openPlayHostApplications : [],
      openPlayHostSessions: Array.isArray(parsed.openPlayHostSessions) ? parsed.openPlayHostSessions : [],
      openPlayHostSessionRegistrations: Array.isArray(parsed.openPlayHostSessionRegistrations) ? parsed.openPlayHostSessionRegistrations : [],
      openPlayGameSessions: Array.isArray(parsed.openPlayGameSessions) ? parsed.openPlayGameSessions : [],
      openPlayGamePlayers: Array.isArray(parsed.openPlayGamePlayers) ? parsed.openPlayGamePlayers : [],
      openPlayGameRounds: Array.isArray(parsed.openPlayGameRounds) ? parsed.openPlayGameRounds : [],
      blockedDates: Array.isArray(parsed.blockedDates) ? parsed.blockedDates : [],
      deletedBookingArchive: Array.isArray(parsed.deletedBookingArchive) ? parsed.deletedBookingArchive : [],
      accounts,
      vouchers: Array.isArray(parsed.vouchers) ? parsed.vouchers : [],
      voucherRedemptions: Array.isArray(parsed.voucherRedemptions) ? parsed.voucherRedemptions : [],
      demandCampaigns: Array.isArray(parsed.demandCampaigns) ? parsed.demandCampaigns : [],
      demandCampaignRedemptions: Array.isArray(parsed.demandCampaignRedemptions) ? parsed.demandCampaignRedemptions : [],
      profitLearningExperiments: Array.isArray(parsed.profitLearningExperiments) ? parsed.profitLearningExperiments : [],
      profitLearningOccurrences: Array.isArray(parsed.profitLearningOccurrences) ? parsed.profitLearningOccurrences : [],
      profitLearningOccurrenceEvents: Array.isArray(parsed.profitLearningOccurrenceEvents) ? parsed.profitLearningOccurrenceEvents : [],
      profitLearningPublicPlacementEvents: Array.isArray(parsed.profitLearningPublicPlacementEvents) ? parsed.profitLearningPublicPlacementEvents : [],
      profitLearningOccurrenceOutcomes: Array.isArray(parsed.profitLearningOccurrenceOutcomes) ? parsed.profitLearningOccurrenceOutcomes : [],
      agreements: Array.isArray(parsed.agreements) ? parsed.agreements : [],
      weeklyFees: Array.isArray(parsed.weeklyFees) ? parsed.weeklyFees : [],
    };
    if (localSeedChanged) writeDb(db);
    return db;
  }

  function writeDb(db) {
    localStorage.setItem(STORE_KEY, JSON.stringify(db));
  }

  function localManilaDate() {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'Asia/Manila', year: 'numeric', month: '2-digit', day: '2-digit',
    }).formatToParts(new Date());
    const value = type => parts.find(part => part.type === type)?.value || '';
    return `${value('year')}-${value('month')}-${value('day')}`;
  }

  function localDateAdd(dateText, days) {
    const date = new Date(`${dateText}T00:00:00Z`);
    date.setUTCDate(date.getUTCDate() + Number(days || 0));
    return date.toISOString().slice(0, 10);
  }

  function localDateDiff(from, to) {
    return Math.floor((new Date(`${to}T00:00:00Z`) - new Date(`${from}T00:00:00Z`)) / 86400000);
  }

  function localIsoWeekday(dateText) {
    return new Date(`${dateText}T00:00:00Z`).getUTCDay() || 7;
  }

  function localDemandPricingTiers(value) {
    let parsed = value;
    if (typeof parsed === 'string') parsed = _safeJsonParse(parsed);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(tier => !tier?.dateFrom && !tier?.dateTo).map(tier => ({
      from: Number(tier?.from),
      to: Number(tier?.to),
      rate: Number(tier?.rate),
    })).filter(tier => Number.isFinite(tier.from)
      && Number.isFinite(tier.to)
      && Number.isFinite(tier.rate)
      && tier.rate >= 0);
  }

  function localDemandSlotRate(db, courtId, slotHour) {
    const court = (db.courts || []).find(row => String(row.id) === String(courtId));
    if (!court) return 0;
    const courtTiers = localDemandPricingTiers(court.rateSchedule ?? court.rate_schedule);
    const globalTiers = localDemandPricingTiers(db.settings?.pricing_tiers);
    const tiers = courtTiers.length ? courtTiers : globalTiers;
    const hour = Number(slotHour);
    const matching = tiers.find(tier => tier.from < tier.to
      ? hour >= tier.from && hour < tier.to
      : hour >= tier.from || hour < tier.to);
    const fallback = tiers.length
      ? Math.min(...tiers.map(tier => tier.rate))
      : Number(court.rate || 0);
    const rate = matching ? matching.rate : fallback;
    return Math.round(Math.max(0, Number(rate || 0)) * 100) / 100;
  }

  function localFeaturedScheduleHourUnavailable(db, date, slotHour, courtId) {
    const scheduleJson = key => {
      const raw = db.settings?.[key];
      if (!raw) return {};
      if (typeof raw === 'object' && !Array.isArray(raw)) return raw;
      try { return JSON.parse(String(raw)) || {}; } catch (_) { return {}; }
    };
    const enabled = config => config?.enabled === true
      || String(config?.enabled || '').toLowerCase() === 'true';
    const appliesToCourt = config => {
      const ids = Array.isArray(config?.courtIds)
        ? config.courtIds.map(String).filter(Boolean) : [];
      return ids.length === 0 || ids.includes(String(courtId));
    };
    const matchesTime = config => {
      const start = Number(config?.start);
      const end = Number(config?.end);
      if (!Number.isInteger(start) || start < 0 || start > 23
        || !Number.isInteger(end) || end < 0 || end > 24 || start === end) return false;
      return start < end
        ? slotHour >= start && slotHour < end
        : slotHour >= start || slotHour < end;
    };
    const occurrenceDate = config =>
      Number(config?.start) > Number(config?.end) && slotHour < Number(config?.end)
        ? localDateAdd(date, -1) : date;
    const calendarDay = value => new Date(`${value}T12:00:00Z`).getUTCDay();

    const openPlay = scheduleJson('open_play_config');
    if (enabled(openPlay) && appliesToCourt(openPlay) && matchesTime(openPlay)) {
      const scheduledDate = occurrenceDate(openPlay);
      const weekly = Array.isArray(openPlay.days)
        && openPlay.days.map(Number).includes(calendarDay(scheduledDate));
      const specific = Array.isArray(openPlay.specificDates)
        && openPlay.specificDates.map(String).includes(scheduledDate);
      if (weekly || specific) return true;
    }

    const maintenance = scheduleJson('maintenance_config');
    const rules = Array.isArray(maintenance.rules)
      ? maintenance.rules : Object.keys(maintenance).length ? [maintenance] : [];
    return rules.some(rule => {
      if (!enabled(rule) || !appliesToCourt(rule) || !matchesTime(rule)) return false;
      const scheduledDate = occurrenceDate(rule);
      const mode = String(rule.mode || 'specific').toLowerCase();
      if (mode === 'weekly') {
        return Array.isArray(rule.recurring?.days)
          && rule.recurring.days.map(Number).includes(calendarDay(scheduledDate));
      }
      if (mode === 'monthly') {
        return Number(rule.recurring?.day) === Number(scheduledDate.slice(8, 10));
      }
      return mode === 'specific'
        && Array.isArray(rule.dates)
        && rule.dates.map(String).includes(scheduledDate);
    });
  }

  function localRecommendationId(parts) {
    const text = parts.join('|');
    const hash = seed => {
      let value = seed >>> 0;
      for (let index = 0; index < text.length; index += 1) {
        value ^= text.charCodeAt(index);
        value = Math.imul(value, 16777619) >>> 0;
      }
      return value.toString(16).padStart(8, '0').toUpperCase();
    };
    return `DG-${hash(2166136261)}${hash(2246822507)}${hash(3266489909)}`;
  }

  function localProfitBookingHours(booking, fallbackHour = 6) {
    const explicit = (booking?.slots || []).map(Number).filter(Number.isFinite);
    if (explicit.length) return [...new Set(explicit.map(Math.floor))];
    const match = String(booking?.startTime || booking?.start_time || '').match(/^\s*(\d{1,2})(?::\d{2})?\s*(AM|PM)?/i);
    let start = match ? Number(match[1]) : fallbackHour;
    if (match?.[2]) start = (start % 12) + (match[2].toUpperCase() === 'PM' ? 12 : 0);
    const duration = Math.max(0, Number(booking?.duration || 0));
    return Array.from({ length: Math.ceil(duration) }, (_, offset) => start + offset)
      .filter(hour => hour >= 0 && hour < 24);
  }

  function localProfitBookingOccupies(booking, courtId, playDate, slotHour, { successfulOnly = false } = {}) {
    if (String(booking?.courtId || booking?.court_id || '') !== String(courtId)
      || String(booking?.date || '') !== String(playDate)) return false;
    if (successfulOnly && window.OwnerIntelligence?.isPaidSuccessfulBooking?.(booking) !== true) return false;
    if (!successfulOnly) {
      const status = String(booking?.status || '').toLowerCase();
      const createdAt = new Date(booking?.createdAt || booking?.created_at || '').getTime();
      const freshVerifying = status === 'verifying' && Number.isFinite(createdAt)
        && createdAt > Date.now() - 15 * 60000;
      if (!['pending', 'confirmed', 'completed'].includes(status) && !freshVerifying) return false;
    }
    return localProfitBookingHours(booking).includes(Number(slotHour));
  }

  function localProfitLearningExperimentSummary(db, experiment) {
    const occurrences = (db.profitLearningOccurrences || [])
      .filter(row => String(row.experiment_id) === String(experiment.id))
      .sort((a, b) => String(a.play_date).localeCompare(String(b.play_date)) || Number(a.slot_hour) - Number(b.slot_hour));
    const events = (db.profitLearningOccurrenceEvents || [])
      .filter(row => String(row.experiment_id) === String(experiment.id));
    const published = new Set(events
      .filter(row => row.event_type === 'facebook_published')
      .map(row => String(row.occurrence_id)));
    const placementActivated = new Set(events
      .filter(row => row.event_type === 'placement_activated')
      .map(row => String(row.occurrence_id)));
    const today = localManilaDate();
    const mature = occurrences.filter(row => String(row.play_date) < today);
    const outcomes = mature.map(row => {
      const booked = (db.bookings || []).some(booking => localProfitBookingOccupies(
        booking, row.court_id, row.play_date, row.slot_hour, { successfulOnly: true },
      ));
      const delivered = row.arm === 'control'
        || published.has(String(row.id))
        || placementActivated.has(String(row.id));
      return {
        occurrence_id: row.id,
        pair_no: Number(row.pair_no),
        arm: row.arm,
        eligible: delivered,
        successful_paid_booking_count: booked ? 1 : 0,
        booked_hours: booked ? 1 : 0,
        secured_court_revenue: booked ? Number(row.regular_rate_snapshot || 0) : 0,
      };
    });
    const byPair = new Map();
    outcomes.forEach(row => {
      if (!byPair.has(row.pair_no)) byPair.set(row.pair_no, {});
      byPair.get(row.pair_no)[row.arm] = row;
    });
    const completedPairs = [...byPair.values()].filter(pair =>
      pair.control?.eligible && pair.treatment?.eligible);
    const treatment = completedPairs.map(pair => pair.treatment);
    const control = completedPairs.map(pair => pair.control);
    const treatmentRevenue = treatment.reduce((sum, row) => sum + row.secured_court_revenue, 0);
    const controlRevenue = control.reduce((sum, row) => sum + row.secured_court_revenue, 0);
    const incrementalRevenue = Math.round((treatmentRevenue - controlRevenue) * 100) / 100;
    const targetPairs = Number(experiment.target_pairs || 1);
    const resultStatus = completedPairs.length < targetPairs
      ? (completedPairs.length && incrementalRevenue > 0 ? 'promising' : 'too_early')
      : incrementalRevenue > 0 ? 'profitable' : incrementalRevenue < 0 ? 'harmful' : 'inconclusive';
    const upcomingTreatmentOccurrences = occurrences
      .filter(row => row.arm === 'treatment' && String(row.play_date) >= today)
      .map(row => ({
        id: row.id,
        occurrence_id: row.id,
        court_id: row.court_id,
        court_name: experiment.court_name,
        play_date: row.play_date,
        offer_date: row.play_date,
        slot_hour: Number(row.slot_hour),
        start_hour: Number(row.slot_hour),
        end_hour: Number(row.slot_hour) + 1,
        regular_rate_snapshot: Number(row.regular_rate_snapshot || 0),
        rate: Number(row.regular_rate_snapshot || 0),
        pair_no: Number(row.pair_no),
        published: published.has(String(row.id)),
      }));
    const summarizedOccurrences = occurrences.map(row => ({
      ...row,
      experiment_id: experiment.id,
      end_hour: Number(row.slot_hour) + 1,
      regular_rate: Number(row.regular_rate_snapshot || 0),
      facebook_published_at: events.find(event => String(event.occurrence_id) === String(row.id)
        && event.event_type === 'facebook_published')?.event_at || null,
      outcome_finalized: outcomes.some(outcome => String(outcome.occurrence_id) === String(row.id)),
    }));
    return {
      ...experiment,
      action_type: experiment.action_type || 'facebook_regular_price',
      target_pairs: targetPairs,
      completed_pairs: completedPairs.length,
      assigned_occurrences: occurrences.length,
      treatment_occurrences: occurrences.filter(row => row.arm === 'treatment').length,
      control_occurrences: occurrences.filter(row => row.arm === 'control').length,
      published_occurrences: published.size,
      upcoming_treatment_occurrences: upcomingTreatmentOccurrences,
      occurrences: summarizedOccurrences,
      results: {
        status: resultStatus,
        completed_pairs: completedPairs.length,
        target_pairs: targetPairs,
        treatment_paid_bookings: treatment.reduce((sum, row) => sum + row.successful_paid_booking_count, 0),
        control_paid_bookings: control.reduce((sum, row) => sum + row.successful_paid_booking_count, 0),
        treatment_secured_court_revenue: Math.round(treatmentRevenue * 100) / 100,
        control_secured_court_revenue: Math.round(controlRevenue * 100) / 100,
        incremental_secured_court_revenue: incrementalRevenue,
        promotion_cost: 0,
      },
    };
  }

  function buildLocalDemandGrowthIntelligence(db, filters = {}) {
    const today = localManilaDate();
    const yesterday = localDateAdd(today, -1);
    const selectedCourtId = filters.courtId ? String(filters.courtId) : null;
    const courts = (db.courts || []).filter(court => !selectedCourtId || String(court.id) === selectedCourtId);
    if (selectedCourtId && courts.length === 0) throw new Error('The selected court does not exist.');
    const scheduleUnavailable = (date, hour, courtId) =>
      window.OwnerIntelligence?.scheduleHourUnavailable?.(date, hour, courtId, db.settings || {}) === true;
    const scheduleOpenPlay = (date, hour, courtId) =>
      window.OwnerIntelligence?.scheduleHourIsOpenPlay?.(date, hour, courtId, db.settings || {}) === true;
    const openHour = Math.max(0, Math.min(23, Number(db.settings?.open_hour || 6)));
    const closeHour = Math.max(openHour + 1, Math.min(24, Number(db.settings?.close_hour || 22)));
    const blocked = new Set((db.blockedDates || []).map(row => String(row?.date || row)));
    const bookingHourUnits = booking => {
      const explicit = (booking.slots || []).map(Number).filter(Number.isFinite);
      if (explicit.length) return explicit.map(hour => ({ hour: Math.floor(hour), hours: 1 }));
      const match = String(booking.startTime || booking.start_time || '').match(/^\s*(\d{1,2})(?::\d{2})?\s*(AM|PM)?/i);
      let start = match ? Number(match[1]) : openHour;
      if (match?.[2]) start = (start % 12) + (match[2].toUpperCase() === 'PM' ? 12 : 0);
      const duration = Math.max(0, Number(booking.duration || 0));
      return Array.from({ length: Math.ceil(duration) }, (_, offset) => ({
        hour: start + offset,
        hours: Math.min(1, Math.max(duration - offset, 0)),
      })).filter(piece => piece.hour < 24 && piece.hours > 0);
    };

    const venueSuccessful = (db.bookings || []).filter(booking =>
      window.OwnerIntelligence?.isPaidSuccessfulBooking?.(booking) === true
      && String(booking.date || '') <= yesterday);
    const successful = venueSuccessful.filter(booking =>
      !selectedCourtId || String(booking.courtId) === selectedCourtId);
    const allCourtMap = new Map((db.courts || []).map(court => [String(court.id), court]));
    const eligibleVenueSuccessful = venueSuccessful.filter(booking => {
      const date = String(booking.date || '');
      const court = allCourtMap.get(String(booking.courtId));
      const courtCreated = String(court?.createdAt || court?.created_at || '').slice(0, 10);
      if (!court || !date || blocked.has(date) || (courtCreated && courtCreated > date)) return false;
      return bookingHourUnits(booking).some(piece => piece.hour >= openHour
        && piece.hour < closeHour
        && (!scheduleUnavailable(date, piece.hour, booking.courtId)
          || scheduleOpenPlay(date, piece.hour, booking.courtId)));
    });
    const earliest = eligibleVenueSuccessful.map(booking => booking.date).filter(Boolean).sort()[0] || yesterday;
    const rangeEnd = [filters.to || yesterday, yesterday].sort()[0];
    const rangeStart = filters.from || earliest;
    if (rangeStart > rangeEnd) throw new Error('The Demand Intelligence start date must not be after yesterday.');
    const learningDays = localDateDiff(rangeStart, rangeEnd) + 1;

    const bands = [];
    for (let hour = openHour; hour < closeHour; hour += 1) {
      bands.push({ start_hour: hour, end_hour: hour + 1 });
    }
    const weekdayLabel = weekday => ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'][weekday - 1];
    const signalMap = new Map();
    const venueComparableDates = new Map();
    for (const court of courts) {
      for (let weekday = 1; weekday <= 7; weekday += 1) {
        for (const band of bands) {
          const key = `${court.id}|${weekday}|${band.start_hour}`;
          signalMap.set(key, {
            court_id: String(court.id), court_name: court.name || String(court.id),
            rate: localDemandSlotRate(db, court.id, band.start_hour), weekday,
            weekday_label: weekdayLabel(weekday), ...band,
            booked_hours: 0, available_hours: 0, comparable_days: 0,
            open_future_hours: 0,
          });
        }
      }
    }

    for (let date = rangeStart; date <= rangeEnd; date = localDateAdd(date, 1)) {
      if (blocked.has(date)) continue;
      const weekday = localIsoWeekday(date);
      for (const court of courts) {
        const courtCreated = String(court.createdAt || court.created_at || '').slice(0, 10);
        if (courtCreated && courtCreated > date) continue;
        for (const band of bands) {
          const signal = signalMap.get(`${court.id}|${weekday}|${band.start_hour}`);
          const isOpenPlay = scheduleOpenPlay(date, band.start_hour, court.id);
          if (scheduleUnavailable(date, band.start_hour, court.id) && !isOpenPlay) continue;
          signal.available_hours += 1;
          signal.comparable_days += 1;
          if (isOpenPlay) signal.booked_hours += 1;
          const venueKey = `${weekday}|${band.start_hour}`;
          if (!venueComparableDates.has(venueKey)) venueComparableDates.set(venueKey, new Set());
          venueComparableDates.get(venueKey).add(date);
        }
      }
    }

    const seen = new Set();
    const filteredSuccesses = successful.filter(booking => booking.date >= rangeStart && booking.date <= rangeEnd)
      .filter(booking => {
        const slots = (booking.slots || []).join(',');
        const key = `${booking.groupRef || booking.bookingGroupRef || booking.ref}|${booking.courtId}|${booking.date}|${slots || booking.startTime || ''}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
    const eligibleReservationKeys = new Set();
    for (const booking of filteredSuccesses) {
      const bookingDate = String(booking.date || '');
      const court = courts.find(item => String(item.id) === String(booking.courtId));
      const courtCreated = String(court?.createdAt || court?.created_at || '').slice(0, 10);
      if (!court || blocked.has(bookingDate) || (courtCreated && courtCreated > bookingDate)) continue;
      const weekday = localIsoWeekday(booking.date);
      let contributed = false;
      for (const piece of bookingHourUnits(booking)) {
        const band = bands.find(item => piece.hour >= item.start_hour && piece.hour < item.end_hour);
        const signal = band && signalMap.get(`${booking.courtId}|${weekday}|${band.start_hour}`);
        const isOpenPlay = scheduleOpenPlay(bookingDate, piece.hour, booking.courtId);
        if (signal && (!scheduleUnavailable(bookingDate, piece.hour, booking.courtId) || isOpenPlay)) {
          if (isOpenPlay) continue;
          signal.booked_hours += piece.hours;
          contributed = true;
        }
      }
      if (contributed) eligibleReservationKeys.add(
        booking.groupRef || booking.bookingGroupRef || booking.booking_group_ref || booking.ref,
      );
    }

    for (let offset = 1; offset <= 28; offset += 1) {
      const date = localDateAdd(today, offset);
      if (blocked.has(date)) continue;
      const weekday = localIsoWeekday(date);
      for (const court of courts.filter(item => !item.blocked)) {
        for (const band of bands) {
          const signal = signalMap.get(`${court.id}|${weekday}|${band.start_hour}`);
          if (!scheduleUnavailable(date, band.start_hour, court.id)) signal.open_future_hours += 1;
        }
      }
    }

    const futureEnd = localDateAdd(today, 28);
    const freshHoldCutoff = Date.now() - 15 * 60000;
    const futureSeen = new Set();
    const occupiedFutureBookings = (db.bookings || [])
      .filter(booking => String(booking.date || '') > today && String(booking.date || '') <= futureEnd)
      .filter(booking => !selectedCourtId || String(booking.courtId) === selectedCourtId)
      .filter(booking => {
        const status = String(booking.status || '').toLowerCase();
        if (['confirmed', 'completed', 'pending'].includes(status)) return true;
        if (status !== 'verifying') return false;
        const createdAt = new Date(booking.createdAt || booking.created_at || '').getTime();
        return Number.isFinite(createdAt) && createdAt > freshHoldCutoff;
      })
      .filter(booking => {
        const slots = (booking.slots || []).join(',');
        const key = `${booking.groupRef || booking.bookingGroupRef || booking.ref}|${booking.courtId}|${booking.date}|${slots || booking.startTime || ''}`;
        if (futureSeen.has(key)) return false;
        futureSeen.add(key);
        return true;
      });
    for (const booking of occupiedFutureBookings) {
      const court = courts.find(item => String(item.id) === String(booking.courtId));
      if (!court || court.blocked || blocked.has(String(booking.date || ''))) continue;
      const weekday = localIsoWeekday(booking.date);
      for (const piece of bookingHourUnits(booking)) {
        const band = bands.find(item => piece.hour >= item.start_hour && piece.hour < item.end_hour);
        const signal = band && signalMap.get(`${booking.courtId}|${weekday}|${band.start_hour}`);
        if (signal && !scheduleUnavailable(booking.date, piece.hour, booking.courtId)) {
          signal.open_future_hours = Math.max(0, signal.open_future_hours - piece.hours);
        }
      }
    }

    const classify = signal => {
      const utilization = signal.available_hours > 0
        ? Math.min(100, signal.booked_hours * 100 / signal.available_hours) : 0;
      const confidence = learningDays < 30 || signal.comparable_days < 4 ? 'learning'
        : signal.comparable_days < 8 ? 'low'
        : signal.comparable_days < 16 ? 'medium' : 'high';
      const state = learningDays < 30 || signal.comparable_days < 4 ? 'learning'
        : utilization >= 80 ? 'protected_peak'
        : utilization >= 60 ? 'healthy'
        : utilization >= 40 ? 'watch'
        : utilization >= 15 ? 'underused' : 'persistent_vacancy';
      const expectedUnsold = signal.open_future_hours * Math.max(100 - utilization, 0) / 100;
      return {
        ...signal,
        booked_hours: Math.round(Math.min(signal.booked_hours, signal.available_hours) * 100) / 100,
        available_hours: Math.round(signal.available_hours * 100) / 100,
        utilization_pct: Math.round(utilization * 10) / 10,
        confidence, state,
        open_future_hours: Math.round(signal.open_future_hours * 100) / 100,
        expected_unsold_hours: Math.round(expectedUnsold * 100) / 100,
        opportunity_value: Math.round(expectedUnsold * signal.rate * 100) / 100,
      };
    };
    const courtSignals = [...signalMap.values()].map(classify);
    const heatmap = [];
    for (let weekday = 1; weekday <= 7; weekday += 1) {
      for (const band of bands) {
        const rows = courtSignals.filter(row => row.weekday === weekday && row.start_hour === band.start_hour);
        heatmap.push(classify({
          weekday, weekday_label: weekdayLabel(weekday), ...band,
          booked_hours: rows.reduce((sum, row) => sum + row.booked_hours, 0),
          available_hours: rows.reduce((sum, row) => sum + row.available_hours, 0),
          comparable_days: venueComparableDates.get(`${weekday}|${band.start_hour}`)?.size || 0,
          open_future_hours: rows.reduce((sum, row) => sum + row.open_future_hours, 0),
          rate: 0,
        }));
      }
    }

    const now = Date.now();
    const activeCampaigns = (db.demandCampaigns || [])
      .filter(campaign => campaign.status === 'active' && new Date(campaign.ends_at).getTime() > now)
      .map(campaign => {
        const redemptions = (db.demandCampaignRedemptions || []).filter(row => row.campaign_id === campaign.id);
        return {
          ...campaign,
          weekday_label: weekdayLabel(Number(campaign.weekday)),
          redeemed_count: redemptions.filter(row => row.status === 'redeemed').length,
          reserved_count: redemptions.filter(row => row.status === 'reserved').length,
          redemption_count: redemptions.filter(row => ['reserved', 'redeemed'].includes(row.status)).length,
          discount_cost: Math.round(redemptions
            .filter(row => ['reserved', 'redeemed'].includes(row.status))
            .reduce((sum, row) => sum + Number(row.discount_amount || 0), 0) * 100) / 100,
        };
      });
    const activeExperiments = (db.profitLearningExperiments || [])
      .filter(experiment => experiment.status === 'active' && Number(experiment.target_pairs || 1) === 1)
      .map(experiment => localProfitLearningExperimentSummary(db, experiment));
    const candidate = (activeCampaigns.length || activeExperiments.length) ? null : courtSignals
      .filter(row => learningDays >= 30 && row.comparable_days >= 8)
      .filter(row => ['medium', 'high'].includes(row.confidence))
      .filter(row => ['persistent_vacancy', 'underused'].includes(row.state))
      .filter(row => row.open_future_hours > 0)
      .sort((a, b) => b.opportunity_value - a.opportunity_value
        || a.utilization_pct - b.utilization_pct
        || b.comparable_days - a.comparable_days
        || String(a.court_id).localeCompare(String(b.court_id))
        || a.weekday - b.weekday || a.start_hour - b.start_hour)[0] || null;
    const recommendation = candidate ? {
      id: localRecommendationId([
        candidate.court_id, candidate.weekday, candidate.start_hour, candidate.end_hour,
        rangeStart, rangeEnd, candidate.comparable_days, candidate.available_hours,
        candidate.utilization_pct,
      ]),
      court_id: candidate.court_id, court_name: candidate.court_name,
      weekday: candidate.weekday, weekday_label: candidate.weekday_label,
      start_hour: candidate.start_hour, end_hour: candidate.end_hour,
      utilization_pct: candidate.utilization_pct,
      expected_empty_pct: Math.round((100 - candidate.utilization_pct) * 10) / 10,
      booked_hours: candidate.booked_hours,
      comparable_days: candidate.comparable_days,
      available_hours: candidate.available_hours,
      confidence: candidate.confidence, state: candidate.state,
      rate: candidate.rate,
      hourly_rate: candidate.rate,
      action_type: 'facebook_regular_price',
      discount_percent: 0,
      target_occurrences: 1,
      horizon_days: 28,
      target_pairs: 1,
      open_future_hours: candidate.open_future_hours,
      opportunity_value: candidate.opportunity_value,
    } : null;
    const availableHours = courtSignals.reduce((sum, row) => sum + row.available_hours, 0);
    const bookedHours = courtSignals.reduce((sum, row) => sum + row.booked_hours, 0);
    const futureHours = courtSignals.reduce((sum, row) => sum + row.open_future_hours, 0);
    const expectedUnsold = courtSignals.reduce((sum, row) => sum + row.expected_unsold_hours, 0);
    const reservations = eligibleReservationKeys.size;
    return {
      period: { from: rangeStart, to: rangeEnd, days_analyzed: learningDays, learning_days: learningDays, minimum_learning_days: 30 },
      kpis: {
        successful_reservations: reservations,
        booked_hours: Math.round(bookedHours * 100) / 100,
        available_hours: Math.round(availableHours * 100) / 100,
        utilization_pct: availableHours > 0 ? Math.round(Math.min(100, bookedHours * 100 / availableHours) * 10) / 10 : 0,
        predicted_28d_fill_pct: futureHours > 0 ? Math.round(Math.max(0, (futureHours - expectedUnsold) * 100 / futureHours) * 10) / 10 : 0,
        expected_unsold_hours: Math.round(expectedUnsold * 100) / 100,
        opportunity_value: Math.round(courtSignals.reduce((sum, row) => sum + row.opportunity_value, 0) * 100) / 100,
        action_ready_windows: courtSignals.filter(row => learningDays >= 30
          && row.comparable_days >= 8
          && ['medium', 'high'].includes(row.confidence)
          && ['persistent_vacancy', 'underused'].includes(row.state)
          && row.open_future_hours > 0).length,
      },
      heatmap,
      court_signals: courtSignals.sort((a, b) => b.opportunity_value - a.opportunity_value),
      recommendation,
      active_campaigns: activeCampaigns,
      active_experiments: activeExperiments,
      active_occurrences: activeExperiments.flatMap(experiment => experiment.occurrences || []),
      data_quality: {
        note: 'Demand learning includes only sellable one-hour slots and paid or downpayment-paid analytics-eligible confirmed/completed play through yesterday. Blocked dates, every enabled Maintenance rule type, and Open Play hours are excluded using the currently saved venue schedules. Pending, verifying, cancelled, rejected, failed, expired, and forfeited records do not influence demand.',
        successful_statuses: ['confirmed', 'completed'],
        successful_payment_statuses: ['paid', 'downpayment_paid'], through_date: rangeEnd,
        all_genuine_sources_included: true,
      },
    };
  }

  window.DB = {
    async getCourts() { return readDb().courts; },
    async saveCourt(court) {
      const db = readDb();
      const row = { ...court, id: String(court.id || localRef('court')).toLowerCase() };
      const idx = db.courts.findIndex(c => String(c.id) === String(row.id));
      if (idx >= 0) db.courts[idx] = { ...db.courts[idx], ...row };
      else db.courts.push(row);
      writeDb(db);
    },
    async deleteCourt(id) {
      const db = readDb();
      db.courts = db.courts.filter(c => String(c.id) !== String(id));
      writeDb(db);
    },

    async getBookings(filters = {}) {
      const opts = filters || {};
      return readDb().bookings
        .filter(b => !opts.date || b.date === opts.date)
        .filter(b => !opts.courtId || String(b.courtId) === String(opts.courtId))
        .filter(b => !opts.hostUserId || String(b.hostUserId) === String(opts.hostUserId))
        .filter(b => !opts.activeOnly || (b.status !== 'cancelled' && b.status !== 'forfeited'))
        .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
    },
    async getPublicFeaturedCourtHour() {
      const db = readDb();
      const today = localManilaDate();
      const now = Date.now();
      const experiment = (db.profitLearningExperiments || []).find(row =>
        row.status === 'active'
        && Number(row.target_pairs || 0) === 1
        && String(row.treatment_action || row.action_type || '').toLowerCase() === 'facebook_regular_price'
        && Number(row.discount_percent || 0) === 0);
      if (!experiment) return null;
      if ((db.demandCampaigns || []).some(row => row.status === 'active'
        && new Date(row.starts_at || 0).getTime() <= now
        && new Date(row.ends_at || 0).getTime() > now)) return null;
      const occurrence = (db.profitLearningOccurrences || [])
        .filter(row => String(row.experiment_id) === String(experiment.id)
          && row.arm === 'treatment')
        .sort((a, b) => String(a.play_date).localeCompare(String(b.play_date))
          || Number(a.slot_hour) - Number(b.slot_hour))[0];
      if (!occurrence) return null;

      const playDate = String(occurrence.play_date || '').slice(0, 10);
      const slotHour = Number(occurrence.slot_hour);
      const endHour = slotHour + 1;
      const expiresAt = new Date(
        `${playDate}T${String(slotHour).padStart(2, '0')}:00:00+08:00`,
      );
      if (!/^\d{4}-\d{2}-\d{2}$/.test(playDate)
        || !Number.isInteger(slotHour) || slotHour < 0 || slotHour > 23
        || !Number.isFinite(expiresAt.getTime()) || expiresAt.getTime() <= now
        || localDateDiff(today, playDate) < 0 || localDateDiff(today, playDate) > 28) return null;

      const court = (db.courts || []).find(row =>
        String(row.id) === String(occurrence.court_id));
      if (!court || court.blocked) return null;
      const blockedDates = new Set((db.blockedDates || []).map(row =>
        String(row?.date || row)));
      if (blockedDates.has(playDate)) return null;
      const openHour = Number(db.settings?.open_hour ?? 0);
      const closeHour = Number(db.settings?.close_hour ?? 24);
      if (!Number.isInteger(openHour) || openHour < 0 || openHour > 23
        || !Number.isInteger(closeHour) || closeHour < 1 || closeHour > 24
        || slotHour < openHour || slotHour >= closeHour) return null;
      if (localFeaturedScheduleHourUnavailable(
        db, playDate, slotHour, occurrence.court_id,
      )) return null;
      if ((db.bookings || []).some(booking => localProfitBookingOccupies(
        booking, occurrence.court_id, playDate, slotHour,
      ))) return null;

      const regularRate = localDemandSlotRate(db, occurrence.court_id, slotHour);
      if (!(regularRate > 0)
        || Math.abs(regularRate - Number(occurrence.regular_rate_snapshot || 0)) > 0.001) return null;

      let changed = false;
      if (!String(occurrence.public_placement_token || '').trim()) {
        occurrence.public_placement_token = localRef('placement').toLowerCase();
        changed = true;
      }
      const activationExists = (db.profitLearningOccurrenceEvents || []).some(event =>
        String(event.occurrence_id) === String(occurrence.id)
        && event.event_type === 'placement_activated');
      if (!activationExists) {
        db.profitLearningOccurrenceEvents.push({
          id: localRef('event').toLowerCase(),
          experiment_id: experiment.id,
          occurrence_id: occurrence.id,
          event_type: 'placement_activated',
          event_at: nowIso(),
          actor_id: experiment.created_by || null,
          metadata: { surface: 'public_booking', price_mode: 'regular' },
        });
        changed = true;
      }
      if (changed) writeDb(db);

      return {
        placementToken: String(occurrence.public_placement_token),
        courtId: String(occurrence.court_id),
        courtName: String(court.name || experiment.court_name || occurrence.court_id),
        playDate,
        slotHour,
        endHour,
        regularRate,
        expiresAt: expiresAt.toISOString(),
      };
    },
    async recordFeaturedCourtPlacementEvent(placementToken, eventType) {
      const token = String(placementToken || '').trim();
      const event = String(eventType || '').trim().toLowerCase();
      if (!token || !['impression', 'open', 'slot_click', 'booking_started'].includes(event)) {
        return { recorded: false };
      }
      const sessionToken = _pbFeaturedCourtSessionToken();
      if (!sessionToken) return { recorded: false };
      const placement = await this.getPublicFeaturedCourtHour();
      if (!placement || token !== placement.placementToken) return { recorded: false };

      const db = readDb();
      const occurrence = (db.profitLearningOccurrences || []).find(row =>
        String(row.public_placement_token || '') === token);
      if (!occurrence) return { recorded: false };
      const sessionHash = localRecommendationId([
        'featured-court-session', token, sessionToken,
      ]).toLowerCase();
      const duplicate = (db.profitLearningPublicPlacementEvents || []).some(row =>
        String(row.occurrence_id) === String(occurrence.id)
        && row.event_type === event
        && row.session_hash === sessionHash);
      if (duplicate) return { recorded: false, idempotent: true };

      db.profitLearningPublicPlacementEvents.push({
        id: localRef('placement-event').toLowerCase(),
        experiment_id: occurrence.experiment_id,
        occurrence_id: occurrence.id,
        event_type: event,
        session_hash: sessionHash,
        source_channel: _pbFeaturedCourtSource(),
        event_at: nowIso(),
      });
      writeDb(db);
      return { recorded: true };
    },
    async getOwnerIntelligence(filters = {}) {
      const db = readDb();
      return window.OwnerIntelligence.buildLocalSnapshot({
        bookings: db.bookings,
        courts: db.courts,
        settings: db.settings,
        blockedDates: db.blockedDates || [],
        from: filters.from || null,
        to: filters.to || null,
        courtId: filters.courtId || null,
      });
    },
    async getDemandGrowthIntelligence(filters = {}) {
      const db = readDb();
      const today = localManilaDate();
      let changed = false;
      (db.profitLearningExperiments || []).forEach(experiment => {
        if (experiment.status === 'active'
          && Number(experiment.target_pairs || 1) === 1
          && experiment.scheduled_through
          && String(experiment.scheduled_through) < today) {
          experiment.status = 'completed';
          experiment.ended_at = nowIso();
          experiment.updated_at = experiment.ended_at;
          changed = true;
        }
      });
      if (changed) writeDb(db);
      return buildLocalDemandGrowthIntelligence(db, filters || {});
    },
    async createProfitLearningExperimentFromRecommendation(recommendationId, options = {}) {
      const session = window.Auth?.getSession?.();
      if (!session || !['owner', 'court_owner'].includes(session.role) || (session.status && session.status !== 'active')) {
        throw new Error('Only active system owners and court owners can start a protected growth test.');
      }
      const db = readDb();
      if ((db.demandCampaigns || []).some(row => row.status === 'active')) {
        throw new Error('End the active smart offer before starting a protected growth test.');
      }
      const cleanId = String(recommendationId || '').trim().toUpperCase();
      // Local demo data can contain a legacy eight-pair run. Retire it so it
      // cannot block the new single, near-term Best Move.
      (db.profitLearningExperiments || []).forEach(row => {
        if (row.status === 'active' && Number(row.target_pairs || 8) !== 1) {
          row.status = 'stopped';
          row.ended_at = nowIso();
          row.updated_at = row.ended_at;
        }
      });
      const existing = (db.profitLearningExperiments || []).find(row => row.status === 'active');
      if (existing) {
        if (String(existing.source_recommendation_id).toUpperCase() === cleanId) {
          return { created: false, idempotent: true, ...localProfitLearningExperimentSummary(db, existing) };
        }
        throw new Error('One protected growth test is already active. End it before starting another.');
      }
      const snapshot = buildLocalDemandGrowthIntelligence(db, {
        courtId: options.courtId ? String(options.courtId) : null,
      });
      const recommendation = snapshot.recommendation;
      if (!recommendation || String(recommendation.id).toUpperCase() !== cleanId
        || recommendation.action_type !== 'facebook_regular_price'
        || Number(recommendation.end_hour) !== Number(recommendation.start_hour) + 1) {
        throw new Error('This growth recommendation changed. Refresh Insights before starting it.');
      }
      const court = (db.courts || []).find(row => String(row.id) === String(recommendation.court_id));
      if (!court || court.blocked) throw new Error('The recommended court is not available.');
      const blockedDates = new Set((db.blockedDates || []).map(row => String(row?.date || row)));
      const targetOccurrences = 1;
      const candidates = [];
      const today = localManilaDate();
      for (let offset = 1; offset <= 28 && candidates.length < targetOccurrences; offset += 1) {
        const playDate = localDateAdd(today, offset);
        if (localIsoWeekday(playDate) !== Number(recommendation.weekday)
          || blockedDates.has(playDate)
          || localFeaturedScheduleHourUnavailable(
            db, playDate, Number(recommendation.start_hour), recommendation.court_id,
          )
          || (db.bookings || []).some(booking => localProfitBookingOccupies(
            booking, recommendation.court_id, playDate, recommendation.start_hour,
          ))) continue;
        const rate = localDemandSlotRate(db, recommendation.court_id, recommendation.start_hour);
        if (!(rate > 0)) continue;
        candidates.push({ playDate, rate });
      }
      if (candidates.length < targetOccurrences) {
        throw new Error('No eligible one-hour court time is available in the next 28 days. Choose another Best Move.');
      }
      const createdAt = nowIso();
      const experiment = {
        id: localRef('profit').toLowerCase(),
        source_recommendation_id: cleanId,
        court_id: String(recommendation.court_id),
        court_name: recommendation.court_name || court.name || String(recommendation.court_id),
        weekday: Number(recommendation.weekday),
        weekday_label: recommendation.weekday_label,
        slot_hour: Number(recommendation.start_hour),
        start_hour: Number(recommendation.start_hour),
        end_hour: Number(recommendation.start_hour) + 1,
        action_type: 'facebook_regular_price',
        treatment_action: 'facebook_regular_price',
        target_occurrences: 1,
        horizon_days: 28,
        target_pairs: 1,
        status: 'active',
        baseline_period_from: snapshot.period?.from || null,
        baseline_period_to: snapshot.period?.to || null,
        baseline_utilization_pct: Number(recommendation.utilization_pct || 0),
        baseline_comparable_days: Number(recommendation.comparable_days || 0),
        baseline_hourly_rate: Number(recommendation.hourly_rate ?? recommendation.rate ?? 0),
        created_by: session.id,
        created_at: createdAt,
        started_at: createdAt,
      };
      db.profitLearningExperiments.push(experiment);
      const candidate = candidates[0];
      const occurrence = {
        id: localRef('occ').toLowerCase(),
        experiment_id: experiment.id,
        pair_no: 1,
        batch_no: 1,
        court_id: experiment.court_id,
        play_date: candidate.playDate,
        slot_hour: experiment.slot_hour,
        arm: 'treatment',
        regular_rate_snapshot: candidate.rate,
        pricing_digest: localRecommendationId([experiment.court_id, candidate.playDate, experiment.slot_hour, candidate.rate]),
        public_placement_token: localRef('placement').toLowerCase(),
        assigned_at: createdAt,
      };
      db.profitLearningOccurrences.push(occurrence);
      db.profitLearningOccurrenceEvents.push({
        id: localRef('event').toLowerCase(),
        experiment_id: experiment.id,
        occurrence_id: occurrence.id,
        event_type: 'placement_activated',
        event_at: createdAt,
        actor_id: session.id,
        metadata: { surface: 'public_booking', price_mode: 'regular' },
      });
      experiment.scheduled_through = candidate.playDate;
      writeDb(db);
      return { created: true, idempotent: false, ...localProfitLearningExperimentSummary(db, experiment) };
    },
    async recordProfitLearningFacebookPublication(experimentId, occurrenceIds = [], metadata = {}) {
      const session = window.Auth?.getSession?.();
      if (!session || !['owner', 'court_owner'].includes(session.role) || (session.status && session.status !== 'active')) {
        throw new Error('Only active system owners and court owners can record a Facebook promotion.');
      }
      const db = readDb();
      const experiment = (db.profitLearningExperiments || []).find(row =>
        String(row.id) === String(experimentId) && row.status === 'active');
      if (!experiment) throw new Error('The protected growth test is not active.');
      const ids = new Set((occurrenceIds || []).map(String));
      const rows = (db.profitLearningOccurrences || []).filter(row =>
        String(row.experiment_id) === String(experiment.id) && ids.has(String(row.id)));
      if (!rows.length || rows.some(row => row.arm !== 'treatment')) {
        throw new Error('Only assigned promotion occurrences can be marked as posted.');
      }
      const today = localManilaDate();
      if (rows.some(row => String(row.play_date) < today)) {
        throw new Error('A past occurrence cannot be marked as newly promoted.');
      }
      const added = [];
      rows.forEach(row => {
        const duplicate = (db.profitLearningOccurrenceEvents || []).some(event =>
          String(event.occurrence_id) === String(row.id) && event.event_type === 'facebook_published');
        if (duplicate) return;
        const event = {
          id: localRef('event').toLowerCase(), experiment_id: experiment.id,
          occurrence_id: row.id, event_type: 'facebook_published', event_at: nowIso(),
          actor_id: session.id, metadata: metadata || {},
        };
        db.profitLearningOccurrenceEvents.push(event);
        added.push(event);
      });
      writeDb(db);
      return { recorded: added.length, experiment_id: experiment.id };
    },
    async finalizeProfitLearningOccurrenceOutcomes(experimentId) {
      const session = window.Auth?.getSession?.();
      if (!session || !['owner', 'court_owner'].includes(session.role) || (session.status && session.status !== 'active')) {
        throw new Error('Only active system owners and court owners can refresh growth-test outcomes.');
      }
      const db = readDb();
      const experiment = (db.profitLearningExperiments || []).find(row => String(row.id) === String(experimentId));
      if (!experiment) throw new Error('The protected growth test was not found.');
      const summary = localProfitLearningExperimentSummary(db, experiment);
      writeDb(db);
      return { experiment_id: experiment.id, ...summary.results };
    },
    async getProfitLearningExperimentResults(experimentId) {
      const db = readDb();
      const experiment = (db.profitLearningExperiments || []).find(row => String(row.id) === String(experimentId));
      if (!experiment) throw new Error('The protected growth test was not found.');
      return localProfitLearningExperimentSummary(db, experiment).results;
    },
    async endProfitLearningExperiment(experimentId) {
      const session = window.Auth?.getSession?.();
      if (!session || !['owner', 'court_owner'].includes(session.role) || (session.status && session.status !== 'active')) {
        throw new Error('Only active system owners and court owners can end a protected growth test.');
      }
      const db = readDb();
      const experiment = (db.profitLearningExperiments || []).find(row => String(row.id) === String(experimentId));
      if (!experiment) throw new Error('The protected growth test was not found.');
      if (experiment.status === 'active') {
        experiment.status = 'stopped';
        experiment.ended_by = session.id;
        experiment.ended_at = nowIso();
      }
      writeDb(db);
      return { experiment_id: experiment.id, status: experiment.status, ended_at: experiment.ended_at || null };
    },
    async getPublicDemandCampaignSlotOffers(date) {
      const offerDate = String(date || '').trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(offerDate) || offerDate <= localManilaDate()) return [];
      const db = readDb();
      const now = Date.now();
      const campaign = (db.demandCampaigns || []).find(row => row.status === 'active'
        && new Date(row.starts_at).getTime() <= now
        && new Date(row.ends_at).getTime() > now
        && localIsoWeekday(offerDate) === Number(row.weekday));
      if (!campaign) return [];
      const effectiveUsage = (db.demandCampaignRedemptions || []).filter(redemption =>
        redemption.campaign_id === campaign.id
        && (redemption.status === 'redeemed'
          || (redemption.status === 'reserved'
            && new Date(redemption.reserved_until).getTime() > now))).length;
      if (effectiveUsage >= Number(campaign.max_redemptions || 0)) return [];
      const discountPercent = Number(campaign.discount_percent || 0);
      if (!Number.isFinite(discountPercent) || discountPercent <= 0 || discountPercent > 10) return [];
      const offers = [];
      for (let slotHour = Number(campaign.start_hour); slotHour < Number(campaign.end_hour); slotHour += 1) {
        const regularRate = localDemandSlotRate(db, campaign.court_id, slotHour);
        if (regularRate <= 0) continue;
        offers.push({
          courtId: String(campaign.court_id),
          offerDate,
          slotHour,
          discountPercent,
          regularRate,
          offerRate: Math.round(regularRate * (100 - discountPercent)) / 100,
          endsAt: campaign.ends_at,
        });
      }
      return offers;
    },
    async getPublicDemandCampaignFeaturedOffers() {
      const db = readDb();
      const now = Date.now();
      const today = localManilaDate();
      const campaign = (db.demandCampaigns || []).find(row => row.status === 'active'
        && new Date(row.starts_at).getTime() <= now
        && new Date(row.ends_at).getTime() > now);
      if (!campaign) return [];

      const effectiveUsage = (db.demandCampaignRedemptions || []).filter(redemption =>
        redemption.campaign_id === campaign.id
        && (redemption.status === 'redeemed'
          || (redemption.status === 'reserved'
            && new Date(redemption.reserved_until).getTime() > now))).length;
      if (effectiveUsage >= Number(campaign.max_redemptions || 0)) return [];

      const discountPercent = Number(campaign.discount_percent || 0);
      if (!Number.isFinite(discountPercent) || discountPercent <= 0 || discountPercent > 10) return [];
      const court = (db.courts || []).find(row => String(row.id) === String(campaign.court_id));
      if (!court || court.blocked) return [];

      const blockedDates = new Set((db.blockedDates || []).map(row => String(row?.date || row)));
      const operatingOpen = Number(db.settings?.open_hour ?? 0);
      const operatingClose = Number(db.settings?.close_hour ?? 24);
      const scheduleJson = key => {
        const raw = db.settings?.[key];
        if (!raw) return {};
        if (typeof raw === 'object' && !Array.isArray(raw)) return raw;
        try { return JSON.parse(String(raw)) || {}; } catch (_) { return {}; }
      };
      const fallbackScheduleOccupies = (date, slotHour) => {
        const appliesToCourt = config => {
          const courtIds = Array.isArray(config?.courtIds) ? config.courtIds.map(String).filter(Boolean) : [];
          return courtIds.length === 0 || courtIds.includes(String(campaign.court_id));
        };
        const matchesTime = config => {
          const start = Number(config?.start), end = Number(config?.end);
          if (!Number.isInteger(start) || start < 0 || start > 23
            || !Number.isInteger(end) || end < 0 || end > 24 || start === end) return false;
          return start < end ? slotHour >= start && slotHour < end : slotHour >= start || slotHour < end;
        };
        const occurrenceDate = config =>
          Number(config?.start) > Number(config?.end) && slotHour < Number(config?.end)
            ? localDateAdd(date, -1) : date;
        const enabled = config => config?.enabled === true || String(config?.enabled || '').toLowerCase() === 'true';
        const calendarDay = value => new Date(`${value}T12:00:00Z`).getUTCDay();
        const openPlay = scheduleJson('open_play_config');
        if (enabled(openPlay) && appliesToCourt(openPlay) && matchesTime(openPlay)) {
          const scheduledDate = occurrenceDate(openPlay);
          if ((Array.isArray(openPlay.days) ? openPlay.days.map(Number) : []).includes(calendarDay(scheduledDate))
            || (Array.isArray(openPlay.specificDates) ? openPlay.specificDates.map(String) : []).includes(scheduledDate)) {
            return true;
          }
        }
        const maintenance = scheduleJson('maintenance_config');
        const rules = Array.isArray(maintenance.rules)
          ? maintenance.rules : Object.keys(maintenance).length ? [maintenance] : [];
        return rules.some(rule => {
          if (!enabled(rule) || !appliesToCourt(rule) || !matchesTime(rule)) return false;
          const scheduledDate = occurrenceDate(rule);
          const mode = String(rule.mode || 'specific').toLowerCase();
          if (mode === 'weekly') {
            return (Array.isArray(rule.recurring?.days) ? rule.recurring.days.map(Number) : [])
              .includes(calendarDay(scheduledDate));
          }
          if (mode === 'monthly') return Number(rule.recurring?.day) === Number(scheduledDate.slice(8, 10));
          return mode === 'specific'
            && (Array.isArray(rule.dates) ? rule.dates.map(String) : []).includes(scheduledDate);
        });
      };
      const scheduleOccupies = (date, slotHour) =>
        typeof window !== 'undefined' && window.OwnerIntelligence?.scheduleHourUnavailable
          ? window.OwnerIntelligence.scheduleHourUnavailable(date, slotHour, campaign.court_id, db.settings || {})
          : fallbackScheduleOccupies(date, slotHour);
      const freshHoldCutoff = now - PB_RESERVATION_HOLD_MINUTES * 60 * 1000;
      const bookingOccupies = (date, slotHour) => (db.bookings || []).some(booking => {
        if (String(booking.courtId || booking.court_id) !== String(campaign.court_id)
          || String(booking.date || '') !== date) return false;
        const status = String(booking.status || '').toLowerCase();
        if (status === 'cancelled' || status === 'forfeited') return false;
        if (status === 'verifying') {
          const createdAt = new Date(booking.createdAt || booking.created_at || '').getTime();
          if (Number.isFinite(createdAt) && createdAt <= freshHoldCutoff) return false;
        }
        return (booking.slots || []).some(value => Number(value) === Number(slotHour));
      });

      const featured = [];
      for (let offset = 1; offset <= 28 && featured.length < 6; offset += 1) {
        const offerDate = localDateAdd(today, offset);
        if (blockedDates.has(offerDate)
          || localIsoWeekday(offerDate) !== Number(campaign.weekday)) continue;
        for (let slotHour = Number(campaign.start_hour);
          slotHour < Number(campaign.end_hour) && featured.length < 6;
          slotHour += 1) {
          if (!Number.isFinite(operatingOpen) || !Number.isFinite(operatingClose)
            || slotHour < operatingOpen || slotHour >= operatingClose) continue;
          if (scheduleOccupies(offerDate, slotHour)
            || bookingOccupies(offerDate, slotHour)) continue;
          const regularRate = localDemandSlotRate(db, campaign.court_id, slotHour);
          if (regularRate <= 0) continue;
          featured.push({
            courtId: String(campaign.court_id),
            courtName: String(court.name || campaign.court_name_snapshot || campaign.court_id),
            offerDate,
            slotHour,
            discountPercent,
            regularRate,
            offerRate: Math.round(regularRate * (100 - discountPercent)) / 100,
            endsAt: campaign.ends_at,
          });
        }
      }
      return featured;
    },
    async createDemandCampaignFromRecommendation(recommendationId, options = {}) {
      const session = window.Auth?.getSession?.();
      if (!session || !['owner', 'court_owner'].includes(session.role) || (session.status && session.status !== 'active')) {
        throw new Error('Only active system owners and court owners can create a demand campaign.');
      }
      const db = readDb();
      const now = Date.now();
      db.demandCampaigns.forEach(campaign => {
        if (campaign.status === 'active' && new Date(campaign.ends_at).getTime() <= now) {
          campaign.status = 'ended'; campaign.ended_at = nowIso(); campaign.updated_at = nowIso();
        }
      });
      if ((db.profitLearningExperiments || []).some(experiment => experiment.status === 'active')) {
        throw new Error('End the active protected growth test before starting a smart offer.');
      }
      const cleanId = String(recommendationId || '').trim().toUpperCase();
      const active = db.demandCampaigns.find(campaign => campaign.status === 'active');
      if (active) {
        if (active.source_recommendation_id === cleanId) {
          writeDb(db);
          return { created: false, idempotent: true, campaign_id: active.id, status: active.status, starts_at: active.starts_at, ends_at: active.ends_at };
        }
        throw new Error('A growth campaign is already active. End it before applying another recommendation.');
      }
      const snapshot = buildLocalDemandGrowthIntelligence(db, {
        courtId: options.courtId ? String(options.courtId) : null,
      });
      const recommendation = snapshot.recommendation;
      if (!recommendation || recommendation.id !== cleanId) {
        throw new Error('This demand recommendation changed. Refresh Insights before applying it.');
      }
      const prior = db.demandCampaigns.find(campaign => campaign.source_recommendation_id === cleanId);
      const priorCampaignIds = new Set(db.demandCampaigns
        .filter(campaign => campaign.source_recommendation_id === cleanId)
        .map(campaign => campaign.id));
      const priorUsage = db.demandCampaignRedemptions.filter(redemption =>
        priorCampaignIds.has(redemption.campaign_id)
        && (redemption.status === 'redeemed'
          || (redemption.status === 'reserved'
            && new Date(redemption.reserved_until).getTime() > now))).length;
      const remainingRedemptions = Math.min(20, Number(recommendation.max_redemptions || 20)) - priorUsage;
      if (remainingRedemptions <= 0) {
        throw new Error('This smart offer has already reached its 20-booking safety limit.');
      }
      const startsAt = nowIso();
      const campaign = {
        id: localRef('demand').toLowerCase(),
        source_recommendation_id: cleanId,
        court_id: recommendation.court_id,
        court_name_snapshot: recommendation.court_name,
        court_name: recommendation.court_name,
        weekday: recommendation.weekday,
        start_hour: recommendation.start_hour,
        end_hour: recommendation.end_hour,
        discount_percent: Math.min(10, Number(recommendation.discount_percent || 10)),
        max_redemptions: remainingRedemptions,
        starts_at: startsAt,
        ends_at: new Date(new Date(startsAt).getTime() + Math.min(28, Number(recommendation.valid_days || 28)) * 86400000).toISOString(),
        status: 'active',
        baseline_period_from: snapshot.period.from,
        baseline_period_to: snapshot.period.to,
        baseline_utilization_pct: recommendation.utilization_pct,
        baseline_comparable_days: recommendation.comparable_days,
        baseline_available_hours: recommendation.available_hours,
        baseline_confidence: recommendation.confidence,
        baseline_state: recommendation.state,
        baseline_open_future_hours: recommendation.open_future_hours,
        baseline_opportunity_value: recommendation.opportunity_value,
        created_by: session.id,
        created_at: startsAt,
        updated_at: startsAt,
      };
      db.demandCampaigns.push(campaign);
      writeDb(db);
      return {
        created: true, restarted: !!prior, idempotent: false, campaign_id: campaign.id,
        recommendation_id: cleanId, court_id: campaign.court_id,
        court_name: campaign.court_name_snapshot, weekday: campaign.weekday,
        start_hour: campaign.start_hour, end_hour: campaign.end_hour,
        discount_percent: campaign.discount_percent,
        max_redemptions: campaign.max_redemptions, status: campaign.status,
        starts_at: campaign.starts_at, ends_at: campaign.ends_at,
      };
    },
    async endDemandCampaign(campaignId) {
      const session = window.Auth?.getSession?.();
      if (!session || !['owner', 'court_owner'].includes(session.role) || (session.status && session.status !== 'active')) {
        throw new Error('Only active system owners and court owners can end a demand campaign.');
      }
      const db = readDb();
      const campaign = db.demandCampaigns.find(row => String(row.id) === String(campaignId));
      if (!campaign) throw new Error('Demand campaign was not found.');
      campaign.status = 'ended';
      campaign.ended_by = session.id;
      campaign.ended_at = campaign.ended_at || nowIso();
      campaign.updated_at = nowIso();
      writeDb(db);
      return { campaign_id: campaign.id, status: campaign.status, ended_at: campaign.ended_at };
    },
    async applyMatchingDemandCampaign(bookingRefs) {
      const db = readDb();
      const refs = [...new Set((bookingRefs || []).map(String))].sort();
      if (!refs.length) return { applied: false, reason: 'no_booking_holds' };
      const now = Date.now();
      db.demandCampaignRedemptions.forEach(redemption => {
        if (redemption.status === 'reserved' && new Date(redemption.reserved_until).getTime() <= now) {
          redemption.status = 'released'; redemption.released_at = nowIso(); redemption.updated_at = nowIso();
        }
      });
      const campaign = db.demandCampaigns.find(row => row.status === 'active'
        && new Date(row.starts_at).getTime() <= now && new Date(row.ends_at).getTime() > now);
      if (!campaign) { writeDb(db); return { applied: false, reason: 'no_active_campaign' }; }
      const selected = refs.map(ref => db.bookings.find(booking => String(booking.ref) === ref));
      const today = localManilaDate();
      if (selected.some(booking => !booking || booking.status !== 'verifying'
        || new Date(booking.createdAt || booking.created_at).getTime() <= now - 15 * 60000
        || String(booking.date || '') <= today)) {
        throw new Error('The booking reservation expired or changed. Please select the slots again.');
      }
      const identities = new Set(selected.map(booking => booking.groupRef || booking.bookingGroupRef || booking.ref));
      if (identities.size !== 1) throw new Error('Demand pricing can be applied to one booking group at a time.');
      const identity = [...identities][0];
      const activeGroup = db.bookings.filter(booking =>
        String(booking.groupRef || booking.bookingGroupRef || booking.ref) === String(identity)
        && !['cancelled', 'forfeited'].includes(booking.status));
      if (activeGroup.length !== refs.length) throw new Error('The complete booking group is required for automatic demand pricing.');
      if (selected.some(booking => booking.voucherId || Number(booking.voucherDiscountAmount || 0) > 0)) {
        return { applied: false, reason: 'voucher_already_applied' };
      }
      if (selected.some(booking => booking.demandCampaignId && booking.demandCampaignId !== campaign.id)) {
        return { applied: false, reason: 'demand_campaign_already_applied' };
      }
      const groupKey = refs.join('|');
      const existing = db.demandCampaignRedemptions.find(row => row.campaign_id === campaign.id && row.booking_group_key === groupKey);
      if (existing) {
        return {
          applied: existing.status !== 'released', idempotent: true,
          campaign_id: campaign.id, discount_percent: campaign.discount_percent,
          discount_amount: existing.discount_amount,
          allocations: selected.filter(booking => existing.booking_refs.includes(booking.ref)).map(booking => ({
            ref: booking.ref, gross_total: booking.demandCampaignGrossTotal,
            discount_amount: booking.demandCampaignDiscountAmount, total: booking.total,
          })),
        };
      }
      const matching = selected.map(booking => {
        const eligibleSlots = (booking.slots || []).map(Number).filter(slot =>
          Number.isInteger(slot)
          && slot >= Number(campaign.start_hour)
          && slot < Number(campaign.end_hour));
        return { booking, eligibleSlots };
      }).filter(row => String(row.booking.courtId) === String(campaign.court_id)
        && localIsoWeekday(row.booking.date) === Number(campaign.weekday)
        && row.eligibleSlots.length > 0
        && !row.booking.demandCampaignId);
      if (!matching.length) return { applied: false, reason: 'booking_not_in_campaign_window' };
      const usage = db.demandCampaignRedemptions.filter(row => row.campaign_id === campaign.id
        && ['reserved', 'redeemed'].includes(row.status)).length;
      if (usage >= Number(campaign.max_redemptions)) return { applied: false, reason: 'campaign_limit_reached' };
      const feeRate = Number(db.settings.maintenance_fee ?? db.settings.service_fee_rate ?? 0);
      const flatFee = String(db.settings.fee_type || 'per_hour') === 'flat';
      const basis = matching.map(({ booking, eligibleSlots }) => {
        const gross = Number(booking.demandCampaignGrossTotal ?? booking.grossTotal ?? booking.total ?? 0);
        const snapshotFee = Number(booking.bookingFeeAmountSnapshot ?? booking.booking_fee_amount_snapshot);
        const configuredFee = flatFee ? feeRate : feeRate * Number(booking.duration || booking.slots?.length || 0);
        const fee = Math.min(gross, Number.isFinite(snapshotFee) && snapshotFee >= 0 ? snapshotFee : configuredFee);
        const eligibleCourtAmount = eligibleSlots.reduce(
          (sum, slot) => sum + localDemandSlotRate(db, booking.courtId, slot),
          0,
        );
        return {
          booking,
          gross,
          eligible: Math.min(Math.max(0, gross - fee), eligibleCourtAmount),
        };
      });
      const grossAmount = basis.reduce((sum, row) => sum + row.gross, 0);
      const eligibleAmount = basis.reduce((sum, row) => sum + row.eligible, 0);
      const discount = Math.round(Math.min(eligibleAmount, eligibleAmount * Number(campaign.discount_percent) / 100) * 100) / 100;
      if (discount <= 0) return { applied: false, reason: 'no_discount' };
      let allocated = 0;
      const allocations = basis.map((row, index) => {
        const itemDiscount = index === basis.length - 1 ? discount - allocated
          : Math.round(discount * row.eligible / eligibleAmount * 100) / 100;
        allocated += itemDiscount;
        Object.assign(row.booking, {
          demandCampaignId: campaign.id,
          demandCampaignDiscountPercent: Number(campaign.discount_percent),
          demandCampaignDiscountAmount: itemDiscount,
          demandCampaignGrossTotal: row.gross,
          grossTotal: row.gross,
          total: row.gross - itemDiscount,
        });
        return { ref: row.booking.ref, gross_total: row.gross, discount_amount: itemDiscount, total: row.booking.total };
      });
      const reservedUntil = new Date(Math.min(...selected.map(booking =>
        new Date(booking.createdAt || booking.created_at).getTime() + 15 * 60000))).toISOString();
      db.demandCampaignRedemptions.push({
        id: localRef('demand-redemption').toLowerCase(), campaign_id: campaign.id,
        booking_group_key: groupKey, booking_refs: basis.map(row => row.booking.ref),
        gross_amount: grossAmount, eligible_court_amount: eligibleAmount,
        discount_amount: discount, status: 'reserved', reserved_until: reservedUntil,
        created_at: nowIso(), updated_at: nowIso(),
      });
      writeDb(db);
      return {
        applied: true, idempotent: false, campaign_id: campaign.id,
        campaign_name: `${campaign.court_name_snapshot} ${campaign.start_hour}:00-${campaign.end_hour}:00 demand offer`,
        discount_percent: campaign.discount_percent, discount_amount: discount,
        gross_amount: grossAmount, total: grossAmount - discount,
        allocations, reserved_until: reservedUntil,
      };
    },
    async getMyHostBookings() {
      const session = window.Auth?.getSession?.();
      if (!session || session.role !== 'host' || (session.status && session.status !== 'active')) {
        throw new Error('An active host account is required to load bookings.');
      }
      return readDb().bookings
        .filter(booking => booking.hostBooking && booking.email !== 'reserve@hold.internal')
        .filter(booking => String(booking.hostUserId || '') === String(session.id || ''))
        .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
    },
    async addBooking(booking) {
      const db = readDb();
      const existing = db.bookings
        .filter(b => String(b.courtId) === String(booking.courtId) && b.date === booking.date && b.status !== 'cancelled' && b.status !== 'forfeited');
      if (hasSlotConflict(existing, booking)) {
        throw new Error('One or more time slots are no longer available. Please refresh and choose a different time.');
      }
      const row = {
        ...booking,
        ref: booking.ref || localRef('PB'),
        receivedAccount: receivedAccountForBooking(booking),
        analyticsEligible: booking.analyticsEligible !== false,
        demandCampaignId: null,
        demandCampaignDiscountPercent: null,
        demandCampaignDiscountAmount: 0,
        demandCampaignGrossTotal: null,
        createdAt: booking.createdAt || nowIso(),
      };
      db.bookings.push(row);
      writeDb(db);
    },
    async getBookingByRef(ref) { return readDb().bookings.find(b => String(b.ref) === String(ref)) || null; },
    async getBookingsByGroupRef(groupRef) { return groupRef ? readDb().bookings.filter(b => String(b.groupRef || '') === String(groupRef)) : []; },
    async getVouchers() { return readDb().vouchers.slice().sort((a, b) => String(b.created_at).localeCompare(String(a.created_at))); },
    async saveVoucher(voucher) {
      const db = readDb();
      const now = nowIso();
      const id = voucher.id || localRef('voucher').toLowerCase();
      const row = {
        id,
        code: String(voucher.code || '').trim().toUpperCase(),
        name: String(voucher.name || '').trim(),
        description: String(voucher.description || '').trim() || null,
        discount_type: voucher.discountType,
        discount_value: Number(voucher.discountValue),
        max_discount: voucher.maxDiscount == null || voucher.maxDiscount === '' ? null : Number(voucher.maxDiscount),
        minimum_spend: Number(voucher.minimumSpend || 0),
        usage_limit: voucher.usageLimit == null || voucher.usageLimit === '' ? null : Number(voucher.usageLimit),
        applicable_court_ids: Array.isArray(voucher.courtIds) ? voucher.courtIds.map(String) : [],
        starts_at: voucher.startsAt || null,
        ends_at: voucher.endsAt || null,
        active: voucher.active !== false,
        archived_at: voucher.archivedAt || null,
        created_at: db.vouchers.find(v => v.id === id)?.created_at || now,
        updated_at: now,
      };
      if (db.vouchers.some(v => v.id !== id && v.code === row.code)) throw new Error('Voucher code already exists.');
      const index = db.vouchers.findIndex(v => v.id === id);
      if (index >= 0) db.vouchers[index] = row; else db.vouchers.push(row);
      writeDb(db);
      return row;
    },
    async setVoucherActive(id, active) {
      const db = readDb();
      const row = db.vouchers.find(v => v.id === id);
      if (!row) throw new Error('Voucher not found.');
      row.active = !!active; row.updated_at = nowIso(); writeDb(db); return row;
    },
    async getVoucherRedemptions(voucherId = null) {
      return readDb().voucherRedemptions.filter(row => !voucherId || row.voucher_id === voucherId).sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
    },
    async applyBookingVoucher(code, bookingRefs) {
      const db = readDb();
      const voucher = db.vouchers.find(v => v.code === String(code || '').trim().toUpperCase());
      const now = Date.now();
      if (!voucher) throw new Error('Code is not valid for this booking.');
      if (!voucher.active || voucher.archived_at) throw new Error('This voucher is not active.');
      if (voucher.starts_at && new Date(voucher.starts_at).getTime() > now) throw new Error('This voucher is not active yet.');
      if (voucher.ends_at && new Date(voucher.ends_at).getTime() <= now) throw new Error('This voucher has expired.');
      const selected = bookingRefs.map(ref => db.bookings.find(b => String(b.ref) === String(ref))).filter(Boolean);
      if (selected.length !== bookingRefs.length || selected.some(b => b.status !== 'verifying')) throw new Error('The booking reservation expired or changed.');
      const selectedRefs = new Set(selected.map(booking => String(booking.ref)));
      let replacedDemandCampaign = false;
      db.demandCampaignRedemptions
        .filter(redemption => redemption.status === 'reserved'
          && (redemption.booking_refs || []).some(ref => selectedRefs.has(String(ref))))
        .forEach(redemption => {
          let releasedRows = 0;
          selected.forEach(booking => {
            if (String(booking.demandCampaignId || '') !== String(redemption.campaign_id || '')
              || !(redemption.booking_refs || []).map(String).includes(String(booking.ref))) return;
            const gross = Number(booking.demandCampaignGrossTotal ?? booking.grossTotal ?? booking.total ?? 0);
            Object.assign(booking, {
              total: gross,
              grossTotal: gross,
              demandCampaignId: null,
              demandCampaignDiscountPercent: null,
              demandCampaignDiscountAmount: 0,
              demandCampaignGrossTotal: null,
            });
            releasedRows += 1;
          });
          if (releasedRows > 0) {
            redemption.status = 'released';
            redemption.released_at = redemption.released_at || nowIso();
            redemption.updated_at = nowIso();
            replacedDemandCampaign = true;
          }
        });
      if (selected.some(b => b.demandCampaignId || Number(b.demandCampaignDiscountAmount || 0) > 0)) throw new Error('A finalized smart growth offer cannot be replaced by a voucher.');
      if (selected.some(b => b.voucherId && b.voucherId !== voucher.id)) throw new Error('Remove the current voucher before applying a different code.');
      const courtIds = new Set((voucher.applicable_court_ids || []).map(String));
      if (courtIds.size && selected.some(b => !courtIds.has(String(b.courtId)))) throw new Error('This voucher does not apply to one or more selected courts.');
      const feeRate = Number(db.settings.maintenance_fee ?? db.settings.service_fee_rate ?? 0);
      const flatFee = String(db.settings.fee_type || 'per_hour') === 'flat';
      const basis = selected.map(b => {
        const gross = Number(b.grossTotal ?? b.total ?? 0);
        const snapshotFee = Number(b.bookingFeeAmountSnapshot ?? b.booking_fee_amount_snapshot);
        const configuredFee = flatFee ? feeRate : feeRate * Number(b.duration || b.slots?.length || 0);
        const fee = Math.min(gross, Number.isFinite(snapshotFee) && snapshotFee >= 0 ? snapshotFee : configuredFee);
        return { booking: b, gross, eligible: Math.max(0, gross - fee) };
      });
      const grossAmount = basis.reduce((sum, row) => sum + row.gross, 0);
      const eligibleAmount = basis.reduce((sum, row) => sum + row.eligible, 0);
      if (eligibleAmount < Number(voucher.minimum_spend || 0)) throw new Error('This voucher requires a higher minimum court spend.');
      const used = db.voucherRedemptions.filter(r => r.voucher_id === voucher.id && ['reserved', 'redeemed'].includes(r.status)).length;
      if (voucher.usage_limit != null && used >= voucher.usage_limit) throw new Error('This voucher has reached its redemption limit.');
      let discount = voucher.discount_type === 'fixed' ? Number(voucher.discount_value) : eligibleAmount * Number(voucher.discount_value) / 100;
      if (voucher.max_discount != null) discount = Math.min(discount, Number(voucher.max_discount));
      discount = Math.round(Math.min(discount, eligibleAmount) * 100) / 100;
      let allocated = 0;
      const allocations = basis.map((row, index) => {
        const itemDiscount = index === basis.length - 1 ? discount - allocated : Math.round(discount * row.eligible / eligibleAmount * 100) / 100;
        allocated += itemDiscount;
        Object.assign(row.booking, { grossTotal: row.gross, voucherId: voucher.id, voucherCode: voucher.code, voucherDiscountAmount: itemDiscount, total: row.gross - itemDiscount });
        return { ref: row.booking.ref, grossTotal: row.gross, discountAmount: itemDiscount, total: row.booking.total };
      });
      db.voucherRedemptions.push({ id: localRef('redemption'), voucher_id: voucher.id, booking_group_key: bookingRefs.slice().sort().join('|'), booking_refs: bookingRefs, customer_email: null, gross_amount: grossAmount, discount_amount: discount, status: 'reserved', created_at: nowIso(), reserved_until: new Date(now + 15 * 60000).toISOString() });
      writeDb(db);
      return {
        id: voucher.id, code: voucher.code, name: voucher.name,
        discountAmount: discount, grossAmount, total: grossAmount - discount,
        allocations, replacedDemandCampaign,
      };
    },
    async removeBookingVoucher(bookingRefs) {
      const db = readDb();
      db.bookings.filter(b => bookingRefs.includes(b.ref)).forEach(b => { b.total = Number(b.grossTotal ?? b.total); b.grossTotal = null; b.voucherId = null; b.voucherCode = null; b.voucherDiscountAmount = 0; });
      const key = bookingRefs.slice().sort().join('|');
      db.voucherRedemptions.filter(r => r.booking_group_key === key && r.status === 'reserved').forEach(r => { r.status = 'released'; r.released_at = nowIso(); });
      writeDb(db); return { removed: true };
    },
    async finalizeBookingVoucher(bookingRefs, customerEmail) {
      const db = readDb();
      const key = bookingRefs.slice().sort().join('|');
      db.voucherRedemptions.filter(r => r.booking_group_key === key && r.status === 'reserved').forEach(r => { r.status = 'redeemed'; r.customer_email = String(customerEmail || '').trim().toLowerCase(); r.redeemed_at = nowIso(); });
      writeDb(db);
    },
    async updateBooking(ref, updates) {
      const db = readDb();
      let updated = false;
      let updatedBooking = null;
      db.bookings = db.bookings.map(b => {
        if (String(b.ref) !== String(ref)) return b;
        updated = true;
        const next = { ...b, ...updates };
        if (updates.receivedAccount === undefined && updates.paymentMethod !== undefined) {
          next.receivedAccount = receivedAccountForBooking(next);
        }
        if (!next.receivedAccount) next.receivedAccount = receivedAccountForBooking(next);
        updatedBooking = next;
        return next;
      });
      if (!updated) {
        const missing = new Error(`Booking ${ref} was not updated because it no longer exists.`);
        missing.code = 'BOOKING_UPDATE_NOT_ALLOWED';
        throw missing;
      }
      if (updatedBooking?.demandCampaignId) {
        const redemption = db.demandCampaignRedemptions.find(row =>
          row.campaign_id === updatedBooking.demandCampaignId
          && (row.booking_refs || []).map(String).includes(String(ref))
          && row.status === 'reserved');
        if (redemption) {
          if (['cancelled', 'forfeited'].includes(updatedBooking.status)
            && !db.bookings.some(booking => booking.ref !== ref
              && (redemption.booking_refs || []).includes(booking.ref)
              && !['cancelled', 'forfeited'].includes(booking.status))) {
            redemption.status = 'released';
            redemption.released_at = redemption.released_at || nowIso();
            redemption.updated_at = nowIso();
          } else if (String(updatedBooking.email || '').trim()
            && updatedBooking.email !== 'reserve@hold.internal'
            && (
              ['pending', 'confirmed', 'completed'].includes(updatedBooking.status)
              || !!updatedBooking.receiptImageUrl
            )) {
            redemption.status = 'redeemed';
            redemption.redeemed_at = redemption.redeemed_at || nowIso();
            redemption.updated_at = nowIso();
          }
        }
      }
      writeDb(db);
    },
    async rescheduleBookingGroup(refs, updates) {
      const bookingRefs = [...new Set((Array.isArray(refs) ? refs : []).map(String).filter(Boolean))];
      if (!bookingRefs.length) throw new Error('No booking references were supplied.');
      const db = readDb();
      const found = db.bookings.filter(booking => bookingRefs.includes(String(booking.ref)));
      if (found.length !== bookingRefs.length) {
        const missing = new Error('The complete reservation could not be rescheduled. No partial move was accepted.');
        missing.code = 'BOOKING_GROUP_UPDATE_NOT_ALLOWED';
        throw missing;
      }
      if (!found.every(booking => ['pending', 'confirmed'].includes(String(booking.status || '').toLowerCase()))) {
        throw new Error('Only pending or confirmed reservations can be rescheduled.');
      }
      const allowed = ['date', 'startTime', 'endTime', 'duration', 'slots'];
      const scheduleUpdates = Object.fromEntries(allowed
        .filter(key => updates[key] !== undefined)
        .map(key => [key, updates[key]]));
      const changingCourt = bookingRefs.length === 1 && updates.courtId;
      if (updates.courtId && bookingRefs.length !== 1) {
        throw new Error('Choose a different court only for a single-court booking.');
      }
      if (changingCourt) {
        const court = (db.courts || []).find(row => String(row.id) === String(updates.courtId) && !row.blocked);
        if (!court) throw new Error('The selected court is unavailable.');
        scheduleUpdates.courtId = String(court.id);
        scheduleUpdates.courtName = court.name;
      }
      for (const booking of found) {
        const candidate = { ...booking, ...scheduleUpdates };
        const conflicts = db.bookings.filter(other => !bookingRefs.includes(String(other.ref))
          && String(other.courtId) === String(candidate.courtId)
          && String(other.date) === String(scheduleUpdates.date));
        if (hasSlotConflict(conflicts, candidate)) {
          throw new Error('One or more time slots are already booked for this court and date.');
        }
      }
      db.bookings = db.bookings.map(booking => bookingRefs.includes(String(booking.ref))
        ? { ...booking, ...scheduleUpdates }
        : booking);
      writeDb(db);
      return bookingRefs.map(ref => ({ ref }));
    },
    async rescheduleBookingItems(moves) {
      const list = (Array.isArray(moves) ? moves : []).map(move => ({
        ref: String(move?.ref || ''), date: move?.date, startHour: Number(move?.startHour),
        courtId: move?.courtId ? String(move.courtId) : null,
      }));
      if (!list.length) throw new Error('Choose at least one court to reschedule.');
      const refs = list.map(move => move.ref);
      if (refs.some(ref => !ref) || new Set(refs).size !== refs.length) throw new Error('The reservation references are invalid.');
      const db = readDb();
      const found = refs.map(ref => db.bookings.find(booking => String(booking.ref) === ref));
      if (found.some(booking => !booking)) throw new Error('The complete reservation could not be found. Nothing was moved.');
      const groups = new Set(found.map(booking => String(booking.groupRef || '')));
      if (groups.size !== 1 || (!found[0].groupRef && refs.length > 1)) throw new Error('These bookings do not belong to one reservation.');
      if (!found.every(booking => ['pending', 'confirmed'].includes(String(booking.status || '').toLowerCase()))) {
        throw new Error('Only pending or confirmed reservations can be rescheduled.');
      }
      const hourLabel = hour => hour === 0 || hour === 24 ? '12:00 AM' : `${hour % 12 || 12}:00 ${hour < 12 ? 'AM' : 'PM'}`;
      const groupRef = found[0].groupRef || null;
      const groupRefs = new Set(groupRef
        ? db.bookings.filter(booking => String(booking.groupRef || '') === String(groupRef)).map(booking => String(booking.ref))
        : refs);
      const planned = new Map();
      list.forEach((move, index) => {
        const booking = found[index];
        const hours = (booking.slots || []).length || Math.round(Number(booking.duration) || 0);
        if (!move.date || !Number.isInteger(move.startHour) || hours < 1 || move.startHour < 6 || move.startHour + hours > 24) {
          throw new Error('Choose a valid date and time within venue hours.');
        }
        const courtId = move.courtId || String(booking.courtId);
        const court = (db.courts || []).find(row => String(row.id) === courtId);
        if (!court || (court.blocked && courtId !== String(booking.courtId))) throw new Error('The selected court is unavailable.');
        planned.set(move.ref, {
          date: move.date,
          slots: Array.from({ length: hours }, (_, i) => move.startHour + i),
          startTime: hourLabel(move.startHour),
          endTime: hourLabel(move.startHour + hours),
          duration: hours,
          courtId,
          courtName: courtId === String(booking.courtId) ? (booking.courtName || court.name) : court.name,
        });
      });
      const finalRows = db.bookings
        .filter(booking => groupRefs.has(String(booking.ref)) && !['cancelled', 'forfeited'].includes(booking.status))
        .map(booking => ({ ...booking, ...(planned.get(String(booking.ref)) || {}), moved: planned.has(String(booking.ref)), original: booking }));
      for (const row of finalRows.filter(item => item.moved)) {
        const outside = db.bookings.filter(other => !groupRefs.has(String(other.ref))
          && String(other.courtId) === String(row.courtId) && String(other.date) === String(row.date));
        if (hasSlotConflict(outside, row)) throw new Error('One or more time slots are already booked for the selected court and date.');
        const sameShape = (a, b) => String(a.courtId) === String(b.courtId) && String(a.date) === String(b.date)
          && (a.slots || []).map(Number).join(',') === (b.slots || []).map(Number).join(',');
        const clash = finalRows.some(other => other.ref !== row.ref
          && String(other.courtId) === String(row.courtId) && String(other.date) === String(row.date)
          && (other.slots || []).some(slot => (row.slots || []).map(Number).includes(Number(slot)))
          && !(sameShape(other.original, row.original) && sameShape(other, row)));
        if (clash) throw new Error('Two courts in this reservation would overlap on the same court and time. Choose different times or courts.');
      }
      const changes = list.map((move, index) => {
        const before = found[index];
        const after = planned.get(move.ref);
        return { ref: move.ref, oldCourtId: before.courtId, oldCourtName: before.courtName, oldDate: before.date,
          oldStartTime: before.startTime, oldEndTime: before.endTime, newCourtId: after.courtId, newCourtName: after.courtName,
          newDate: after.date, newStartTime: after.startTime, newEndTime: after.endTime, newDuration: after.duration };
      });
      db.bookings = db.bookings.map(booking => planned.has(String(booking.ref)) ? { ...booking, ...planned.get(String(booking.ref)) } : booking);
      writeDb(db);
      return { ok: true, bookingCount: changes.length, changes };
    },
    async markBookingsBilled(refs, weeklyFeeId) {
      if (!Array.isArray(refs) || refs.length === 0) return;
      const db = readDb();
      db.bookings = db.bookings.map(b => refs.includes(b.ref) ? { ...b, billedAt: nowIso(), weeklyFeeId } : b);
      writeDb(db);
    },
    async deleteBooking(ref) {
      const db = readDb();
      const existing = db.bookings.find(b => String(b.ref) === String(ref));
      if (existing) {
        db.deletedBookingArchive.unshift({
          id: localRef('del'),
          bookingRef: existing.ref,
          source: 'local_delete',
          originalBooking: { ...existing },
          originalBookingRow: { ...existing },
          recoveredBooking: null,
          recoveredBookingRow: null,
          recoveryStatus: 'deleted',
          recoveredFrom: null,
          notes: 'Automatically archived before local delete.',
          deletedAt: nowIso(),
          archivedAt: nowIso(),
          restoredAt: null,
          restoredBy: null,
          createdAt: nowIso(),
        });
      }
      db.bookings = db.bookings.filter(b => String(b.ref) !== String(ref));
      writeDb(db);
    },

    async voidDeleteBookingGroup(ref, reason) {
      if (Auth.getSession()?.role !== 'owner') throw new Error('Only the System Owner can void and delete a booking.');
      if (String(reason || '').trim().length < 3) throw new Error('A void reason of at least 3 characters is required.');
      const db = readDb();
      const target = db.bookings.find(b => String(b.ref) === String(ref));
      if (!target) throw new Error('Booking not found.');
      const groupKey = target.groupRef || target.bookingGroupRef || target.ref;
      const matches = db.bookings.filter(b => String(b.groupRef || b.bookingGroupRef || b.ref) === String(groupKey));
      const refs = new Set(matches.map(b => String(b.ref)));
      const now = nowIso();
      let voidedFee = 0;
      matches.forEach(b => {
        const fee = b.bookingFeeEarnedAt || b.booking_fee_earned_at
          ? Number(b.bookingFeeAmountSnapshot ?? b.booking_fee_amount_snapshot ?? 0) : 0;
        voidedFee += Math.max(fee, 0);
        db.deletedBookingArchive.unshift({
          id: localRef('del'), bookingRef: b.ref, source: 'owner_void',
          originalBooking: { ...b }, originalBookingRow: { ...b },
          recoveryStatus: 'voided',
          notes: `System Owner voided and deleted this booking. Fee excluded from future computation. Reason: ${String(reason).trim()}`,
          voidedFeeAmount: Math.max(fee, 0), voidReason: String(reason).trim(),
          voidedAt: now, voidedBy: Auth.getSession()?.id || null,
          deletedAt: now, archivedAt: now, createdAt: now,
        });
      });
      db.bookings = db.bookings.filter(b => !refs.has(String(b.ref)));
      writeDb(db);
      return { deleted_count: matches.length, voided_fee_amount: voidedFee };
    },

    async getDeletedBookingArchive(filters = {}) {
      const opts = filters || {};
      return readDb().deletedBookingArchive
        .filter(r => !opts.status || r.recoveryStatus === opts.status)
        .filter(r => !opts.bookingRef || String(r.bookingRef) === String(opts.bookingRef))
        .sort((a, b) => String(b.deletedAt || '').localeCompare(String(a.deletedAt || '')))
        .slice(0, Number(opts.limit || 250));
    },

    async restoreDeletedBookingArchive(id) {
      const db = readDb();
      const idx = db.deletedBookingArchive.findIndex(r => String(r.id) === String(id));
      if (idx < 0) throw new Error('Deleted booking archive row not found.');
      const entry = db.deletedBookingArchive[idx];
      if (entry.recoveryStatus === 'voided' || entry.source === 'owner_void') {
        throw new Error('A voided booking is final and cannot be restored.');
      }
      const booking = { ...(entry.originalBooking || entry.originalBookingRow || {}) };
      if (!booking.ref) throw new Error('Archive row has no booking reference.');
      if (db.bookings.some(b => String(b.ref) === String(booking.ref))) {
        throw new Error(`Booking ${booking.ref} already exists in active bookings.`);
      }
      const existing = db.bookings
        .filter(b => String(b.courtId) === String(booking.courtId) && b.date === booking.date && b.status !== 'cancelled' && b.status !== 'forfeited');
      if (hasSlotConflict(existing, booking)) {
        throw new Error('Cannot restore because one or more slots are already booked.');
      }
      db.bookings.push(booking);
      db.deletedBookingArchive[idx] = {
        ...entry,
        recoveryStatus: 'restored',
        recoveredBooking: { ...booking },
        recoveredBookingRow: { ...booking },
        recoveredFrom: entry.recoveredFrom || 'archive_restore',
        restoredAt: nowIso(),
        restoredBy: Auth.getSession()?.id || null,
        notes: [entry.notes, 'Restored from deleted booking archive.'].filter(Boolean).join('\n'),
      };
      writeDb(db);
      return booking;
    },

    async getOpenPlayRegistrations() {
      return readDb().openPlayRegistrations.sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
    },
    async addOpenPlayRegistration(reg) {
      const db = readDb();
      const method = normalizePaymentKey(reg.paymentMethod, 'cash');
      const digital = PB_DIGITAL_PAYMENT_METHODS.includes(method);
      const receiptVerificationId = Number(reg.receiptVerificationId);
      if (
        digital &&
        (
          !Number.isSafeInteger(receiptVerificationId) ||
          receiptVerificationId <= 0 ||
          !String(reg.receiptImageUrl || '').trim() ||
          !String(reg.receiptImageHash || '').trim()
        )
      ) {
        throw new Error('The receipt verification expired or is incomplete. Please upload the receipt again.');
      }
      if (digital) {
        const recovered = db.openPlayRegistrations.find(row =>
          Number(row.receipt_verification_id) === receiptVerificationId ||
          (
            String(row.receipt_image_hash || '').toLowerCase() ===
              String(reg.receiptImageHash || '').toLowerCase() &&
            String(row.receipt_image_url || '') === String(reg.receiptImageUrl || '')
          )
        );
        if (recovered) return recovered;
      }
      const row = {
        id: localRef('op'),
        full_name: reg.fullName,
        court_id: String(reg.courtId),
        court_name: reg.courtName,
        date: reg.date,
        hour: reg.hour,
        time_label: reg.timeLabel,
        payment_type: reg.paymentType,
        payment_method: method,
        gcash_ref: reg.gcashRef || null,
        payment_status: reg.paymentStatus || 'pending',
        amount: reg.amount,
        receipt_verification_id: digital ? receiptVerificationId : null,
        receipt_image_url: reg.receiptImageUrl || null,
        receipt_image_hash: reg.receiptImageHash || null,
        receipt_phash: reg.receiptPhash || null,
        receipt_status: reg.receiptStatus || 'none',
        receipt_flags: reg.receiptFlags || [],
        receipt_extracted: reg.receiptExtracted || null,
        receipt_confidence: reg.receiptConfidence ?? null,
        receipt_verified_at: reg.receiptVerifiedAt || null,
        created_at: nowIso(),
      };
      db.openPlayRegistrations.push(row);
      writeDb(db);
      return row;
    },
    async updateOpenPlayRegistration(id, updates) {
      const db = readDb();
      db.openPlayRegistrations = db.openPlayRegistrations.map(r => {
        if (String(r.id) !== String(id)) return r;
        return {
          ...r,
          payment_status: updates.paymentStatus !== undefined ? updates.paymentStatus : r.payment_status,
          gcash_ref: updates.gcashRef !== undefined ? updates.gcashRef : r.gcash_ref,
          receipt_image_url: updates.receiptImageUrl !== undefined ? updates.receiptImageUrl : r.receipt_image_url,
          receipt_image_hash: updates.receiptImageHash !== undefined ? updates.receiptImageHash : r.receipt_image_hash,
          receipt_phash: updates.receiptPhash !== undefined ? updates.receiptPhash : r.receipt_phash,
          receipt_status: updates.receiptStatus !== undefined ? updates.receiptStatus : r.receipt_status,
          receipt_flags: updates.receiptFlags !== undefined ? updates.receiptFlags : r.receipt_flags,
          receipt_extracted: updates.receiptExtracted !== undefined ? updates.receiptExtracted : r.receipt_extracted,
          receipt_confidence: updates.receiptConfidence !== undefined ? updates.receiptConfidence : r.receipt_confidence,
          receipt_verified_at: updates.receiptVerifiedAt !== undefined ? updates.receiptVerifiedAt : r.receipt_verified_at,
        };
      });
      writeDb(db);
    },
    async getOpenPlayCountForDate(date, courtId = null) {
      return readDb().openPlayRegistrations.filter(r =>
        r.date === date &&
        (!courtId || String(r.court_id) === String(courtId)) &&
        r.payment_status !== 'rejected'
      ).length;
    },
    async getOpenPlayCountsForDate(date) {
      return readDb().openPlayRegistrations
        .filter(r => r.date === date && r.payment_status !== 'rejected')
        .reduce((counts, row) => {
          const key = String(row.court_id || '');
          counts[key] = (counts[key] || 0) + 1;
          return counts;
        }, {});
    },
    async deleteOpenPlayRegistration(id) {
      const db = readDb();
      db.openPlayRegistrations = db.openPlayRegistrations.filter(r => String(r.id) !== String(id));
      writeDb(db);
    },

    async getOpenPlayHostApplications() {
      return readDb().openPlayHostApplications.sort((a, b) => String(b.createdAt || b.created_at || '').localeCompare(String(a.createdAt || a.created_at || '')));
    },
    async addOpenPlayHostApplication(app) {
      const db = readDb();
      db.openPlayHostApplications.unshift({
        id: localRef('hostapp'),
        fullName: app.fullName,
        contactNumber: app.contactNumber,
        email: app.email,
        gcashNumber: app.gcashNumber || '',
        validIdFileName: app.validIdFileName || '',
        validIdFileType: app.validIdFileType || '',
        validIdFileSize: app.validIdFileSize || null,
        validIdPath: app.validIdPath || '',
        preferredSchedule: app.preferredSchedule || '',
        notes: app.notes || '',
        status: 'pending',
        reviewNote: '',
        reviewedBy: null,
        reviewedAt: null,
        createdAt: nowIso(),
        updatedAt: nowIso(),
      });
      writeDb(db);
    },
    async updateOpenPlayHostApplication(id, updates) {
      const db = readDb();
      let saved = null;
      db.openPlayHostApplications = db.openPlayHostApplications.map(app => {
        if (String(app.id) !== String(id)) return app;
        saved = { ...app, ...updates, updatedAt: nowIso() };
        return saved;
      });
      writeDb(db);
      return saved;
    },
    async reviewOpenPlayHostApplication(id, status, reviewNote = '') {
      const db = readDb();
      const appIndex = db.openPlayHostApplications.findIndex(app => String(app.id) === String(id));
      if (appIndex < 0) throw new Error('Host application not found.');
      const existing = db.openPlayHostApplications[appIndex];
      const account = db.accounts.find(acc =>
        acc.role === 'host' && (
          (existing.hostUserId && String(acc.id) === String(existing.hostUserId)) ||
          String(acc.email || '').toLowerCase() === String(existing.email || '').toLowerCase()
        )
      );
      if (status === 'approved' && !account) {
        throw new Error('No matching host login exists for this application.');
      }
      if (account) account.status = status === 'approved' ? 'active' : 'suspended';
      const saved = {
        ...existing,
        hostUserId: account?.id || existing.hostUserId || null,
        status,
        reviewNote,
        reviewedBy: Auth.getSession()?.id || null,
        reviewedAt: nowIso(),
        updatedAt: nowIso(),
      };
      db.openPlayHostApplications[appIndex] = saved;
      writeDb(db);
      return {
        ok: true,
        status,
        hostUserId: saved?.hostUserId || null,
        loginLinked: !!account,
        accountStatus: account?.status || null,
      };
    },
    async repairOpenPlayHostActivation(id) {
      const db = readDb();
      const appIndex = db.openPlayHostApplications.findIndex(app => String(app.id) === String(id));
      if (appIndex < 0) throw new Error('Host application not found.');
      const app = db.openPlayHostApplications[appIndex];
      const account = db.accounts.find(acc =>
        acc.role === 'host' && (
          (app.hostUserId && String(acc.id) === String(app.hostUserId)) ||
          String(acc.email || '').toLowerCase() === String(app.email || '').toLowerCase()
        )
      );
      if (!account) throw new Error('No matching host login exists for this application.');
      account.status = 'active';
      app.hostUserId = account.id;
      app.status = 'approved';
      app.updatedAt = nowIso();
      writeDb(db);
      return {
        ok: true,
        status: app.status,
        hostUserId: account.id,
        loginLinked: true,
        accountStatus: 'active',
      };
    },
    async getOpenPlayHostSessions() {
      return readDb().openPlayHostSessions.sort((a, b) =>
        String(a.date || '').localeCompare(String(b.date || '')) ||
        Number(a.startHour || a.start_hour || 0) - Number(b.startHour || b.start_hour || 0)
      );
    },
    async createOpenPlayHostSession(session) {
      const db = readDb();
      const row = {
        id: localRef('hosts'),
        hostUserId: session.hostUserId || null,
        hostName: session.hostName,
        hostEmail: session.hostEmail || '',
        title: session.title,
        date: session.date,
        startHour: session.startHour,
        endHour: session.endHour,
        courtIds: session.courtIds || [],
        courtNames: session.courtNames || [],
        maxPlayers: session.maxPlayers || 16,
        feePerPlayer: session.feePerPlayer || 0,
        status: session.status || 'published',
        notes: session.notes || '',
        paymentInstructions: session.paymentInstructions || '',
        createdAt: nowIso(),
        updatedAt: nowIso(),
      };
      db.openPlayHostSessions.unshift(row);
      writeDb(db);
      return row;
    },
    async updateOpenPlayHostSession(id, updates) {
      const db = readDb();
      let saved = null;
      db.openPlayHostSessions = db.openPlayHostSessions.map(session => {
        if (String(session.id) !== String(id)) return session;
        saved = { ...session, ...updates, updatedAt: nowIso() };
        return saved;
      });
      writeDb(db);
      return saved;
    },

    async getOpenPlayHostSessionRegistrations(sessionId = null) {
      return (readDb().openPlayHostSessionRegistrations || [])
        .filter(r => !sessionId || String(r.sessionId || r.session_id) === String(sessionId))
        .sort((a, b) => String(b.createdAt || b.created_at || '').localeCompare(String(a.createdAt || a.created_at || '')));
    },
    async getOpenPlayHostSessionRegistrationCount(sessionId) {
      return (readDb().openPlayHostSessionRegistrations || [])
        .filter(r => String(r.sessionId || r.session_id) === String(sessionId) && r.paymentStatus !== 'rejected' && r.payment_status !== 'rejected')
        .length;
    },
    async addOpenPlayHostSessionRegistration(reg) {
      const db = readDb();
      if (!Array.isArray(db.openPlayHostSessionRegistrations)) db.openPlayHostSessionRegistrations = [];
      const digital = PB_DIGITAL_PAYMENT_METHODS.includes(
        normalizePaymentKey(reg.paymentMethod, 'gcash')
      ) && Number(reg.amount || 0) > 0;
      const receiptVerificationId = Number(reg.receiptVerificationId);
      if (
        digital &&
        (
          !Number.isSafeInteger(receiptVerificationId) ||
          receiptVerificationId <= 0 ||
          !String(reg.receiptImageUrl || '').trim() ||
          !String(reg.receiptImageHash || '').trim()
        )
      ) {
        throw new Error('The receipt verification expired or is incomplete. Please upload the receipt again.');
      }
      if (digital) {
        const recovered = db.openPlayHostSessionRegistrations.find(row =>
          Number(row.receiptVerificationId ?? row.receipt_verification_id) ===
            receiptVerificationId ||
          (
            String(row.receiptImageHash ?? row.receipt_image_hash ?? '').toLowerCase() ===
              String(reg.receiptImageHash || '').toLowerCase() &&
            String(row.receiptImageUrl ?? row.receipt_image_url ?? '') ===
              String(reg.receiptImageUrl || '')
          )
        );
        if (recovered) return recovered;
      }
      const row = {
        id: localRef('hostreg'),
        sessionId: reg.sessionId,
        fullName: reg.fullName,
        contactNumber: reg.contactNumber || '',
        paymentMethod: reg.paymentMethod || 'gcash',
        gcashRef: reg.gcashRef || null,
        paymentStatus: reg.paymentStatus || 'pending',
        amount: reg.amount || 0,
        receiptVerificationId: digital ? receiptVerificationId : null,
        receiptImageUrl: reg.receiptImageUrl || null,
        receiptImageHash: reg.receiptImageHash || null,
        receiptPhash: reg.receiptPhash || null,
        receiptStatus: reg.receiptStatus || 'none',
        receiptFlags: reg.receiptFlags || [],
        receiptExtracted: reg.receiptExtracted || null,
        receiptConfidence: reg.receiptConfidence ?? null,
        receiptVerifiedAt: reg.receiptVerifiedAt || null,
        createdAt: nowIso(),
        updatedAt: nowIso(),
      };
      db.openPlayHostSessionRegistrations.unshift(row);
      writeDb(db);
      return row;
    },

    async getOpenPlayGameSessions() {
      return readDb().openPlayGameSessions.sort((a, b) =>
        String(b.date || '').localeCompare(String(a.date || '')) ||
        String(b.created_at || '').localeCompare(String(a.created_at || ''))
      );
    },
    async createOpenPlayGameSession(session) {
      const db = readDb();
      const row = {
        id: localRef('gm'),
        date: session.date,
        time_label: session.timeLabel || null,
        court_ids: session.courtIds || [],
        court_names: session.courtNames || [],
        mode: session.mode || 'doubles:balanced',
        status: session.status || 'draft',
        current_round: session.currentRound || 0,
        location: session.location || null,
        settings: session.settings || {},
        share_enabled: session.shareEnabled !== false,
        created_at: nowIso(),
        updated_at: nowIso(),
      };
      db.openPlayGameSessions.unshift(row);
      writeDb(db);
      return row;
    },
    async createOrOpenPlayGameSession(session) {
      const db = readDb();
      const courtIds = (session.courtIds || []).map(String);
      const courtNames = session.courtNames || [];
      if (!session.date || !courtIds.length || courtIds.length !== courtNames.length) {
        throw new Error('Choose a date, valid courts, and a rotation mode before creating the session.');
      }
      const courtKey = [...courtIds].sort().join(',');
      const mode = session.mode || 'doubles:balanced';
      const existing = db.openPlayGameSessions.find(saved =>
        saved.date === session.date &&
        (saved.time_label || '') === (session.timeLabel || '') &&
        (saved.court_ids || []).map(String).sort().join(',') === courtKey &&
        saved.mode === mode &&
        !['completed', 'cancelled'].includes(saved.status)
      );
      if (existing) return existing;
      const row = {
        id: localRef('gms'),
        date: session.date,
        time_label: session.timeLabel || null,
        court_ids: courtIds,
        court_names: courtNames,
        mode,
        status: 'draft',
        current_round: 0,
        location: session.location || null,
        settings: session.settings || {},
        share_enabled: session.shareEnabled !== false,
        created_at: nowIso(),
        updated_at: nowIso(),
      };
      db.openPlayGameSessions.push(row);
      writeDb(db);
      return row;
    },
    async updateOpenPlayGameSession(id, updates) {
      const db = readDb();
      let saved = null;
      db.openPlayGameSessions = db.openPlayGameSessions.map(s => {
        if (String(s.id) !== String(id)) return s;
        saved = {
          ...s,
          date: updates.date !== undefined ? updates.date : s.date,
          time_label: updates.timeLabel !== undefined ? updates.timeLabel : s.time_label,
          court_ids: updates.courtIds !== undefined ? updates.courtIds : s.court_ids,
          court_names: updates.courtNames !== undefined ? updates.courtNames : s.court_names,
          mode: updates.mode !== undefined ? updates.mode : s.mode,
          status: updates.status !== undefined ? updates.status : s.status,
          current_round: updates.currentRound !== undefined ? updates.currentRound : s.current_round,
          location: updates.location !== undefined ? (updates.location || null) : s.location,
          settings: updates.settings !== undefined ? (updates.settings || {}) : (s.settings || {}),
          share_enabled: updates.shareEnabled !== undefined ? Boolean(updates.shareEnabled) : (s.share_enabled !== false),
          updated_at: nowIso(),
        };
        return saved;
      });
      writeDb(db);
      return saved;
    },
    async transitionOpenPlayGameSession(id, expectedStatus, nextStatus) {
      const db = readDb();
      const current = db.openPlayGameSessions.find(s => String(s.id) === String(id));
      if (!current) throw new Error('The Open Play Rotation session was not found.');
      if (['completed', 'cancelled'].includes(current.status)) {
        throw new Error('Completed and cancelled rotation sessions cannot be reopened.');
      }
      if (current.status !== expectedStatus) {
        throw new Error('The session status changed in another manager. Reload it and try again.');
      }
      const allowed = (
        (['draft', 'active'].includes(current.status) && ['paused', 'completed'].includes(nextStatus)) ||
        (current.status === 'paused' && ['active', 'completed'].includes(nextStatus))
      );
      if (!allowed) throw new Error('That rotation session status change is not allowed.');
      const saved = { ...current, status: nextStatus, updated_at: nowIso() };
      db.openPlayGameSessions = db.openPlayGameSessions.map(s =>
        String(s.id) === String(id) ? saved : s
      );
      writeDb(db);
      return saved;
    },
    async getOpenPlayGamePlayers(sessionId) {
      return readDb().openPlayGamePlayers
        .filter(p => String(p.session_id) === String(sessionId))
        .sort((a, b) => Number(a.seed_order || 0) - Number(b.seed_order || 0));
    },
    async replaceOpenPlayGamePlayers(sessionId, players) {
      const db = readDb();
      const session = db.openPlayGameSessions.find(s => String(s.id) === String(sessionId));
      if (!session) throw new Error('The Open Play Rotation session was not found.');
      if (['paused', 'completed', 'cancelled'].includes(session.status)) {
        throw new Error('Resume the session or create a new session before changing its roster.');
      }
      const normalized = _normalizeOpenPlayGamePlayerRows(players, { allowLocalSourceIds: true });
      const current = db.openPlayGamePlayers.filter(p => String(p.session_id) === String(sessionId));
      const currentById = new Map(current.map(player => [String(player.id), player]));
      const incomingIds = new Set(normalized.map(player => player.id).filter(Boolean).map(String));
      const hasRounds = db.openPlayGameRounds.some(round => String(round.session_id) === String(sessionId));
      if (hasRounds && current.some(player => !incomingIds.has(String(player.id)))) {
        throw new Error('Saved rounds lock existing player IDs. Use the roster reset action to erase history first.');
      }
      const rows = normalized.map(p => {
        const idMatch = p.id ? currentById.get(String(p.id)) : null;
        if (p.id && !idMatch) {
          throw new Error('A saved rotation player no longer belongs to this session. Refresh and try again.');
        }
        const existing = idMatch || null;
        return {
          ...(existing || {}),
          id: existing ? String(existing.id) : localRef('gmp'),
          session_id: sessionId,
          full_name: p.full_name,
          source_registration_id: p.source_registration_id,
          status: p.status,
          seed_order: p.seed_order,
          profile: p.profile || {},
          created_at: existing?.created_at || nowIso(),
        };
      });
      db.openPlayGamePlayers = db.openPlayGamePlayers.filter(p => String(p.session_id) !== String(sessionId));
      db.openPlayGamePlayers.push(...rows);
      writeDb(db);
      return rows;
    },
    async resetOpenPlayGameRoster(sessionId, players) {
      const db = readDb();
      const session = db.openPlayGameSessions.find(s => String(s.id) === String(sessionId));
      if (!session) throw new Error('The Open Play Rotation session was not found.');
      if (['paused', 'completed', 'cancelled'].includes(session.status)) {
        throw new Error('Resume the session or create a new session before resetting its roster.');
      }
      const normalized = _normalizeOpenPlayGamePlayerRows(players, { allowLocalSourceIds: true });
      const current = db.openPlayGamePlayers.filter(p => String(p.session_id) === String(sessionId));
      const currentById = new Map(current.map(player => [String(player.id), player]));
      const rows = normalized.map(p => {
        const idMatch = p.id ? currentById.get(String(p.id)) : null;
        if (p.id && !idMatch) {
          throw new Error('A saved rotation player no longer belongs to this session. Refresh and try again.');
        }
        const existing = idMatch || null;
        return {
          ...(existing || {}),
          id: existing ? String(existing.id) : localRef('gmp'),
          session_id: sessionId,
          full_name: p.full_name,
          source_registration_id: p.source_registration_id,
          status: p.status,
          seed_order: p.seed_order,
          profile: p.profile || {},
          created_at: existing?.created_at || nowIso(),
        };
      });
      db.openPlayGamePlayers = db.openPlayGamePlayers.filter(p => String(p.session_id) !== String(sessionId));
      db.openPlayGamePlayers.push(...rows);
      db.openPlayGameRounds = db.openPlayGameRounds.filter(r => String(r.session_id) !== String(sessionId));
      db.openPlayGameSessions = db.openPlayGameSessions.map(s => String(s.id) === String(sessionId)
        ? { ...s, current_round: 0, status: 'draft', updated_at: nowIso() }
        : s);
      writeDb(db);
      return rows;
    },
    async getOpenPlayGameRounds(sessionId) {
      return readDb().openPlayGameRounds
        .filter(r => String(r.session_id) === String(sessionId))
        .sort((a, b) => Number(a.round_no || 0) - Number(b.round_no || 0));
    },
    async getPublicOpenPlayGameSession(sessionId) {
      const db = readDb();
      const session = db.openPlayGameSessions.find(item => String(item.id) === String(sessionId));
      if (!session || session.share_enabled === false) return null;
      const rounds = db.openPlayGameRounds
        .filter(round => String(round.session_id) === String(sessionId))
        .sort((a, b) => Number(a.round_no || 0) - Number(b.round_no || 0));
      const latestRound = rounds[rounds.length - 1];
      const firstAssignment = Array.isArray(latestRound?.assignments) ? latestRound.assignments[0] : null;
      return {
        session,
        players: db.openPlayGamePlayers
          .filter(player => String(player.session_id) === String(sessionId))
          .sort((a, b) => Number(a.seed_order || 0) - Number(b.seed_order || 0)),
        rounds,
        up_next: Array.isArray(firstAssignment?.stagedMatches) ? firstAssignment.stagedMatches : [],
      };
    },
    async publicCheckInOpenPlayPlayer(sessionId, playerId) {
      const db = readDb();
      const session = db.openPlayGameSessions.find(item => String(item.id) === String(sessionId));
      if (!session || session.share_enabled === false || !session.settings?.publicCheckIn ||
          ['completed', 'cancelled'].includes(session.status)) {
        throw new Error('Player self check-in is not enabled for this session.');
      }
      let saved = null;
      db.openPlayGamePlayers = db.openPlayGamePlayers.map(player => {
        if (String(player.id) !== String(playerId) || String(player.session_id) !== String(sessionId)) return player;
        saved = {
          ...player,
          status: 'active',
          profile: { ...(player.profile || {}), checkedInAt: nowIso() },
        };
        return saved;
      });
      if (!saved) throw new Error('That player was not found in this session.');
      writeDb(db);
      return saved;
    },
    async getOpenPlayGameAllPlayers() {
      return [...readDb().openPlayGamePlayers];
    },
    async getOpenPlayGameAllRounds() {
      return [...readDb().openPlayGameRounds];
    },
    async addOpenPlayGameRound(round) {
      const db = readDb();
      const session = db.openPlayGameSessions.find(s => String(s.id) === String(round.sessionId));
      if (!session) throw new Error('The Open Play Rotation session was not found.');
      if (['paused', 'completed', 'cancelled'].includes(session.status)) {
        throw new Error('Resume the session or create a new session before adding a round.');
      }
      if (Number(round.roundNo) !== Number(session.current_round || 0) + 1) {
        throw new Error('The rotation changed in another manager. Reload it before adding the next round.');
      }
      const assignments = Array.isArray(round.assignments) ? round.assignments : [];
      const queueSnapshot = Array.isArray(round.queueSnapshot) ? round.queueSnapshot : [];
      const teamSize = String(session.mode || '').split(':')[0] === 'singles' ? 1 : 2;
      if (!assignments.length || assignments.some(game =>
        !Array.isArray(game.teamA) ||
        !Array.isArray(game.teamB) ||
        game.teamA.length !== teamSize ||
        game.teamB.length !== teamSize
      )) {
        throw new Error('The new rotation round has invalid assignment data.');
      }
      const queueIds = queueSnapshot.map(String);
      const assignmentIds = assignments.flatMap(game => [...game.teamA, ...game.teamB]).map(String);
      if (new Set(assignmentIds).size !== assignmentIds.length) {
        throw new Error('A player cannot be assigned to two court positions in the same rotation round.');
      }
      if (new Set(queueIds).size !== queueIds.length) {
        throw new Error('A player cannot appear twice in the saved rotation order.');
      }
      const referencedIds = [...queueIds, ...assignmentIds];
      const activeIds = new Set(db.openPlayGamePlayers
        .filter(player => String(player.session_id) === String(round.sessionId) && player.status === 'active')
        .map(player => String(player.id)));
      if (referencedIds.some(id => !activeIds.has(id))) {
        throw new Error('The roster changed in another manager. Reload it before adding the next round.');
      }
      const row = {
        id: localRef('gmr'),
        session_id: round.sessionId,
        round_no: round.roundNo,
        assignments,
        queue_snapshot: queueSnapshot,
        partner_history: round.partnerHistory || {},
        opponent_history: round.opponentHistory || {},
        created_at: nowIso(),
        completed_at: round.completedAt || null,
      };
      db.openPlayGameRounds.push(row);
      db.openPlayGameSessions = db.openPlayGameSessions.map(s =>
        String(s.id) === String(round.sessionId)
          ? { ...s, current_round: round.roundNo, status: 'active', updated_at: nowIso() }
          : s
      );
      writeDb(db);
      return row;
    },
    async updateOpenPlayGameRound(id, updates, expected) {
      const db = readDb();
      const current = db.openPlayGameRounds.find(round => String(round.id) === String(id));
      if (!current) throw new Error('This rotation round no longer exists. Reload the session.');
      const session = db.openPlayGameSessions.find(s => String(s.id) === String(current.session_id));
      if (!session || session.status !== 'active') {
        throw new Error('This rotation session is no longer active. Reload it before recording changes.');
      }
      if (Number(current.round_no) !== Number(session.current_round)) {
        throw new Error('The live rotation changed in another manager. Reload it and try again.');
      }
      const sameJson = (left, right) => JSON.stringify(left || []) === JSON.stringify(right || []);
      if (!expected ||
          !sameJson(current.assignments, expected.assignments) ||
          !sameJson(current.queue_snapshot, expected.queueSnapshot)) {
        throw new Error('The live rotation changed in another manager. Reload it and try again.');
      }
      const saved = {
        ...current,
        assignments: updates.assignments !== undefined ? updates.assignments : current.assignments,
        queue_snapshot: updates.queueSnapshot !== undefined ? updates.queueSnapshot : current.queue_snapshot,
      };
      const teamSize = String(session.mode || '').split(':')[0] === 'singles' ? 1 : 2;
      if (!Array.isArray(saved.assignments) || !saved.assignments.length ||
          saved.assignments.some(game =>
            !Array.isArray(game.teamA) ||
            !Array.isArray(game.teamB) ||
            game.teamA.length !== teamSize ||
            game.teamB.length !== teamSize
          ) ||
          !Array.isArray(saved.queue_snapshot)) {
        throw new Error('The live rotation update has invalid teams or queue data.');
      }
      const assignedIds = saved.assignments
        .flatMap(game => [...game.teamA, ...game.teamB])
        .filter(Boolean)
        .map(String);
      const queueIds = saved.queue_snapshot.map(String);
      if (new Set(assignedIds).size !== assignedIds.length) {
        throw new Error('A player cannot be assigned to two court positions in the same rotation round.');
      }
      if (new Set(queueIds).size !== queueIds.length) {
        throw new Error('A player cannot appear twice in the live rotation queue.');
      }
      const sessionPlayers = db.openPlayGamePlayers
        .filter(player => String(player.session_id) === String(current.session_id));
      const playerIds = new Set(sessionPlayers.map(player => String(player.id)));
      const activeIds = new Set(sessionPlayers
        .filter(player => player.status === 'active')
        .map(player => String(player.id)));
      if (assignedIds.some(playerId => !playerIds.has(playerId)) ||
          queueIds.some(playerId => !activeIds.has(playerId))) {
        throw new Error('The checked-in roster changed in another manager. Reload it and try again.');
      }
      db.openPlayGameRounds = db.openPlayGameRounds.map(round =>
        String(round.id) === String(id) ? saved : round
      );
      writeDb(db);
      return saved;
    },
    async correctOpenPlayGameResult(roundId, gameId) {
      const db = readDb();
      const round = db.openPlayGameRounds.find(item => String(item.id) === String(roundId));
      if (!round) throw new Error('That saved rotation round was not found.');
      let corrected = false;
      const assignments = (round.assignments || []).map(court => {
        const next = { ...court };
        if (String(next.gameId || '') === String(gameId) && ['A', 'B'].includes(next.winner)) {
          next.winner = next.winner === 'A' ? 'B' : 'A';
          next.correctedAt = nowIso();
          corrected = true;
        }
        next.completedGames = (next.completedGames || []).map(game => {
          if (String(game.gameId || '') !== String(gameId) || !['A', 'B'].includes(game.winner)) return game;
          corrected = true;
          return { ...game, winner: game.winner === 'A' ? 'B' : 'A', correctedAt: nowIso() };
        });
        return next;
      });
      if (!corrected) throw new Error('That saved match result was not found.');
      const saved = { ...round, assignments };
      db.openPlayGameRounds = db.openPlayGameRounds.map(item => String(item.id) === String(roundId) ? saved : item);
      writeDb(db);
      return saved;
    },
    async deleteLatestOpenPlayGameRound(sessionId) {
      const db = readDb();
      const session = db.openPlayGameSessions.find(s => String(s.id) === String(sessionId));
      if (!session) throw new Error('The Open Play Rotation session was not found.');
      if (['paused', 'completed', 'cancelled'].includes(session.status)) {
        throw new Error('Resume the session before undoing a round.');
      }
      const rounds = db.openPlayGameRounds
        .filter(r => String(r.session_id) === String(sessionId))
        .sort((a, b) => Number(a.round_no || 0) - Number(b.round_no || 0));
      const last = rounds[rounds.length - 1];
      if (!last) return null;
      db.openPlayGameRounds = db.openPlayGameRounds.filter(r => String(r.id) !== String(last.id));
      db.openPlayGameSessions = db.openPlayGameSessions.map(s =>
        String(s.id) === String(sessionId)
          ? {
              ...s,
              current_round: Math.max(0, ...rounds.filter(round => String(round.id) !== String(last.id)).map(round => Number(round.round_no) || 0)),
              status: rounds.length === 1 ? 'draft' : 'active',
              updated_at: nowIso(),
            }
          : s
      );
      writeDb(db);
      return last;
    },
    async clearOpenPlayGameRounds(sessionId) {
      const db = readDb();
      db.openPlayGameRounds = db.openPlayGameRounds.filter(r => String(r.session_id) !== String(sessionId));
      db.openPlayGameSessions = db.openPlayGameSessions.map(s =>
        String(s.id) === String(sessionId)
          ? { ...s, current_round: 0, status: 'draft', updated_at: nowIso() }
          : s
      );
      writeDb(db);
    },

    async getBlockedDates() { return readDb().blockedDates; },
    async addBlockedDate(date) {
      const db = readDb();
      if (!db.blockedDates.includes(date)) db.blockedDates.push(date);
      db.blockedDates.sort();
      writeDb(db);
    },
    async removeBlockedDate(date) {
      const db = readDb();
      db.blockedDates = db.blockedDates.filter(d => d !== date);
      writeDb(db);
    },

    async getAccounts() { return readDb().accounts; },
    async getHostFinanceAccounts() {
      const role = window.Auth?.getSession?.()?.role || '';
      if (!['owner', 'court_owner'].includes(role)) {
        const error = new Error('Only system owners and court owners can view host finance accounts.');
        error.code = 'HOST_ACCOUNTS_VIEW_NOT_ALLOWED';
        throw error;
      }
      return readDb().accounts
        .filter(account => account.role === 'host')
        .map(rowToHostFinanceAccount)
        .filter(account => account.id)
        .sort((a, b) =>
          String(a.fullName || '').localeCompare(String(b.fullName || '')) ||
          String(a.createdAt || '').localeCompare(String(b.createdAt || ''))
        );
    },
    async getHostFinanceBookings(hostUserId) {
      const role = window.Auth?.getSession?.()?.role || '';
      if (!['owner', 'court_owner'].includes(role)) {
        const error = new Error('Only system owners and court owners can view host finance bookings.');
        error.code = 'HOST_FINANCE_VIEW_NOT_ALLOWED';
        throw error;
      }
      const id = String(hostUserId || '').trim();
      if (!id || !readDb().accounts.some(account => account.role === 'host' && String(account.id) === id)) {
        throw new Error('Host account not found.');
      }
      return readDb().bookings
        .filter(booking => booking.hostBooking && booking.email !== 'reserve@hold.internal')
        .filter(booking => String(booking.hostUserId || booking.createdByUserId || '') === id)
        .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
    },
    async getHostBookingBalancePaymentHistory(bookingKey) {
      const key = hostBookingBalanceIdentifier(bookingKey, 'Booking reference', 160);
      return (readDb().hostBookingBalancePayments || [])
        .filter(row => {
          const refs = Array.isArray(row.bookingRefs ?? row.booking_refs)
            ? row.bookingRefs ?? row.booking_refs
            : [];
          return [
            row.bookingKey ?? row.booking_key,
            row.bookingGroupRef ?? row.booking_group_ref,
            row.bookingRef ?? row.booking_ref,
            ...refs,
          ].some(value => String(value || '') === key);
        })
        .map(rowToHostBookingBalancePayment)
        .sort((a, b) =>
          String(a.createdAt || '').localeCompare(String(b.createdAt || '')) ||
          String(a.id || '').localeCompare(String(b.id || ''))
        );
    },
    async getHostBookingBalanceReceiptSignedUrl(paymentId) {
      const id = hostBookingBalanceIdentifier(paymentId, 'Balance payment id', 80);
      const payment = (readDb().hostBookingBalancePayments || []).find(row =>
        String(row.id ?? row.paymentId ?? '') === id
      );
      const url = String(
        payment?.receiptImageUrl ?? payment?.receipt_image_url ??
        payment?.receiptUrl ?? payment?.receipt_url ?? '',
      ).trim();
      if (!url) throw new Error('No balance payment receipt is stored in local data mode.');
      return url;
    },
    async saveAccount(account) {
      const db = readDb();
      const idx = db.accounts.findIndex(a => String(a.id) === String(account.id));
      if (idx >= 0) db.accounts[idx] = { ...db.accounts[idx], ...account };
      else db.accounts.push({ ...account, id: account.id || localRef('acc'), createdAt: account.createdAt || nowIso() });
      writeDb(db);
    },
    async deleteAccount(id) {
      const db = readDb();
      db.accounts = db.accounts.filter(a => String(a.id) !== String(id));
      writeDb(db);
    },

    async getSettings() { return readDb().settings; },
    async saveSetting(key, value) {
      const db = readDb();
      db.settings[key] = value;
      writeDb(db);
    },
    async manageDeviceNotifications() {
      return { ok: false, error: 'Device notifications require the live system.' };
    },
    async getPaymentReviewNotificationSettings() {
      const email = String(readDb().settings.payment_review_notification_email || '').trim().toLowerCase();
      return { ok: true, email, configured: Boolean(email) };
    },
    async savePaymentReviewNotificationEmail(email) {
      const normalized = String(email || '').trim().toLowerCase();
      const db = readDb();
      db.settings.payment_review_notification_email = normalized;
      writeDb(db);
      return { ok: true, email: normalized, configured: Boolean(normalized) };
    },
    async sendPaymentReviewNotificationTest() {
      const email = String(readDb().settings.payment_review_notification_email || '').trim().toLowerCase();
      if (!email) return { ok: false, sent: false, error: 'Save a notification email before sending a test.' };
      return { ok: true, sent: true, skipped: true };
    },
    clearCache() {},
    async expireStaleVerifyingBookings() {
      const db = readDb();
      const cutoff = Date.now() - PB_RESERVATION_HOLD_MINUTES * 60 * 1000;
      db.bookings = db.bookings.map(b =>
        b.status === 'verifying' && b.createdAt && new Date(b.createdAt).getTime() < cutoff
          ? { ...b, status: 'cancelled', paymentStatus: 'rejected' }
          : b
      );
      writeDb(db);
    },

    async createPaymentSession() { throw new Error('Online checkout is disabled in local data mode.'); },
    async sendConfirmationEmail() { return { ok: true, skipped: true, reason: 'Local data mode' }; },
    async sendHostBalanceNotice() { return { ok: true, skipped: true, reason: 'Local data mode' }; },
    async processHostBalanceDeadlines() { return { ok: true, skipped: true, reason: 'Local data mode' }; },
    async getBookingBalanceNotifications() { return []; },
    async sendRescheduleEmail() { return { ok: true, skipped: true, reason: 'Local data mode' }; },
    async sendTelegramNotification() { return { ok: true, skipped: true, reason: 'Local data mode' }; },
    async notifyBookingSubmitted() { return { ok: true, skipped: true, reason: 'Local data mode' }; },
    async notifyBookingUpdate() { return { ok: true, skipped: true, reason: 'Local data mode' }; },
    async markHostBookingGroupFullyPaid(bookingRef) {
      const db = readDb();
      const primary = db.bookings.find(b => String(b.ref) === String(bookingRef) || String(b.groupRef || '') === String(bookingRef));
      if (!primary) throw new Error('Booking not found.');
      const rows = primary.groupRef ? db.bookings.filter(b => String(b.groupRef || '') === String(primary.groupRef)) : [primary];
      if (rows.some(b => !b.hostBooking || b.status !== 'confirmed' || !['downpayment_paid', 'paid'].includes(b.paymentStatus))) {
        throw new Error('Every row must be an active confirmed host booking.');
      }
      const refs = new Set(rows.map(b => String(b.ref)));
      const paidAt = new Date().toISOString();
      db.bookings = db.bookings.map(b => refs.has(String(b.ref)) ? { ...b, paymentStatus: 'paid', downpayment: b.total, paidAt: b.paidAt || paidAt } : b);
      writeDb(db);
      return { status: 'confirmed', paymentStatus: 'paid', paidAt, refs: [...refs] };
    },
    async restoreForfeitedHostBookingAsFullyPaid(bookingRef, reason) {
      if (String(reason || '').trim().length < 10) throw new Error('Enter a correction reason of at least 10 characters.');
      const db = readDb();
      const primary = db.bookings.find(b => String(b.ref) === String(bookingRef) || String(b.groupRef || '') === String(bookingRef));
      if (!primary) throw new Error('Booking not found.');
      const rows = primary.groupRef ? db.bookings.filter(b => String(b.groupRef || '') === String(primary.groupRef)) : [primary];
      if (rows.some(b => !b.hostBooking || b.status !== 'forfeited' || b.paymentStatus !== 'deposit_retained')) {
        throw new Error('Every row must still be forfeited with its deposit retained.');
      }
      const refs = new Set(rows.map(b => String(b.ref)));
      const paidAt = new Date().toISOString();
      db.bookings = db.bookings.map(b => refs.has(String(b.ref)) ? {
        ...b, status: 'confirmed', paymentStatus: 'paid', downpayment: b.total,
        paidAt: b.paidAt || paidAt, forfeitedAt: null, forfeitureReason: null,
      } : b);
      writeDb(db);
      return { status: 'confirmed', paymentStatus: 'paid', paidAt, refs: [...refs] };
    },
    async reviewPaymentReceipt(bookingRef, decision, reason = '', options = {}) {
      const normalizedDecision = String(decision || '').trim().toLowerCase();
      const normalizedReason = String(reason || '').trim();
      const manualProviderConfirmation = options?.manualProviderConfirmation === true;
      if (!['approve', 'reject'].includes(normalizedDecision)) throw new Error('Choose a valid payment-review decision.');
      if (normalizedDecision === 'reject' && normalizedReason.length < 3) {
        throw new Error('Enter a rejection reason of at least 3 characters.');
      }

      const db = readDb();
      const primary = db.bookings.find(b =>
        String(b.ref) === String(bookingRef) || String(b.groupRef || '') === String(bookingRef)
      );
      if (!primary) throw new Error('Booking not found.');
      const rows = primary.groupRef
        ? db.bookings.filter(b => String(b.groupRef || '') === String(primary.groupRef))
        : [primary];
      if (manualProviderConfirmation) {
        if (normalizedDecision !== 'approve' || normalizedReason.length < 10) {
          throw new Error('Describe how the payment was matched in the provider history.');
        }
        if (rows.some(b => b.status !== 'cancelled' || b.paymentStatus !== 'rejected')) {
          throw new Error('This booking is no longer cancelled with payment rejected.');
        }
        const total = rows.reduce((sum, b) => sum + Number(b.total || 0), 0);
        const collected = rows.reduce((sum, b) => sum + Number(b.downpayment || 0), 0);
        const paymentStatus = collected >= total - 0.01 ? 'paid' : 'downpayment_paid';
        const refs = new Set(rows.map(b => String(b.ref)));
        db.bookings = db.bookings.map(b => refs.has(String(b.ref)) ? {
          ...b,
          status: 'confirmed',
          paymentStatus,
          receiptStatus: 'manual_review',
          receiptFlags: [...new Set([
            ...(b.receiptFlags || []),
            'MANUAL_PROVIDER_VERIFICATION',
            'NO_RECEIPT_IMAGE',
          ])],
        } : b);
        writeDb(db);
        return {
          ok: true,
          local: true,
          manualProviderConfirmation: true,
          bookingRef: primary.groupRef || primary.ref,
          refs: [...refs],
          status: 'confirmed',
          paymentStatus,
        };
      }
      if (rows.some(b => b.status !== 'pending' || b.paymentStatus !== 'for_verification')) {
        throw new Error('This payment is no longer awaiting review. Refresh the dashboard to see its latest status.');
      }
      if (rows.some(b => !String(b.receiptImageUrl || '').trim())) {
        throw new Error('Cannot review this digital payment because no receipt image is stored.');
      }

      const total = rows.reduce((sum, b) => sum + Number(b.total || 0), 0);
      const collected = rows.reduce((sum, b) => sum + Number(b.downpayment || 0), 0);
      const status = normalizedDecision === 'approve' ? 'confirmed' : 'cancelled';
      const paymentStatus = normalizedDecision === 'approve'
        ? (collected >= total - 0.01 ? 'paid' : 'downpayment_paid')
        : 'rejected';
      const refs = new Set(rows.map(b => String(b.ref)));
      db.bookings = db.bookings.map(b => refs.has(String(b.ref)) ? { ...b, status, paymentStatus } : b);
      writeDb(db);
      return {
        ok: true,
        local: true,
        decision: normalizedDecision,
        bookingRef: primary.groupRef || primary.ref,
        refs: [...refs],
        status,
        paymentStatus,
      };
    },
    async reviewOpenPlayPaymentReceipt(registrationId, decision, reason = '') {
      const id = String(registrationId || '');
      const normalizedDecision = String(decision || '').trim().toLowerCase();
      const normalizedReason = String(reason || '').trim();
      if (!['approve', 'reject'].includes(normalizedDecision)) {
        throw new Error('Choose a valid payment-review decision.');
      }
      if (normalizedDecision === 'reject' && normalizedReason.length < 3) {
        throw new Error('Enter a rejection reason of at least 3 characters.');
      }
      const db = readDb();
      const index = db.openPlayRegistrations.findIndex(row =>
        String(row.id) === id
      );
      if (index < 0) throw new Error('Open Play registration not found.');
      const row = db.openPlayRegistrations[index];
      if (
        row.payment_status !== 'pending' ||
        !PB_DIGITAL_PAYMENT_METHODS.includes(
          normalizePaymentKey(row.payment_method)
        )
      ) {
        throw new Error('This Open Play payment is no longer awaiting review.');
      }
      if (
        !String(row.receipt_image_url || '').trim() ||
        !String(row.receipt_image_hash || '').trim() ||
        !row.receipt_verification_id
      ) {
        throw new Error('Cannot review this payment because no verified receipt image is stored.');
      }
      const paymentStatus = normalizedDecision === 'approve'
        ? 'paid'
        : 'rejected';
      db.openPlayRegistrations[index] = {
        ...row,
        payment_status: paymentStatus,
      };
      writeDb(db);
      return {
        ok: true,
        local: true,
        contextType: 'open_play',
        registrationId: row.id,
        decision: normalizedDecision,
        paymentStatus,
      };
    },
    async reviewHostSessionPaymentReceipt(registrationId, decision, reason = '') {
      const id = String(registrationId || '').trim().toLowerCase();
      const normalizedDecision = String(decision || '').trim().toLowerCase();
      const normalizedReason = String(reason || '').trim();
      if (!['approve', 'reject'].includes(normalizedDecision)) {
        throw new Error('Choose a valid payment-review decision.');
      }
      if (normalizedDecision === 'reject' && normalizedReason.length < 3) {
        throw new Error('Enter a rejection reason of at least 3 characters.');
      }
      const db = readDb();
      const rows = db.openPlayHostSessionRegistrations || [];
      const index = rows.findIndex(row => String(row.id).toLowerCase() === id);
      if (index < 0) throw new Error('Host-session registration not found.');
      const row = rows[index];
      const paymentStatus = String(row.paymentStatus || row.payment_status || '');
      const paymentMethod = normalizePaymentKey(row.paymentMethod || row.payment_method);
      if (
        paymentStatus !== 'pending' ||
        !PB_DIGITAL_PAYMENT_METHODS.includes(paymentMethod)
      ) {
        throw new Error('This host-session payment is no longer awaiting review.');
      }
      const receiptUrl = row.receiptImageUrl || row.receipt_image_url;
      const receiptHash = row.receiptImageHash || row.receipt_image_hash;
      const verificationId = row.receiptVerificationId || row.receipt_verification_id;
      if (!String(receiptUrl || '').trim() || !String(receiptHash || '').trim() || !verificationId) {
        throw new Error('Cannot review this payment because no verified receipt image is stored.');
      }
      const nextPaymentStatus = normalizedDecision === 'approve' ? 'paid' : 'rejected';
      rows[index] = {
        ...row,
        paymentStatus: nextPaymentStatus,
        payment_status: nextPaymentStatus,
      };
      db.openPlayHostSessionRegistrations = rows;
      writeDb(db);
      return {
        ok: true,
        local: true,
        contextType: 'host_session',
        registrationId: row.id,
        decision: normalizedDecision,
        paymentStatus: nextPaymentStatus,
      };
    },
    async getIntegrationStatus() {
      return {
        ok: true,
        local: true,
        services: [
          { id: 'email', label: 'Email confirmations', configured: false, required: ['RESEND_API_KEY'], missing: ['RESEND_API_KEY'], note: 'Local data mode' },
          { id: 'telegram', label: 'Telegram admin alerts', configured: false, required: ['TELEGRAM_BOT_TOKEN', 'TELEGRAM_CHAT_ID'], missing: ['TELEGRAM_BOT_TOKEN', 'TELEGRAM_CHAT_ID'], note: 'Local data mode' },
          { id: 'payments', label: 'PayMongo checkout', configured: false, required: ['PAYMONGO_SECRET_KEY', 'PAYMENT_SUCCESS_URL', 'PAYMENT_CANCEL_URL'], missing: ['PAYMONGO_SECRET_KEY', 'PAYMENT_SUCCESS_URL', 'PAYMENT_CANCEL_URL'], note: 'Local data mode' },
          { id: 'ocr', label: 'Receipt OCR', configured: false, required: ['GOOGLE_VISION_API_KEY'], missing: ['GOOGLE_VISION_API_KEY'], note: 'Local data mode' },
          { id: 'service_role', label: 'Server database access', configured: false, required: ['SERVICE_ROLE_KEY or SUPABASE_SERVICE_ROLE_KEY'], missing: ['SERVICE_ROLE_KEY or SUPABASE_SERVICE_ROLE_KEY'], note: 'Local data mode' },
        ],
      };
    },
    async stageBookingReceipt(payload = {}) {
      const bookingRef = String(payload.bookingRef || '').trim();
      if (!bookingRef) throw new Error('A booking reference is required.');
      const receiptFile = await _pbPrepareReceiptImage(payload.imageFile);
      const stagedReceiptPath = `local:${bookingRef}:${Date.now()}`;
      _pbLocalStagedReceipts.set(stagedReceiptPath, receiptFile);
      return {
        ok: true,
        stagedReceiptPath,
        contentType: receiptFile.type || 'image/jpeg',
        size: receiptFile.size,
      };
    },
    async recoverBookingReceipt(payload = {}) {
      const bookingRef = String(payload.bookingRef || '').trim();
      const stagedReceiptPath = String(payload.stagedReceiptPath || '').trim();
      if (!bookingRef) throw new Error('A booking reference is required for receipt recovery.');
      if (!stagedReceiptPath) {
        throw new Error('No local stored receipt checkpoint was found.');
      }
      return this.verifyGcashReceipt({
        bookingRef,
        provider: String(payload.provider || 'gcash'),
        stagedReceiptPath,
      });
    },
    async verifyGcashReceipt(payload = {}) {
      const bookingRef = String(payload.bookingRef || '').trim();
      if (!bookingRef) throw new Error('A booking reference is required.');
      const stagedFile = _pbLocalStagedReceipts.get(String(payload.stagedReceiptPath || '')) || null;
      const receiptFile = stagedFile || await _pbPrepareReceiptImage(payload.imageFile);
      if (stagedFile) _pbLocalStagedReceipts.delete(String(payload.stagedReceiptPath || ''));
      const receiptImageUrl = await _pbFileToDataUrl(receiptFile);
      const receiptVerifiedAt = nowIso();
      const receiptVerificationId =
        Date.now() * 1000 + Math.floor(Math.random() * 1000);
      let localHashBytes;
      if (globalThis.crypto?.subtle?.digest && typeof receiptFile.arrayBuffer === 'function') {
        localHashBytes = new Uint8Array(
          await globalThis.crypto.subtle.digest('SHA-256', await receiptFile.arrayBuffer())
        );
      } else {
        localHashBytes = new Uint8Array(32);
        if (globalThis.crypto?.getRandomValues) {
          globalThis.crypto.getRandomValues(localHashBytes);
        }
        for (let i = 0; i < localHashBytes.length; i += 1) {
          if (!localHashBytes[i]) localHashBytes[i] = Math.floor(Math.random() * 256);
        }
      }
      const receiptImageHash = Array.from(
        localHashBytes,
        byte => byte.toString(16).padStart(2, '0')
      ).join('');
      const flags = ['local_data_mode'];
      const extracted = {
        provider: String(payload.provider || 'gcash').toLowerCase(),
        localDataMode: true,
      };
      const db = readDb();
      const primary = db.bookings.find(b =>
        String(b.ref) === bookingRef || String(b.groupRef || '') === bookingRef
      );
      if (primary) {
        const refs = new Set((primary.groupRef
          ? db.bookings.filter(b => String(b.groupRef || '') === String(primary.groupRef))
          : [primary]).map(b => String(b.ref)));
        db.bookings = db.bookings.map(b => refs.has(String(b.ref)) ? {
          ...b,
          status: 'pending',
          paymentStatus: 'for_verification',
          receiptImageUrl,
          receiptImageHash,
          receiptVerificationId,
          receiptStatus: 'manual_review',
          receiptFlags: flags,
          receiptExtracted: extracted,
          receiptConfidence: 0,
          receiptVerifiedAt,
        } : b);
        writeDb(db);
      }
      return {
        ok: true,
        status: 'manual_review',
        flags,
        extracted,
        confidence: 0,
        receiptImageUrl,
        receiptImageHash,
        receiptVerificationId,
        receiptVerifiedAt,
        message: 'Local data mode: receipt stored for manual review; OCR was not sent to Supabase.',
      };
    },
    async getReceiptSignedUrl(bookingRef) {
      const ref = String(bookingRef || '').trim();
      const booking = readDb().bookings.find(b =>
        String(b.ref) === ref || String(b.groupRef || '') === ref
      );
      if (!String(booking?.receiptImageUrl || '').trim()) throw new Error('No stored receipt in local data mode.');
      return booking.receiptImageUrl;
    },
    async getOpenPlayReceiptSignedUrl(registrationId) {
      const row = readDb().openPlayRegistrations.find(item =>
        String(item.id) === String(registrationId)
      );
      if (!String(row?.receipt_image_url || '').trim()) {
        throw new Error('No stored receipt in local data mode.');
      }
      return row.receipt_image_url;
    },
    async getHostSessionReceiptSignedUrl(registrationId) {
      const row = (readDb().openPlayHostSessionRegistrations || []).find(item =>
        String(item.id) === String(registrationId)
      );
      const receiptUrl = row?.receiptImageUrl || row?.receipt_image_url || '';
      if (!String(receiptUrl).trim()) {
        throw new Error('No stored receipt in local data mode.');
      }
      return receiptUrl;
    },

    async seedDefaultData() { readDb(); },
    async getAgreement(userId, version = 1) {
      return readDb().agreements.find(a => String(a.userId) === String(userId) && Number(a.version) === Number(version)) || null;
    },
    async saveAgreement(data) {
      const db = readDb();
      const version = data.version || 1;
      const idx = db.agreements.findIndex(a => String(a.userId) === String(data.userId) && Number(a.version || 1) === Number(version));
      const row = { ...data, version, agreedAt: nowIso() };
      if (idx >= 0) db.agreements[idx] = row;
      else db.agreements.push(row);
      writeDb(db);
    },
    async getBookingFeeRemittanceDashboard() {
      const now = new Date();
      const monthEnd = new Date(now.getFullYear(), now.getMonth() + 1, 0);
      return {
        server_now: now.toISOString(),
        role: Auth.getSession()?.role || 'court_owner',
        next_due_on: `${monthEnd.getFullYear()}-${String(monthEnd.getMonth() + 1).padStart(2, '0')}-${String(monthEnd.getDate()).padStart(2, '0')}`,
        can_prepare: false,
        live: { booking_groups_count: 0, booking_rows_count: 0, total_billable_hours: 0, amount: 0 },
        active: null,
        history: [],
      };
    },
    async getBookingFeeRemittanceHistory() { return []; },
    async getBookingFeeRemittanceDetail() { return null; },
    async prepareBookingFeeRemittance() { throw new Error('Remittance preparation requires Supabase.'); },
    async submitBookingFeeRemittance() { throw new Error('Remittance submission requires Supabase.'); },
    async recordBookingFeeRemittanceDirectPayment() { throw new Error('Recording a direct payment requires Supabase.'); },
    async getBookingFeeRemittanceProofUrl() { throw new Error('No remittance receipt is stored in local data mode.'); },
    async getBookingFeeRemittanceProofSignedUrl() { throw new Error('No remittance receipt is stored in local data mode.'); },
    async reviewBookingFeeRemittancePayment() { throw new Error('Remittance review requires Supabase.'); },
    async cancelBookingFeeRemittance() { throw new Error('Remittance cancellation requires Supabase.'); },
    async getWeeklyFees() { return readDb().weeklyFees; },
    async saveWeeklyFee(statement) {
      const db = readDb();
      const row = { ...statement, id: statement.id || localRef('fee'), generatedAt: statement.generatedAt || nowIso() };
      db.weeklyFees.unshift(row);
      writeDb(db);
      return row;
    },
    async updateWeeklyFee(id, updates) {
      const db = readDb();
      db.weeklyFees = db.weeklyFees.map(f => String(f.id) === String(id) ? { ...f, ...updates } : f);
      writeDb(db);
    },
    async submitWeeklyFeePayment(id, data) {
      await this.updateWeeklyFee(id, { ...data, status: 'submitted', submittedAt: nowIso() });
    },
  };

  window.PB_RESET_LOCAL_DATA = function resetLocalData() {
    localStorage.removeItem(STORE_KEY);
    return readDb();
  };

  console.info('[Korte DOS] Local data mode enabled. Supabase writes are bypassed in this browser.');
})();

window.Auth = {

  // ── Role model ──────────────────────────────────────────
  // owner       → System Owner   (full access: everything + accounts)
  // court_owner → Court Owner    (operations + payment settings, no account mgmt)
  // staff       → Court Staff    (front-desk: bookings, payment review, open play)
  ROLES: ['owner', 'court_owner', 'staff', 'host'],
  ROLE_LABELS: { owner: 'System Owner', court_owner: 'Court Owner', staff: 'Court Staff', host: 'Open Play Host' },
  ROLE_PERMISSIONS: {
    owner:       ['dashboard', 'bookings', 'payment_review', 'reports', 'courts', 'open_play', 'host_open_play', 'host_accounts_view', 'remittances', 'maintenance', 'payments', 'vouchers', 'accounts', 'booking_delete', 'export', 'settings', 'owner_only'],
    court_owner: ['dashboard', 'bookings', 'payment_review', 'reports', 'courts', 'open_play', 'host_open_play', 'host_accounts_view', 'remittances', 'maintenance', 'payments', 'vouchers', 'export', 'settings', 'court_owner_only'],
    staff:       ['bookings', 'open_play', 'payment_review'],
    host:        ['host_open_play'],
  },

  permissionsFor(role) {
    return this.ROLE_PERMISSIONS[role] || [];
  },

  can(action, role) {
    const r = role || (this.getSession() && this.getSession().role);
    return this.permissionsFor(r).includes(action);
  },

  hasRole(role) {
    const sess = this.getSession();
    if (!sess) return false;
    if (sess.role === 'owner') return true; // system owner has all access
    return sess.role === role;
  },

  async refreshSessionFromAuth({ remember = null } = {}) {
    const { data: authData, error } = await _sb.auth.getUser();
    if (error || !authData?.user) {
      this._lastLoginMessage = error
        ? 'Could not verify your sign-in right now. Please check your connection and try again.'
        : 'Your sign-in session is no longer available. Please log in again.';
      return null;
    }

    const { data: acc, error: accountErr } = await _sb
      .from('accounts')
      .select('*')
      .eq('id', authData.user.id)
      .maybeSingle();

    if (accountErr) {
      console.error('refreshSessionFromAuth account lookup:', accountErr);
      this._lastLoginMessage = 'Could not verify your account status right now. Please try again in a moment.';
      sessionStorage.removeItem('pb_session');
      localStorage.removeItem('pb_session');
      return null;
    }

    if (!acc) {
      const meta = authData.user.user_metadata || {};
      if (meta.role === 'host' && meta.account_status === 'pending') {
        this._lastLoginMessage = 'Your host application is pending review.';
      } else if (meta.role === 'host' && meta.account_status === 'suspended') {
        this._lastLoginMessage = 'Your host application was not approved. Please contact the court owner.';
      } else {
        this._lastLoginMessage = 'This login is not linked to a dashboard account.';
      }
      await _sb.auth.signOut();
      sessionStorage.removeItem('pb_session');
      localStorage.removeItem('pb_session');
      return null;
    }

    const session = { ...rowToAccount(acc), loginAt: new Date().toISOString() };

    if (session.status && session.status !== 'active') {
      this._lastLoginMessage = session.status === 'pending'
        ? 'Your host application is pending review.'
        : 'This account is not active. Please contact the court owner.';
      await _sb.auth.signOut();
      sessionStorage.removeItem('pb_session');
      localStorage.removeItem('pb_session');
      return null;
    }

    const shouldRemember = remember === null ? localStorage.getItem('pb_remember') === '1' : !!remember;
    sessionStorage.removeItem('pb_session');
    localStorage.removeItem('pb_session');
    const store = shouldRemember ? localStorage : sessionStorage;
    store.setItem('pb_session', JSON.stringify(session));
    if (shouldRemember) localStorage.setItem('pb_remember', '1');
    else localStorage.removeItem('pb_remember');
    return session;
  },

  async login(email, password, remember = false) {
    // Sign in via Supabase Auth — establishes a verified JWT session.
    const { data, error } = await _sb.auth.signInWithPassword({ email, password });
    if (error || !data.user) return { ok: false, msg: error?.message || 'Invalid email or password.' };
    this._lastLoginMessage = '';
    const session = await this.refreshSessionFromAuth({ remember });
    return session ? { ok: true } : { ok: false, msg: this._lastLoginMessage || 'Account is not active.' };
  },

  getSession() {
    // Check localStorage first (remembered), then sessionStorage (tab-only).
    const s = localStorage.getItem('pb_session') || sessionStorage.getItem('pb_session');
    if (!s) return null;
    try { return JSON.parse(s); }
    catch (_) {
      localStorage.removeItem('pb_session');
      sessionStorage.removeItem('pb_session');
      return null;
    }
  },

  requireAuth() {
    const sess = this.getSession();
    if (!sess) { window.location.href = 'login.html'; return null; }
    return sess;
  },

  async logout() {
    await _sb.auth.signOut();
    sessionStorage.removeItem('pb_session');
    localStorage.removeItem('pb_session');
    localStorage.removeItem('pb_remember');
    window.location.href = 'login.html';
  },

  // Used by admin.html account management
  async getAll() {
    return DB.getAccounts();
  },

  async add(d) {
    try {
      await _invokeEdgeFunction('manage-account', {
        action: 'create',
        fullName: d.fullName,
        username: d.username,
        email: d.email,
        password: d.password,
        role: this.ROLES.includes(d.role) ? d.role : 'staff',
        status: d.status || 'active',
      });
      return { ok: true };
    } catch (e) {
      return { ok: false, msg: _extractFnError(e, 'Account create failed.') };
    }
  },

  async update(id, d) {
    try {
      await _invokeEdgeFunction('manage-account', {
        action: 'update',
        id,
        fullName: d.fullName,
        username: d.username,
        email: d.email,
        password: d.password || '',
        role: this.ROLES.includes(d.role) ? d.role : 'staff',
        status: d.status || 'active',
      });
      return { ok: true };
    } catch (e) {
      return { ok: false, msg: _extractFnError(e, 'Account update failed.') };
    }
  },

  // Self-service password change for the currently signed-in user.
  // Verifies the current password first, then updates Supabase Auth (the source
  // of truth for login). Any signed-in role (owner / court_owner / staff) can use it.
  async changePassword(currentPassword, newPassword) {
    const sess = this.getSession();
    if (!sess || !sess.email) return { ok: false, msg: 'No active session. Please sign in again.' };
    if (!newPassword || newPassword.length < 6) return { ok: false, msg: 'New password must be at least 6 characters.' };

    // Re-authenticate to confirm the current password is correct.
    const { error: authErr } = await _sb.auth.signInWithPassword({ email: sess.email, password: currentPassword });
    if (authErr) return { ok: false, msg: 'Current password is incorrect.' };

    // Update the password in Supabase Auth.
    const { error: updErr } = await _sb.auth.updateUser({ password: newPassword });
    if (updErr) return { ok: false, msg: updErr.message || 'Could not update password.' };

    return { ok: true };
  },

  async del(id) {
    try {
      await _invokeEdgeFunction('manage-account', { action: 'delete', id });
      return { ok: true };
    } catch (e) {
      return { ok: false, msg: _extractFnError(e, 'Account delete failed.') };
    }
  },
};

if (window.PB_USE_LOCAL_DATA) {
  Object.assign(window.Auth, {
    async login(usernameOrEmail, password, remember = false) {
      const accounts = await DB.getAccounts();
      const user = accounts.find(a =>
        (a.username === usernameOrEmail || a.email === usernameOrEmail) &&
        (!a.password || a.password === password)
      );
      if (!user) return { ok: false, msg: 'Invalid email or password.' };
      if (user.status && user.status !== 'active') {
        return {
          ok: false,
          msg: user.status === 'pending'
            ? 'Your host application is pending review.'
            : 'This account is not active. Please contact the court owner.',
        };
      }
      const session = { ...user, loginAt: new Date().toISOString(), isLocalData: true };
      const store = remember ? localStorage : sessionStorage;
      store.setItem('pb_session', JSON.stringify(session));
      if (remember) localStorage.setItem('pb_remember', '1');
      return { ok: true };
    },

    async logout() {
      sessionStorage.removeItem('pb_session');
      localStorage.removeItem('pb_session');
      localStorage.removeItem('pb_remember');
      window.location.href = 'login.html';
    },

    async add(d) {
      const all = await DB.getAccounts();
      if (all.find(x => x.username === d.username || x.email === d.email)) return { ok: false, msg: 'Username or email already exists.' };
      const acc = {
        id: `local_${Date.now().toString(36)}`,
        fullName: d.fullName,
        username: d.username,
        password: d.password,
        email: d.email,
        role: this.ROLES.includes(d.role) ? d.role : 'staff',
        status: d.status || 'active',
        createdAt: new Date().toISOString(),
      };
      await DB.saveAccount(acc);
      return { ok: true };
    },

    async changePassword(currentPassword, newPassword) {
      const sess = this.getSession();
      if (!sess) return { ok: false, msg: 'No active session. Please sign in again.' };
      const accounts = await DB.getAccounts();
      const user = accounts.find(a => String(a.id) === String(sess.id));
      if (user?.password && user.password !== currentPassword) return { ok: false, msg: 'Current password is incorrect.' };
      if (!newPassword || newPassword.length < 6) return { ok: false, msg: 'New password must be at least 6 characters.' };
      await DB.saveAccount({ ...user, password: newPassword });
      return { ok: true };
    },
  });
}
