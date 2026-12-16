const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8').replace(/\r\n/g, '\n');
const SUPABASE = 'https://zcuufcpkgidmaanxjufo.supabase.co';
const SITE = 'https://kortedoscdo.club';

async function worker(request, upstream) {
  const calls = [];
  const { default: handler } = await import(`data:text/javascript,${encodeURIComponent(read('_worker.js'))}`);
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), ...init, body: init.body ? await new Response(init.body).text() : null });
    return upstream();
  };
  try {
    const response = await handler.fetch(request, { ASSETS: { fetch: async () => new Response('asset') } });
    return { response, calls };
  } finally {
    globalThis.fetch = original;
  }
}

const json = () => new Response('[{"id":"c1"}]', { headers: { 'Content-Type': 'application/json', 'Content-Range': '0-0/1', 'Set-Cookie': '__cf_bm=x' } });

test('relay forwards the request, its own credentials and the reply, but no cookies', async () => {
  const { response, calls } = await worker(new Request(`${SITE}/supabase/rest/v1/courts?select=*&order=id.asc`, {
    headers: { apikey: 'anon', Authorization: 'Bearer user', Cookie: 'a=b', Prefer: 'count=exact' },
  }), json);
  assert.equal(calls[0].url, `${SUPABASE}/rest/v1/courts?select=*&order=id.asc`);
  assert.equal(calls[0].headers.get('authorization'), 'Bearer user');
  assert.equal(calls[0].headers.get('prefer'), 'count=exact');
  assert.equal(calls[0].headers.get('cookie'), null);
  assert.equal(await response.text(), '[{"id":"c1"}]');
  assert.equal(response.headers.get('content-range'), '0-0/1');
  assert.equal(response.headers.get('set-cookie'), null);
});

test('relay forwards writes once and keeps the error status', async () => {
  const { response, calls } = await worker(new Request(`${SITE}/supabase/rest/v1/bookings`, { method: 'POST', body: '{"ref":"PB-1"}' }),
    () => new Response('{"message":"taken"}', { status: 409 }));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, 'POST');
  assert.equal(calls[0].body, '{"ref":"PB-1"}');
  assert.equal(response.status, 409);
});

test('relay only reaches the four public services of this project', async () => {
  for (const bad of ['/supabase/', '/supabase/pg/query', '/supabase/https://evil.test/', '/supabase/rest/v1/../../admin/x', '/supabase//evil.test/rest/v1/']) {
    const { response, calls } = await worker(new Request(SITE + bad), json);
    assert.equal(response.status, 404, bad);
    assert.equal(calls.length, 0, bad);
  }
  const { response } = await worker(new Request(`${SITE}/index.html`), json);
  assert.equal(await response.text(), 'asset');
});

test('uploaded files cannot run as a page on this domain', async () => {
  const policy = async type => (await worker(new Request(`${SITE}/supabase/storage/v1/object/sign/x?token=t`),
    () => new Response('x', { headers: { 'Content-Type': type } }))).response.headers.get('content-security-policy');
  for (const type of ['text/html', 'image/svg+xml', 'application/xhtml+xml']) assert.match(await policy(type), /sandbox/, type);
  for (const type of ['image/jpeg', 'application/pdf']) assert.equal(await policy(type), null, type);
});

test('an unreachable Supabase gives a clear 502', async () => {
  const { response } = await worker(new Request(`${SITE}/supabase/rest/v1/courts`), () => { throw new Error('down'); });
  assert.equal(response.status, 502);
});

function client(hostname, fetcher) {
  const source = read('supabase-config.js');
  const start = source.indexOf('const PB_SUPABASE_RELAY');
  const end = source.indexOf('async function _pbFetchWithTimeout');
  const context = { location: { hostname, origin: `https://${hostname}` }, SUPABASE_URL: SUPABASE, fetch: fetcher };
  vm.runInNewContext(`${source.slice(start, end)}; this.run = _pbFetch; this.url = _pbRelayUrl;`, context);
  return context;
}

test('the live site uses the relay; other hosts go direct', async () => {
  const seen = [];
  const fetcher = async url => { seen.push(url); return 'ok'; };
  await client('kortedoscdo.club', fetcher).run(`${SUPABASE}/rest/v1/courts`);
  await client('localhost', fetcher).run(`${SUPABASE}/rest/v1/courts`);
  assert.deepEqual(seen, [`${SITE}/supabase/rest/v1/courts`, `${SUPABASE}/rest/v1/courts`]);
  assert.equal(client('kortedoscdo.club').url('https://other.test/a'), 'https://other.test/a');
});

test('a failed read retries directly, but a failed write is never repeated', async () => {
  const seen = [];
  const site = client('kortedoscdo.club', async url => {
    seen.push(url);
    if (url.startsWith(SITE)) throw new TypeError('Failed to fetch');
    return 'direct';
  });
  assert.equal(await site.run(`${SUPABASE}/rest/v1/courts`), 'direct');
  seen.length = 0;
  await assert.rejects(site.run(`${SUPABASE}/rest/v1/bookings`, { method: 'POST' }), /Failed to fetch/);
  assert.equal(seen.length, 1);
});
