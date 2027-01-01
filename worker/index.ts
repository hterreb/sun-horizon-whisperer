// Cloudflare Worker for sun.chaser.page (ROADMAP item 16). `wrangler.jsonc` serves `dist` as
// static assets and runs this Worker first only for /api/*. /api/planes is the live radar's
// proxy (item 96) and /api/satellites the night catalogue (item 160): the logic is in
// src/utils/planeFeed.ts and src/utils/satelliteFeed.ts, the same as the Vercel Edge functions
// in api/. Relative imports only: the Worker bundle has no `@/`.
import { handlePlanesRequest, UPSTREAM_TIMEOUT_MS } from '../src/utils/planeFeed';
import { CELESTRAK_STATUS_HEADER } from '../src/utils/satelliteData';
import { handleSatellitesRequest, SATELLITES_ERROR_CACHE_CONTROL } from '../src/utils/satelliteFeed';

// ponytail: inline types, add @cloudflare/workers-types when the Worker needs more bindings.
interface Env {
  ASSETS: { fetch: (request: Request) => Promise<Response> };
  // The adsb.lol API key, a Worker secret (dashboard: Settings → Variables and Secrets).
  ADSB_LOL_KEY?: string;
}
interface Context {
  waitUntil: (promise: Promise<unknown>) => void;
}

// adsb.lol allows each IP address 500 requests a day. A Worker's requests leave from IP addresses
// that Cloudflare shares with other customers, so most of them fail (8 of 10 on 2026-12-29).
// The API key (2026-12-29) counts them against the key. When adsb.lol still refuses (the key's
// quota is used up), the old host's Vercel function asks adsb.lol from its own IP address.
// ponytail: planes need Vercel until the key's quota is known to be enough; satellites (below) need it too.
const PLANES_FALLBACK = 'https://sun-chaser.vercel.app/api/planes';
const planes = async (request: Request, env: Env): Promise<Response> => {
  const answer = await handlePlanesRequest(request, fetch, UPSTREAM_TIMEOUT_MS, env.ADSB_LOL_KEY);
  if (answer.status !== 502) return answer;
  // One line in Workers Logs (wrangler.jsonc) each time adsb.lol refuses the key: how often it
  // runs out decides when planes can do without Vercel (item 96). Only adsb.lol's status, not the place.
  console.warn('planes fallback', answer.headers.get('X-Upstream-Status'));
  try {
    const fallback = await fetch(PLANES_FALLBACK + new URL(request.url).search, { signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS) });
    if (!fallback.ok) return answer;
    return new Response(fallback.body, {
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': fallback.headers.get('Cache-Control') ?? 'no-store',
        'X-Upstream-Status': `${answer.headers.get('X-Upstream-Status')}; vercel ${fallback.status}`,
      },
    });
  } catch {
    return answer;
  }
};

// SUN-CHASER-2J: at times the Worker gets no connection to CelesTrak (HTTP 522, 2027-01-01) while
// the old host has the list. Only no answer at all goes to the old host: after a real answer (403,
// 404, 500, no list) CelesTrak asks clients to stop and to report it (item 183).
const SATELLITES_FALLBACK = 'https://sun-chaser.vercel.app/api/satellites?all=1';
const NO_ANSWER = /^(HTTP 52[1-4]|TimeoutError|TypeError|Error) for /;
// The app gives up after 30 s (SERVER_TIMEOUT_MS). The first list that fails stops the run, so
// with CelesTrak down both waits fit: 10 s here, then 15 s for the old host.
const CELESTRAK_TIMEOUT_MS = 10_000;
const SATELLITES_FALLBACK_TIMEOUT_MS = 15_000;
const satellites = async (request: Request): Promise<Response> => {
  const answer = await handleSatellitesRequest(request, fetch, CELESTRAK_TIMEOUT_MS);
  const status = answer.headers.get(CELESTRAK_STATUS_HEADER);
  if (!status || !NO_ANSWER.test(status)) return answer;
  console.warn('satellites fallback', status);
  try {
    const fallback = await fetch(SATELLITES_FALLBACK, { signal: AbortSignal.timeout(SATELLITES_FALLBACK_TIMEOUT_MS) });
    // The old host's own CelesTrak failure is a 200 with an incomplete list and the header.
    if (!fallback.ok || fallback.headers.has(CELESTRAK_STATUS_HEADER)) return answer;
    return new Response(fallback.body, {
      headers: {
        'Content-Type': 'application/json',
        // Not the fallback's header: Vercel strips s-maxage. 2 h and not a day: Vercel's copy can
        // be two days old, and the app refuses data older than three days.
        'Cache-Control': SATELLITES_ERROR_CACHE_CONTROL,
      },
    });
  } catch {
    return answer;
  }
};

const handlers: Record<string, (request: Request, env: Env) => Promise<Response>> = {
  '/api/planes': planes,
  '/api/satellites': satellites,
};

const inflight = new Map<string, Promise<Response>>();

// A cache hit comes back with the zone's Browser Cache TTL (4 h) in place of max-age=0, which
// would freeze the radar's 15 s poll in the browser. The copy in the cache keeps the handler's
// Cache-Control in this header, and a hit gets it back.
const ORIGIN_CACHE_CONTROL = 'X-Origin-Cache-Control';

// Vercel's edge cache kept each answer for its s-maxage (planes 15 s, satellites one day,
// CelesTrak errors 2 h: item 183). A Worker answer is not cached by itself, so the Cache API
// keeps it, and one request per URL goes upstream while others wait for it.
// ponytail: the cache is per data centre and the single flight per isolate; a Durable Object
// if CelesTrak ever sees parallel downloads from one data centre.
const cached = async (request: Request, ctx: Context, handler: (request: Request) => Promise<Response>): Promise<Response> => {
  if (request.method !== 'GET') return handler(request);
  const cache = (caches as unknown as { default: Cache }).default;
  const hit = await cache.match(request);
  if (hit) {
    const answer = new Response(hit.body, hit);
    answer.headers.set('Cache-Control', answer.headers.get(ORIGIN_CACHE_CONTROL) ?? 'no-cache');
    answer.headers.delete(ORIGIN_CACHE_CONTROL);
    return answer;
  }
  let pending = inflight.get(request.url);
  if (!pending) {
    pending = handler(request)
      .then((response) => {
        const copy = new Response(response.clone().body, response);
        copy.headers.set(ORIGIN_CACHE_CONTROL, response.headers.get('Cache-Control') ?? 'no-cache');
        ctx.waitUntil(cache.put(request, copy).catch(() => undefined));
        return response;
      })
      .finally(() => inflight.delete(request.url));
    inflight.set(request.url, pending);
  }
  return (await pending).clone();
};

export default {
  fetch(request: Request, env: Env, ctx: Context): Promise<Response> {
    const handler = handlers[new URL(request.url).pathname];
    return handler ? cached(request, ctx, (r) => handler(r, env)) : env.ASSETS.fetch(request);
  },
};
