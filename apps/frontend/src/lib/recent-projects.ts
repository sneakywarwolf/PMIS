/** Recently opened and pinned projects, remembered in this browser per user. Only ids are stored. */
export const RECENT_LIMIT = 6;
const EVENT = 'pmis-recent-projects';

type Store = Pick<Storage, 'getItem' | 'setItem'>;
const read = (store: Store, key: string): string[] => {
  try {
    const value = JSON.parse(store.getItem(key) ?? '[]');
    return Array.isArray(value) ? value.filter((v) => typeof v === 'string') : [];
  } catch {
    return [];
  }
};
const write = (store: Store, key: string, ids: string[]) => {
  try { store.setItem(key, JSON.stringify(ids)); } catch { /* storage is full or blocked: nothing to remember */ }
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(EVENT));
};

export const RECENT_CHANGED = EVENT;
export const recentIds = (userId: string, store: Store = localStorage) => read(store, `pmis-recent-${userId}`);
export const pinnedIds = (userId: string, store: Store = localStorage) => read(store, `pmis-pins-${userId}`);

export function recordRecent(userId: string, id: string, store: Store = localStorage) {
  write(store, `pmis-recent-${userId}`, [id, ...recentIds(userId, store).filter((i) => i !== id)].slice(0, RECENT_LIMIT));
}

export function togglePin(userId: string, id: string, store: Store = localStorage) {
  const pins = pinnedIds(userId, store);
  write(store, `pmis-pins-${userId}`, pins.includes(id) ? pins.filter((i) => i !== id) : [...pins, id]);
}

/** Pinned first, then recent, then the rest in their own order. */
export function sortByUse<T extends { id: string }>(items: T[], pins: string[], recent: string[]): T[] {
  const rank = (id: string) => (pins.includes(id) ? pins.indexOf(id) : recent.includes(id) ? pins.length + recent.indexOf(id) : Infinity);
  return [...items].sort((a, b) => (rank(a.id) === rank(b.id) ? 0 : rank(a.id) - rank(b.id)));
}
