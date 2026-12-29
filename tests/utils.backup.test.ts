import { beforeEach, describe, expect, it } from 'vitest';
import { exportBackup, handOffUrl, importBackup, takeHandOff } from '@/utils/backup';

// ROADMAP item 16: the collection and the choices go to a file and back, to move to
// sun.chaser.page (localStorage is per origin) or to another device.
describe('backup', () => {
  beforeEach(() => localStorage.clear());

  it('exports the collection and the choices, not the caches or the Premium purchase', () => {
    localStorage.setItem('collection', '{"fish:pike":"2026-10-01T10:00:00.000Z"}');
    localStorage.setItem('language', 'de');
    localStorage.setItem('weather_cache', '{}');
    localStorage.setItem('premium-owned', 'true');
    const backup = JSON.parse(exportBackup(new Date('2026-12-29T12:00:00Z')));
    expect(backup).toEqual({
      app: 'sun-chaser',
      version: 1,
      exported: '2026-12-29T12:00:00.000Z',
      data: { collection: '{"fish:pike":"2026-10-01T10:00:00.000Z"}', language: 'de' },
    });
  });

  it('imports a backup on a fresh host', () => {
    localStorage.setItem('language', 'fr');
    localStorage.setItem('live-planes', 'on');
    const file = exportBackup();
    localStorage.clear();
    expect(importBackup(file)).toBe(2);
    expect(localStorage.getItem('language')).toBe('fr');
    expect(localStorage.getItem('live-planes')).toBe('on');
  });

  it('adds the badges of the file to the ones on this device and keeps the earlier date', () => {
    localStorage.setItem('collection', JSON.stringify({ 'fish:pike': '2026-12-01T00:00:00.000Z', 'bird:heron': '2026-12-02T00:00:00.000Z' }));
    const file = JSON.stringify({
      app: 'sun-chaser',
      data: { collection: JSON.stringify({ 'fish:pike': '2026-10-01T00:00:00.000Z', 'boat:kayak': '2026-11-01T00:00:00.000Z' }) },
    });
    expect(importBackup(file)).toBe(1);
    expect(JSON.parse(localStorage.getItem('collection')!)).toEqual({
      'fish:pike': '2026-10-01T00:00:00.000Z',
      'bird:heron': '2026-12-02T00:00:00.000Z',
      'boat:kayak': '2026-11-01T00:00:00.000Z',
    });
  });

  it('ignores keys outside the list, so a file cannot unlock Premium', () => {
    const file = JSON.stringify({ app: 'sun-chaser', data: { 'premium-owned': 'true', language: 'es', 'eye-height-m': 3 } });
    expect(importBackup(file)).toBe(1);
    expect(localStorage.getItem('premium-owned')).toBeNull();
    expect(localStorage.getItem('eye-height-m')).toBeNull();
  });

  it('refuses a file that is no Sun Chaser backup', () => {
    expect(importBackup('not json')).toBeNull();
    expect(importBackup('[]')).toBeNull();
    expect(importBackup(JSON.stringify({ app: 'other', data: { language: 'de' } }))).toBeNull();
    expect(importBackup(JSON.stringify({ app: 'sun-chaser', data: 'x' }))).toBeNull();
    expect(importBackup(' '.repeat(1_000_001))).toBeNull();
    expect(localStorage.length).toBe(0);
  });
});

// ROADMAP item 16: the old host sends the data along in the link to the new host.
describe('hand-off from sun-chaser.vercel.app', () => {
  beforeEach(() => localStorage.clear());

  it('sends nothing from another host', () => {
    expect(handOffUrl(new URL('https://sun.chaser.page/'))).toBeNull();
    expect(handOffUrl(new URL('http://localhost:8080/'))).toBeNull();
  });

  it('goes to the same page on the new host, with no hash when the device has no data', () => {
    expect(handOffUrl(new URL('https://sun-chaser.vercel.app/?s=abc'))).toBe('https://sun.chaser.page/?s=abc');
  });

  it('takes the badges and choices to the new host, which keeps its own', () => {
    localStorage.setItem('collection', JSON.stringify({ 'fish:pike': '2026-10-01T00:00:00.000Z' }));
    localStorage.setItem('language', 'de');
    localStorage.setItem('temperature-unit', 'fahrenheit');
    const link = handOffUrl(new URL('https://sun-chaser.vercel.app/?s=abc'))!;
    expect(link.startsWith('https://sun.chaser.page/?s=abc#import=')).toBe(true);
    // The new host: another origin, with a badge and a language of its own.
    localStorage.clear();
    localStorage.setItem('collection', JSON.stringify({ 'bird:heron': '2026-12-29T00:00:00.000Z' }));
    localStorage.setItem('language', 'it');
    expect(takeHandOff(new URL(link))).toBe('/?s=abc');
    expect(JSON.parse(localStorage.getItem('collection')!)).toEqual({
      'bird:heron': '2026-12-29T00:00:00.000Z',
      'fish:pike': '2026-10-01T00:00:00.000Z',
    });
    expect(localStorage.getItem('language')).toBe('it');
    expect(localStorage.getItem('temperature-unit')).toBe('fahrenheit');
  });

  it('ignores another hash and survives a broken link', () => {
    expect(takeHandOff(new URL('https://sun.chaser.page/#top'))).toBeNull();
    expect(takeHandOff(new URL('https://sun.chaser.page/#import=%E0%A4%A'))).toBe('/');
    expect(takeHandOff(new URL('https://sun.chaser.page/#import=nonsense'))).toBe('/');
    expect(localStorage.length).toBe(0);
  });
});
