const SUPABASE_ORIGIN = 'https://zcuufcpkgidmaanxjufo.supabase.co';
const RELAY_PREFIX = '/supabase';
const RELAY_SERVICES = ['/rest/v1/', '/auth/v1/', '/storage/v1/', '/functions/v1/'];

// Forwards /supabase/<service>/... to this project's Supabase API. It adds no
// credentials: Supabase still checks every request's own key and session.
async function relayToSupabase(request, url) {
  const path = url.pathname.slice(RELAY_PREFIX.length);
  if (!RELAY_SERVICES.some(service => path.startsWith(service))) {
    return new Response('Not found', { status: 404 });
  }

  const headers = new Headers(request.headers);
  headers.delete('Cookie');
  headers.delete('Host');
  const hasBody = !['GET', 'HEAD'].includes(request.method);
  let upstream;
  try {
    upstream = await fetch(SUPABASE_ORIGIN + path + url.search, {
      method: request.method,
      headers,
      body: hasBody ? request.body : undefined,
      redirect: 'manual',
      ...(hasBody && request.body ? { duplex: 'half' } : {}),
    });
  } catch (_) {
    return Response.json({ message: 'The booking service could not be reached. Please try again.' }, { status: 502 });
  }

  const relayed = new Response(upstream.body, upstream);
  relayed.headers.delete('Set-Cookie');
  relayed.headers.set('X-Content-Type-Options', 'nosniff');
  // Uploaded files must never run as a page on this domain.
  const type = relayed.headers.get('Content-Type') || '';
  if (!/^(image\/(?!svg)|application\/pdf)/i.test(type)) {
    relayed.headers.set('Content-Security-Policy', "sandbox; default-src 'none'");
  }
  return relayed;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.hostname === 'www.kortedoscdo.club') {
      url.hostname = 'kortedoscdo.club';
      return Response.redirect(url.toString(), 301);
    }

    if (url.pathname.startsWith(`${RELAY_PREFIX}/`)) return relayToSupabase(request, url);

    // Cloudflare Pages resolves extensionless HTML routes through the asset
    // binding. Redirecting /host to /host.html here conflicts with Pages'
    // canonical /host.html -> /host redirect and creates a redirect loop.
    const response = await env.ASSETS.fetch(request);
    if ([
      "/play-manager.js",
      "/play-manager.css",
      "/open-play-rotation.js",
    ].includes(url.pathname)) {
      const headers = new Headers(response.headers);
      headers.set("Cache-Control", "no-store, max-age=0");
      return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers,
      });
    }
    if ([
      "/host-balance-payment.js",
      "/host-balance-admin.js",
    ].includes(url.pathname)) {
      const headers = new Headers(response.headers);
      headers.set("Cache-Control", "no-cache, max-age=0, must-revalidate");
      return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers,
      });
    }
    return response;
  },
};
