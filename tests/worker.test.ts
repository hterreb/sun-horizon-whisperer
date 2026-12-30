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

  it('sends the ADSB_LOL_KEY secret to adsb.lol as x-api-key, and no header without it', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ now: 7, ac: [] }), { status: 200 }));
    global.fetch = fetchMock as unknown as typeof fetch;
    await worker.fetch(new Request('https://sun.chaser.page/api/planes?lat=47.8&lon=9.6'), { ASSETS: assets(), ADSB_LOL_KEY: 'k1' }, ctx);
    await worker.fetch(new Request('https://sun.chaser.page/api/planes?lat=46.8&lon=9.6'), { ASSETS: assets() }, ctx);
    const headers = (i: number) => ((fetchMock.mock.calls[i] as unknown[])[1] as RequestInit).headers as Record<string, string>;
    expect(headers(0)['x-api-key']).toBe('k1');
    expect(headers(1)).not.toHaveProperty('x-api-key');
  });

  // adsb.lol refuses most requests from Cloudflare's shared IP addresses (2026-12-29).
  it('asks the old host when adsb.lol refuses, and says so in X-Upstream-Status', async () => {
    const fetchMock = vi.fn(async (url: string) => url.startsWith('https://api.adsb.lol/')
      ? new Response('', { status: 429 })
      : new Response(JSON.stringify({ now: 7, aircraft: [] }), { status: 200, headers: { 'Cache-Control': 'public, max-age=0' } }));
    global.fetch = fetchMock as unknown as typeof fetch;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const response = await worker.fetch(new Request('https://sun.chaser.page/api/planes?lat=47.8&lon=9.6'), { ASSETS: assets() }, ctx);
    // One log line per fallback, with adsb.lol's status and without the place.
    expect(warn).toHaveBeenCalledExactlyOnceWith('planes fallback', '429');
    warn.mockRestore();
    expect((fetchMock.mock.calls[1] as unknown[])[0]).toBe('https://sun-chaser.vercel.app/api/planes?lat=47.8&lon=9.6');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ now: 7, aircraft: [] });
    expect(response.headers.get('Cache-Control')).toBe('public, max-age=0');
    expect(response.headers.get('X-Upstream-Status')).toBe('429; vercel 200');
  });

  it('answers 502 with the adsb.lol status when the old host fails too', async () => {
    const fallbacks = [async () => new Response('', { status: 502 }), async () => { throw new Error('down'); }];
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    for (const [i, fallback] of fallbacks.entries()) {
      const fetchMock = vi.fn(async (url: string) => (url.startsWith('https://api.adsb.lol/') ? new Response('', { status: 429 }) : fallback()));
      global.fetch = fetchMock as unknown as typeof fetch;
      // One place each: the cache stub here keeps even a no-store answer.
      const response = await worker.fetch(new Request(`https://sun.chaser.page/api/planes?lat=4${i}.8&lon=9.6`), { ASSETS: assets() }, ctx);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(response.status).toBe(502);
      expect(response.headers.get('X-Upstream-Status')).toBe('429');
    }
    warn.mockRestore();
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
