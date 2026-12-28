import { describe, it, expect } from 'vitest';
import {
  CONTRAIL_LOOK, PLANE_BAND, PLANE_SPEED, getContrail, getPlaneLook, getPlaneOverride, getTrailKeyframes, getTrailPieceCount,
  getTrailPieces, isPlaneWeather, showsPlaneLights,
} from '@/utils/planes';

// ROADMAP item 96: planes and contrails, the free part.
describe('getContrail', () => {
  it('gives no contrail in air warmer than -40 °C, whatever the humidity', () => {
    expect(getContrail(-39.9, 90)).toBe('none');
    expect(getContrail(-20, 10)).toBe('none');
  });

  it('gives a short trail at -40 °C or colder in dry air (RH below 40 %)', () => {
    expect(getContrail(-40, 39.9)).toBe('short');
    expect(getContrail(-55, 10)).toBe('short');
  });

  it('gives a medium trail between 40 and 65 % RH', () => {
    expect(getContrail(-45, 40)).toBe('medium');
    expect(getContrail(-45, 64.9)).toBe('medium');
  });

  it('gives a persistent trail at 65 % RH or more (about saturated with respect to ice)', () => {
    expect(getContrail(-45, 65)).toBe('persistent');
    expect(getContrail(-60, 100)).toBe('persistent');
  });

  it('gives no contrail without the upper air', () => {
    expect(getContrail(null, 70)).toBe('none');
    expect(getContrail(-50, undefined)).toBe('none');
    expect(getContrail(Number.NaN, 70)).toBe('none');
  });

  it('lets a short trail fade in 2 min, a medium one in 10 min, a persistent one over 20-30 min (item 190)', () => {
    expect(CONTRAIL_LOOK.short.lifeSec).toEqual([120, 120]);
    expect(CONTRAIL_LOOK.medium.lifeSec).toEqual([600, 600]);
    expect(CONTRAIL_LOOK.persistent.lifeSec).toEqual([1200, 1800]);
    // The spread stays 1.5 / 2.5 / 8.
    expect([CONTRAIL_LOOK.short.spread, CONTRAIL_LOOK.medium.spread, CONTRAIL_LOOK.persistent.spread]).toEqual([1.5, 2.5, 8]);
  });
});

describe('the planes', () => {
  it('shows planes only where the sky can be seen', () => {
    expect(['clear', 'partly', 'cloudy'].every(w => isPlaneWeather(w as never))).toBe(true);
    expect(['fog', 'overcast', 'storm', 'rain', 'drizzle', 'snow', 'hail'].some(w => isPlaneWeather(w as never))).toBe(false);
  });

  it('shows planes under an overcast sky of thin cirrus, not under a low deck', () => {
    expect(isPlaneWeather('overcast', { low: 0, mid: 0, high: 100 })).toBe(true);
    expect(isPlaneWeather('overcast', { low: 60, mid: 0, high: 100 })).toBe(false);
    expect(isPlaneWeather('overcast', { low: 100, mid: 0, high: 0 })).toBe(false);
    expect(isPlaneWeather('fog', { low: 0, mid: 0, high: 100 })).toBe(false);
  });

  it('shows only the lights from nautical twilight on', () => {
    expect(showsPlaneLights('night')).toBe(true);
    expect(showsPlaneLights('nautical-twilight')).toBe(true);
    expect(showsPlaneLights('civil-twilight')).toBe(false);
    expect(showsPlaneLights('midday')).toBe(false);
  });

  it('flies high and far at 0.3-0.6 %/s: a near plane higher, bigger and faster', () => {
    const near = getPlaneLook(0);
    const far = getPlaneLook(1);
    expect([near.y, far.y]).toEqual(PLANE_BAND);
    expect([far.speed, near.speed]).toEqual(PLANE_SPEED);
    expect(near.width).toBeGreaterThan(far.width);
  });

  it('makes a piece in at most a tenth of the life, 12-24 pieces (item 142)', () => {
    // A 60 s trail on a 200 s crossing: ceil(10 × 200 / 60) = 34, at most 24.
    expect(getTrailPieceCount(200, 60)).toBe(24);
    expect(getTrailPieceCount(100, 60)).toBe(17);
    // Medium and persistent: at least 12.
    expect(getTrailPieceCount(200, 300)).toBe(12);
    expect(getTrailPieceCount(340, 900)).toBe(12);
  });

  it('grows, spreads and fades a piece with one animation (item 142)', () => {
    // Grown at 10 % of the life; 0.6 at 70 % (item 190); spread from 0.5 to 1 × the band over the life.
    expect(getTrailKeyframes('planeTrail1', 30, 300, 0.5)).toBe('@keyframes planeTrail1{' +
      '0%{transform:scale(0,0.5);opacity:0.9}' +
      '10%{transform:scale(1,0.55);opacity:0.8571}' +
      '70%{transform:scale(1,0.85);opacity:0.6}' +
      '100%{transform:scale(1,1);opacity:0}}');
    // A piece that takes longer than 70 % of the life to grow: still grown at its own stop.
    expect(getTrailKeyframes('p', 48, 60, 0.5)).toContain('70%{transform:scale(0.875,0.85);opacity:0.6}80%{transform:scale(1,0.9)');
  });

  it('splits a trail into pieces that cover the crossing, each grown while the plane passes it', () => {
    const pieces = getTrailPieces(-2, 103, 200, 4);
    expect(pieces).toHaveLength(4);
    expect(pieces[0]).toEqual({ left: -2, width: 25.75, growAt: 0, growSec: 50 });
    pieces.forEach((piece, i) => {
      if (i > 0) expect(piece.left).toBeCloseTo(pieces[i - 1].left + pieces[i - 1].width);
      // The plane is at the piece's left end when it starts to grow (the same clock as the crossing).
      expect(piece.left).toBeCloseTo(-2 + (103 * piece.growAt) / 200);
    });
    expect(pieces[3].growAt + pieces[3].growSec).toBe(200);
  });

  it('reads the test override', () => {
    expect(getPlaneOverride('?plane=persistent')).toBe('persistent');
    expect(getPlaneOverride('?plane=none&fish=shark')).toBe('none');
    expect(getPlaneOverride('?plane=jumbo')).toBeNull();
    expect(getPlaneOverride('')).toBeNull();
  });
});
