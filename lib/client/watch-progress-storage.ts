import { localStore } from './safe-storage';
/** Guest watch & manga progress in localStorage; merged to server after login. */

export const WATCH_PROGRESS_STORAGE_KEY = 'animestream.watchProgress.v1';
export const MANGA_PROGRESS_KEY_PREFIX = 'manga-progress:';

const MAX_MANGA_PROGRESS_CHAPTER = 100_000;
const MAX_MANGA_PROGRESS_PAGE = 100_000;
const MAX_MANGA_PROGRESS_MERGE_ROWS = 100;

export type LocalWatchProgress = {
  animeId: number;
  positionSeconds: number;
  durationSeconds: number;
  completed: boolean;
  lastWatchedAt: string;
  title?: string;
  cover?: string | null;
};

export type LocalMangaProgress = {
  mangaId: number;
  chapterNumber: number;
  pageIndex: number;
};

export function readLocalWatchProgress(store: Storage | null = localStore()): LocalWatchProgress[] {
  if (!store) return [];
  try {
    const raw = store.getItem(WATCH_PROGRESS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((row): row is LocalWatchProgress => {
        return (
          !!row
          && typeof row === 'object'
          && Number.isFinite((row as LocalWatchProgress).animeId)
          && Number.isFinite((row as LocalWatchProgress).positionSeconds)
        );
      })
      .map((row) => ({
        animeId: Number(row.animeId),
        positionSeconds: Math.max(0, Math.floor(Number(row.positionSeconds) || 0)),
        durationSeconds: Math.max(0, Math.floor(Number(row.durationSeconds) || 0)),
        completed: Boolean(row.completed),
        lastWatchedAt: String(row.lastWatchedAt || new Date().toISOString()),
        title: row.title,
        cover: row.cover ?? null,
      }))
      .sort((a, b) => b.lastWatchedAt.localeCompare(a.lastWatchedAt));
  } catch {
    return [];
  }
}

export function writeLocalWatchProgress(
  rows: LocalWatchProgress[],
  store: Storage | null = localStore(),
): void {
  if (!store) return;
  try {
    store.setItem(WATCH_PROGRESS_STORAGE_KEY, JSON.stringify(rows.slice(0, 100)));
  } catch {
    // Full or read-only storage: playback continues, the guest position is just not kept.
  }
}

export function upsertLocalWatchProgress(
  row: LocalWatchProgress,
  store: Storage | null = localStore(),
): void {
  const rows = readLocalWatchProgress(store).filter((r) => r.animeId !== row.animeId);
  rows.unshift(row);
  writeLocalWatchProgress(rows, store);
}

export function removeLocalWatchProgress(
  animeId: number,
  store: Storage | null = localStore(),
): void {
  writeLocalWatchProgress(
    readLocalWatchProgress(store).filter((r) => r.animeId !== animeId),
    store,
  );
}

export function clearLocalWatchProgress(store: Storage | null = localStore()): void {
  try {
    store?.removeItem(WATCH_PROGRESS_STORAGE_KEY);
  } catch {
    // Nothing to clear when storage is unavailable.
  }
}

export function isCompletedProgress(position: number, duration: number, flag?: boolean): boolean {
  if (flag) return true;
  if (duration <= 0) return false;
  if (position / duration >= 0.9) return true;
  return duration - position <= 5;
}

export function readLocalMangaProgress(
  store: Storage | null = localStore(),
): { rows: LocalMangaProgress[]; keys: string[] } {
  if (!store) return { rows: [], keys: [] };
  const byManga = new Map<number, LocalMangaProgress>();
  const keys: string[] = [];
  try {
    for (let i = 0; i < store.length; i += 1) {
      const key = store.key(i);
      if (!key || !key.startsWith(MANGA_PROGRESS_KEY_PREFIX)) continue;
      const match = /^manga-progress:([1-9]\d*):([1-9]\d*)$/.exec(key);
      if (!match) continue;
      const mangaId = Number(match[1]);
      const chapterNumber = Number(match[2]);
      if (
        !Number.isSafeInteger(mangaId)
        || mangaId <= 0
        || !Number.isSafeInteger(chapterNumber)
        || chapterNumber < 1
        || chapterNumber > MAX_MANGA_PROGRESS_CHAPTER
      ) {
        continue;
      }
      const raw = store.getItem(key);
      if (raw == null || !/^\d+$/.test(raw.trim())) continue;
      const parsedPage = Number(raw.trim());
      if (!Number.isSafeInteger(parsedPage) || parsedPage < 0) continue;
      const pageIndex = Math.min(MAX_MANGA_PROGRESS_PAGE, parsedPage);

      keys.push(key);
      const existing = byManga.get(mangaId);
      if (
        !existing
        || chapterNumber > existing.chapterNumber
        || (chapterNumber === existing.chapterNumber && pageIndex > existing.pageIndex)
      ) {
        byManga.set(mangaId, { mangaId, chapterNumber, pageIndex });
      }
    }
  } catch {
    return { rows: [], keys: [] };
  }
  return {
    rows: Array.from(byManga.values()).slice(0, MAX_MANGA_PROGRESS_MERGE_ROWS),
    keys,
  };
}

export function clearLocalMangaProgress(
  keys?: readonly string[],
  store: Storage | null = localStore(),
): void {
  if (!store) return;
  try {
    const targets = keys ?? readLocalMangaProgress(store).keys;
    for (const key of targets) {
      store.removeItem(key);
    }
  } catch {
    // Ignore storage removal errors.
  }
}

/** Called after login to push guest watch history to the server once. */
export async function mergeGuestWatchProgressIfNeeded(
  fetchImpl: typeof fetch = fetch,
  store: Storage | null = localStore(),
): Promise<number> {
  const rows = readLocalWatchProgress(store);
  if (!rows.length) return 0;
  try {
    const res = await fetchImpl('/api/me/watch-progress', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        rows: rows.map((r) => ({
          animeId: r.animeId,
          positionSeconds: r.positionSeconds,
          durationSeconds: r.durationSeconds,
          completed: r.completed,
          lastWatchedAt: r.lastWatchedAt,
        })),
      }),
    });
    if (!res.ok) return 0;
    clearLocalWatchProgress(store);
    const body = (await res.json()) as { merged?: number };
    return body.merged ?? 0;
  } catch {
    return 0;
  }
}

/** Called after login to push guest manga reading progress (`manga-progress:*`) to the server once. */
export async function mergeGuestMangaProgressIfNeeded(
  fetchImpl: typeof fetch = fetch,
  store: Storage | null = localStore(),
): Promise<number> {
  const { rows, keys } = readLocalMangaProgress(store);
  if (!rows.length) return 0;
  try {
    const res = await fetchImpl('/api/me/manga-progress', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ rows }),
    });
    if (!res.ok) return 0;
    clearLocalMangaProgress(keys, store);
    const body = (await res.json()) as { merged?: number };
    return body.merged ?? 0;
  } catch {
    return 0;
  }
}
