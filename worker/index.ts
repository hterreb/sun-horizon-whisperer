// Cloudflare Worker for sun.chaser.page (ROADMAP item 16). `wrangler.jsonc` serves `dist` as
// static assets and runs this Worker first only for /api/*. /api/planes is the live radar's
// proxy (item 96) and /api/satellites the night catalogue (item 160): the logic is in
// src/utils/planeFeed.ts and src/utils/satelliteFeed.ts, the same as the Vercel Edge functions
// in api/. Relative imports only: the Worker bundle has no `@/`.
import { handlePlanesRequest } from '../src/utils/planeFeed';
import { handleSatellitesRequest } from '../src/utils/satelliteFeed';

// ponytail: inline types, add @cloudflare/workers-types when the Worker needs more bindings.
interface Env {
  ASSETS: { fetch: (request: Request) => Promise<Response> };
}
interface Context {
  waitUntil: (promise: Promise<unknown>) => void;
}

const handlers: Record<string, (request: Request) => Promise<Response>> = {
  '/api/planes': (request) => handlePlanesRequest(request),
  '/api/satellites': (request) => handleSatellitesRequest(request),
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
    return handler ? cached(request, ctx, handler) : env.ASSETS.fetch(request);
  },
};
