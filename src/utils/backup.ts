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

export const exportBackup = (now = new Date()): string => {
  const data: Record<string, string> = {};
  for (const key of BACKUP_KEYS) {
    const value = localStorage.getItem(key);
    if (value !== null) data[key] = value;
  }
  return JSON.stringify({ app: APP, version: 1, exported: now.toISOString(), data });
};

// The number of entries saved, or null when the text is no Sun Chaser backup. The loaders check
// each value when they read it, as for any saved value. Throws when storage is blocked or full.
export const importBackup = (text: string): number | null => {
  if (text.length > MAX_LENGTH) return null;
  const backup = parseEntries(text);
  if (backup.app !== APP || !isEntries(backup.data)) return null;
  let count = 0;
  for (const key of BACKUP_KEYS) {
    const value = backup.data[key];
    if (typeof value !== 'string') continue;
    localStorage.setItem(key, MERGED_KEYS.has(key) ? mergeDates(localStorage.getItem(key), value) : value);
    count += 1;
  }
  return count;
};
