// Export and import of the collection and the saved choices (ROADMAP item 16): a JSON file, so
// a user can take them to sun.chaser.page (localStorage is per origin) or to another device.
// Only these keys: the caches fill again by themselves, and `premium-owned` comes from the store.
export const BACKUP_KEYS = [
  'collection', 'turning-point-days', 'horizon-calendar', 'manual-location', 'language', 'temperature-unit',
  'eye-height-m', 'sunset-countdown', 'sunset-reminder', 'satellite-tracking', 'iss-pass-reminder', 'live-planes',
  'radio_station_index',
] as const;

// Objects of first-seen dates: an import adds to them and keeps the earlier date, so badges
// found on this device stay. The other keys take the value from the file.
const MERGED_KEYS = new Set<string>(['collection', 'turning-point-days']);
const APP = 'sun-chaser';
const MAX_LENGTH = 1_000_000;

type Entries = Record<string, unknown>;
const isEntries = (value: unknown): value is Entries => !!value && typeof value === 'object' && !Array.isArray(value);
const parseEntries = (text: string | null): Entries => {
  try {
    const parsed: unknown = JSON.parse(text ?? '{}');
    return isEntries(parsed) ? parsed : {};
  } catch {
    return {};
  }
};

const mergeDates = (current: string | null, imported: string): string => {
  const merged = parseEntries(current);
  for (const [key, date] of Object.entries(parseEntries(imported))) {
    const own = merged[key];
    if (typeof date === 'string' && (typeof own !== 'string' || date < own)) merged[key] = date;
  }
  return JSON.stringify(merged);
};

const collect = (): Record<string, string> => {
  const data: Record<string, string> = {};
  for (const key of BACKUP_KEYS) {
    const value = localStorage.getItem(key);
    if (value !== null) data[key] = value;
  }
  return data;
};

export const exportBackup = (now = new Date()): string =>
  JSON.stringify({ app: APP, version: 1, exported: now.toISOString(), data: collect() });

// The number of entries saved, or null when the text is no Sun Chaser backup. The loaders check
// each value when they read it, as for any saved value. Throws when storage is blocked or full.
// keepSaved: a choice that is saved already stays (the badges still merge).
export const importBackup = (text: string, { keepSaved = false } = {}): number | null => {
  if (text.length > MAX_LENGTH) return null;
  const backup = parseEntries(text);
  if (backup.app !== APP || !isEntries(backup.data)) return null;
  let count = 0;
  for (const key of BACKUP_KEYS) {
    const value = backup.data[key];
    if (typeof value !== 'string') continue;
    const merged = MERGED_KEYS.has(key);
    if (keepSaved && !merged && localStorage.getItem(key) !== null) continue;
    localStorage.setItem(key, merged ? mergeDates(localStorage.getItem(key), value) : value);
    count += 1;
  }
  return count;
};

// The move to sun.chaser.page (ROADMAP item 16): the old host sends the device's data along in
// the link's hash, which no server gets, and the new host saves it before the app starts.
export const OLD_HOST = 'sun-chaser.vercel.app';
export const NEW_ORIGIN = 'https://sun.chaser.page';
const HAND_OFF = '#import=';

// The same page on the new host, with the data when the device has any; null on another host.
export const handOffUrl = (url: URL, now = new Date()): string | null => {
  if (url.hostname !== OLD_HOST) return null;
  const target = NEW_ORIGIN + url.pathname + url.search;
  return Object.keys(collect()).length ? `${target}${HAND_OFF}${encodeURIComponent(exportBackup(now))}` : target;
};

// Saves the data of a hand-off link and returns the URL without it; null for any other URL.
// Anyone can make such a link, so it only adds: a saved choice stays, badges merge.
export const takeHandOff = (url: URL): string | null => {
  if (!url.hash.startsWith(HAND_OFF)) return null;
  try {
    importBackup(decodeURIComponent(url.hash.slice(HAND_OFF.length)), { keepSaved: true });
  } catch {
    // A broken link or blocked storage: the app starts without the old data.
  }
  return url.pathname + url.search;
};
