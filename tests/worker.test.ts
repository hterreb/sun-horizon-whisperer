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

  // SUN-CHASER-2J: CelesTrak gave the Worker no connection, while the old host had the list.
  describe('satellites fallback', () => {
    const FALLBACK = 'https://sun-chaser.vercel.app/api/satellites?all=1';
    const list = [{ OBJECT_NAME: 'ISS (ZARYA)' }];
    const noAnswer = async () => new Response('', { status: 522 });
    const load = async (celestrak: () => Promise<Response>, fallback: () => Promise<Response>) => {
      const fetchMock = vi.fn(async (url: string) => (url.startsWith('https://celestrak.org/') ? celestrak() : fallback()));
      global.fetch = fetchMock as unknown as typeof fetch;
      const response = await worker.fetch(new Request('https://sun.chaser.page/api/satellites?all=1'), { ASSETS: assets() }, ctx);
      await Promise.all(ctx.waitUntil.mock.calls.map(([p]) => p));
      return { response, urls: () => fetchMock.mock.calls.map(([url]) => url) };
    };
    let warn: ReturnType<typeof vi.spyOn>;
    beforeEach(() => {
      warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
    });
    afterEach(() => { vi.restoreAllMocks(); });

    it('gives the list of the old host when CelesTrak does not answer, and keeps it for 2 h', async () => {
      // Vercel strips s-maxage from the Cache-Control that it sends.
      const { response, urls } = await load(noAnswer, async () =>
        new Response(JSON.stringify(list), { status: 200, headers: { 'Cache-Control': 'public, max-age=0' } }));
      expect(urls()).toEqual([expect.stringContaining('GROUP=stations'), FALLBACK]);
      expect(warn).toHaveBeenCalledExactlyOnceWith('satellites fallback', 'HTTP 522 for stations');
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual(list);
      expect(response.headers.get('Content-Type')).toBe('application/json');
      expect(response.headers.get('X-Celestrak-Status')).toBeNull();
      expect(response.headers.get('Cache-Control')).toBe('public, max-age=0, s-maxage=7200');
      const again = await worker.fetch(new Request('https://sun.chaser.page/api/satellites?all=1'), { ASSETS: assets() }, ctx);
      expect(await again.json()).toEqual(list);
      expect(urls()).toHaveLength(2);
    });

    it.each([
      ['a timeout', new DOMException('timed out', 'TimeoutError')],
      ['a failed connection', new TypeError('fetch failed')],
      ['a lost connection', new Error('Network connection lost.')],
    ])('asks the old host after %s', async (_name, error) => {
      const { response, urls } = await load(async () => { throw error; }, async () => new Response(JSON.stringify(list)));
      expect(urls()).toEqual([expect.stringContaining('GROUP=stations'), FALLBACK]);
      expect(await response.json()).toEqual(list);
    });

    // CelesTrak's policy: stop after an error and report it (item 183).
    it.each([
      ['HTTP 403', async () => new Response('', { status: 403 })],
      ['HTTP 404', async () => new Response('', { status: 404 })],
      ['HTTP 500', async () => new Response('', { status: 500 })],
      ['no list', async () => new Response('{}')],
      ['SyntaxError', async () => new Response('Invalid query')],
    ])('stops after an answer from CelesTrak (%s)', async (reason, celestrak) => {
      const { response, urls } = await load(celestrak, async () => new Response(JSON.stringify(list)));
      expect(urls()).toEqual([expect.stringContaining('GROUP=stations')]);
      expect(warn).not.toHaveBeenCalled();
      expect(response.headers.get('X-Celestrak-Status')).toBe(`${reason} for stations`);
    });

    it.each([
      ['answers with an error', async () => new Response('', { status: 504 })],
      ['does not answer', async () => { throw new Error('down'); }],
      ['has an incomplete list', async () =>
        new Response(JSON.stringify(list), { headers: { 'X-Celestrak-Status': 'HTTP 403 for active' } })],
    ])('reports the CelesTrak failure when the old host %s', async (_name, fallback) => {
      const { response, urls } = await load(noAnswer, fallback);
      expect(urls()).toHaveLength(2);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual([]);
      expect(response.headers.get('X-Celestrak-Status')).toBe('HTTP 522 for stations');
    });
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
