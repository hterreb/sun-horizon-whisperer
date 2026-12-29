import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import worker from '../worker/index';

// ROADMAP item 16: the Worker sends /api/planes and /api/satellites to their handlers, through
// the Cache API, and the rest to the assets.
describe('worker/index (Cloudflare Worker)', () => {
  const realFetch = global.fetch;
  let store: Map<string, Response>;
  const ctx = { waitUntil: vi.fn() };
  beforeEach(() => {
    store = new Map();
    ctx.waitUntil.mockClear();
    vi.stubGlobal('caches', {
      default: {
        // As Cloudflare does: a hit gets the zone's Browser Cache TTL in place of max-age=0.
        match: vi.fn(async (request: Request) => {
          const stored = store.get(request.url)?.clone();
          if (!stored) return undefined;
          const hit = new Response(stored.body, stored);
          hit.headers.set('Cache-Control', (hit.headers.get('Cache-Control') ?? '').replace('max-age=0', 'max-age=14400'));
          return hit;
        }),
        put: vi.fn(async (request: Request, response: Response) => { store.set(request.url, response); }),
      },
    });
  });
  afterEach(() => { global.fetch = realFetch; vi.unstubAllGlobals(); });
  const assets = () => ({ fetch: vi.fn(async () => new Response('asset')) });

  it('forwards the rounded place to adsb.lol and returns the mapped feed', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ now: 7, ac: [] }), { status: 200 }));
    global.fetch = fetchMock as unknown as typeof fetch;
    const env = { ASSETS: assets() };
    const response = await worker.fetch(new Request('https://sun.chaser.page/api/planes?lat=47.78&lon=9.61'), env, ctx);
    expect((fetchMock.mock.calls[0] as unknown[])[0]).toBe('https://api.adsb.lol/v2/point/47.8/9.6/54');
    expect(await response.json()).toEqual({ now: 7, aircraft: [] });
    expect(env.ASSETS.fetch).not.toHaveBeenCalled();
  });

  it('answers 405 for another method', async () => {
    const response = await worker.fetch(new Request('https://sun.chaser.page/api/planes?lat=1&lon=2', { method: 'POST' }), { ASSETS: assets() }, ctx);
    expect(response.status).toBe(405);
  });

  it('sends /api/satellites to the satellite handler', async () => {
    const response = await worker.fetch(new Request('https://sun.chaser.page/api/satellites'), { ASSETS: assets() }, ctx);
    expect(response.status).toBe(308);
    expect(response.headers.get('Location')).toBe('/api/satellites?all=1');
  });

  it('keeps an answer in the cache and sends parallel requests upstream once', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ now: 7, ac: [] }), { status: 200 }));
    global.fetch = fetchMock as unknown as typeof fetch;
    const url = 'https://sun.chaser.page/api/planes?lat=47.78&lon=9.61';
    const env = { ASSETS: assets() };
    const [a, b] = await Promise.all([worker.fetch(new Request(url), env, ctx), worker.fetch(new Request(url), env, ctx)]);
    expect(await a.json()).toEqual({ now: 7, aircraft: [] });
    expect(await b.json()).toEqual({ now: 7, aircraft: [] });
    await Promise.all(ctx.waitUntil.mock.calls.map(([p]) => p));
    const c = await worker.fetch(new Request(url), env, ctx);
    expect(await c.json()).toEqual({ now: 7, aircraft: [] });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    // The hit keeps the handler's max-age=0, or the browser would keep the planes for 4 h.
    expect(c.headers.get('Cache-Control')).toBe(a.headers.get('Cache-Control'));
    expect(c.headers.get('Cache-Control')).toContain('max-age=0');
    expect(c.headers.get('X-Origin-Cache-Control')).toBeNull();
  });

  it('serves any other path from the assets', async () => {
    const env = { ASSETS: assets() };
    const response = await worker.fetch(new Request('https://sun.chaser.page/api/other'), env, ctx);
    expect(await response.text()).toBe('asset');
  });
});
