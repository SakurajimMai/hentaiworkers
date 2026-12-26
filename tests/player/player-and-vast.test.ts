import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import type Artplayer from 'artplayer';
import { serializeClientPlayerConfig } from '../../components/art-player';
import {
  isPreRollOverlayActive,
  SEEK_RESUME_THRESHOLD,
  shouldSuppressWatchProgressFlush,
} from '../../components/watch-player';
import {
  DEFAULT_CLIENT_PLAYER_CONFIG,
  type ClientPlayerConfig,
} from '../../lib/client/player-config';
import {
  applyVastSkipButtonState,
  installVast,
  resolveVastSkipState,
} from '../../lib/client/vast';
import {
  clearLocalMangaProgress,
  mergeGuestMangaProgressIfNeeded,
  mergeGuestWatchProgressIfNeeded,
  readLocalMangaProgress,
  upsertLocalWatchProgress,
  WATCH_PROGRESS_STORAGE_KEY,
} from '../../lib/client/watch-progress-storage';

function createMemoryStorage(initial: Record<string, string> = {}): Storage {
  const data = new Map<string, string>(Object.entries(initial));
  return {
    get length() {
      return data.size;
    },
    clear() {
      data.clear();
    },
    getItem(key: string) {
      return data.has(key) ? data.get(key)! : null;
    },
    key(index: number) {
      return Array.from(data.keys())[index] ?? null;
    },
    removeItem(key: string) {
      data.delete(key);
    },
    setItem(key: string, value: string) {
      data.set(key, String(value));
    },
  };
}

test('serializeClientPlayerConfig produces stable keys across cloned config objects', () => {
  const first: ClientPlayerConfig = structuredClone(DEFAULT_CLIENT_PLAYER_CONFIG);
  const second: ClientPlayerConfig = structuredClone(DEFAULT_CLIENT_PLAYER_CONFIG);
  assert.notEqual(first, second);
  assert.equal(serializeClientPlayerConfig(first), serializeClientPlayerConfig(second));

  const modified: ClientPlayerConfig = {
    ...structuredClone(DEFAULT_CLIENT_PLAYER_CONFIG),
    preRollAd: {
      ...DEFAULT_CLIENT_PLAYER_CONFIG.preRollAd,
      enabled: true,
      videoUrl: 'https://ads.example/vast.xml',
    },
  };
  assert.notEqual(serializeClientPlayerConfig(first), serializeClientPlayerConfig(modified));

  const artPlayerSource = readFileSync('components/art-player.tsx', 'utf8');
  assert.match(
    artPlayerSource,
    /\[url,\s*poster,\s*id,\s*autoPlayback,\s*autoplay,\s*effectiveTheme,\s*mediaKind,\s*configKey\]/,
    'ArtPlayer lifecycle effect must depend on serialized configKey rather than object references',
  );
  assert.match(
    artPlayerSource,
    /preRollActive\s*\|\|\s*vastActive\(\)/,
    'showPausedPlayback must guard against active VAST overlays',
  );
});

test('FavoriteControl only refreshes router on heart variant and WatchProgressMergeOnLogin avoids WatchPlayer bundle', () => {
  const favoriteSource = readFileSync('components/favorite-toggle.tsx', 'utf8');
  assert.match(favoriteSource, /if\s*\(\s*variant\s*===\s*'heart'\s*\)\s*\{\s*router\.refresh\(\);/);

  const mergeSource = readFileSync('components/watch-progress-merge.tsx', 'utf8');
  assert.doesNotMatch(mergeSource, /components\/watch-player/);
  assert.doesNotMatch(mergeSource, /components\/art-player/);
  assert.match(mergeSource, /lib\/client\/watch-progress-storage/);
  assert.match(mergeSource, /mergeGuestWatchProgressIfNeeded/);
  assert.match(mergeSource, /mergeGuestMangaProgressIfNeeded/);
});

test('guest watch & manga progress helpers merge once and clear local entries only on 2xx', async () => {
  const store = createMemoryStorage({
    'manga-progress:42:1': '12',
    'manga-progress:42:3': '7',
    'manga-progress:99:2': '250000',
    'manga-progress:bad:1': '3',
    'manga-progress:15:0': '3',
    'manga-progress:18:1': 'not-a-number',
    'other-key': 'keep-me',
  });
  upsertLocalWatchProgress(
    {
      animeId: 7,
      positionSeconds: 95,
      durationSeconds: 1200,
      completed: false,
      lastWatchedAt: '2026-12-26T12:00:00.000Z',
      title: 'Episode 7',
    },
    store,
  );

  const parsedManga = readLocalMangaProgress(store);
  assert.deepEqual(parsedManga.rows, [
    { mangaId: 42, chapterNumber: 3, pageIndex: 7 },
    { mangaId: 99, chapterNumber: 2, pageIndex: 100_000 },
  ]);
  assert.equal(parsedManga.keys.length, 3);

  // Non-OK response preserves local entries for retry.
  const failedFetch = (async () => new Response('fail', { status: 503 })) as unknown as typeof fetch;
  assert.equal(await mergeGuestMangaProgressIfNeeded(failedFetch, store), 0);
  assert.equal(await mergeGuestWatchProgressIfNeeded(failedFetch, store), 0);
  assert.equal(readLocalMangaProgress(store).rows.length, 2);
  assert.notEqual(store.getItem(WATCH_PROGRESS_STORAGE_KEY), null);

  const requests: Array<{ url: string; body: unknown }> = [];
  const okFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    requests.push({
      url: String(input),
      body: JSON.parse(String(init?.body ?? '{}')),
    });
    return new Response(JSON.stringify({ merged: 2 }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as unknown as typeof fetch;

  assert.equal(await mergeGuestWatchProgressIfNeeded(okFetch, store), 2);
  assert.equal(await mergeGuestMangaProgressIfNeeded(okFetch, store), 2);
  assert.equal(requests.length, 2);
  assert.equal(requests[0].url, '/api/me/watch-progress');
  assert.equal(requests[1].url, '/api/me/manga-progress');
  assert.deepEqual(requests[1].body, {
    rows: [
      { mangaId: 42, chapterNumber: 3, pageIndex: 7 },
      { mangaId: 99, chapterNumber: 2, pageIndex: 100_000 },
    ],
  });
  assert.equal(store.getItem(WATCH_PROGRESS_STORAGE_KEY), null);
  assert.equal(readLocalMangaProgress(store).rows.length, 0);
  assert.equal(store.getItem('other-key'), 'keep-me');

  // Subsequent runs with empty storage are no-ops.
  assert.equal(await mergeGuestMangaProgressIfNeeded(okFetch, store), 0);
  assert.equal(requests.length, 2);

  // Explicit clearLocalMangaProgress only touches manga-progress keys.
  store.setItem('manga-progress:5:1', '4');
  clearLocalMangaProgress(undefined, store);
  assert.equal(store.getItem('manga-progress:5:1'), null);
  assert.equal(store.getItem('other-key'), 'keep-me');
});

test('WatchPlayer suppresses 0s progress overwrites during pre-roll/VAST and before resume seek', () => {
  assert.equal(
    isPreRollOverlayActive({
      template: {
        $ads: { style: { display: 'block' } },
        $player: { querySelector: () => null },
      },
    } as unknown as Pick<Artplayer, 'template'>),
    true,
  );
  assert.equal(
    isPreRollOverlayActive({
      template: {
        $ads: { style: { display: 'none' } },
        $player: {
          querySelector: (sel: string) =>
            sel === '.vast-ad[data-vast-slot="preroll"]' ? ({} as Element) : null,
        },
      },
    } as unknown as Pick<Artplayer, 'template'>),
    true,
  );
  assert.equal(
    isPreRollOverlayActive({
      template: {
        $ads: { style: { display: 'none' } },
        $player: { querySelector: () => null },
      },
    } as unknown as Pick<Artplayer, 'template'>),
    false,
  );

  // Suppressed while VAST or plugin pre-roll is active.
  assert.equal(
    shouldSuppressWatchProgressFlush({
      preRollActive: true,
      contentPlayed: false,
      positionSeconds: 0,
      durationSeconds: 0,
      resumeFromSeconds: 120,
      didResume: false,
      clientEvent: 'pause',
    }),
    true,
  );

  // Suppressed at 0s before real content playback begins.
  assert.equal(
    shouldSuppressWatchProgressFlush({
      preRollActive: false,
      contentPlayed: false,
      positionSeconds: 0,
      durationSeconds: 600,
      resumeFromSeconds: 0,
      didResume: false,
      clientEvent: 'pause',
    }),
    true,
  );

  // Suppressed at <1s while resume seek is still pending.
  assert.equal(
    shouldSuppressWatchProgressFlush({
      preRollActive: false,
      contentPlayed: true,
      positionSeconds: 0.2,
      durationSeconds: 0,
      resumeFromSeconds: SEEK_RESUME_THRESHOLD + 40,
      didResume: false,
      clientEvent: 'play_start',
    }),
    true,
  );

  // Allowed once resume seek succeeded.
  assert.equal(
    shouldSuppressWatchProgressFlush({
      preRollActive: false,
      contentPlayed: true,
      positionSeconds: 45,
      durationSeconds: 600,
      resumeFromSeconds: 45,
      didResume: true,
      clientEvent: 'play_start',
    }),
    false,
  );

  // Allowed at 0s once real content starts on a fresh title without pending resume.
  assert.equal(
    shouldSuppressWatchProgressFlush({
      preRollActive: false,
      contentPlayed: true,
      positionSeconds: 0,
      durationSeconds: 600,
      resumeFromSeconds: 0,
      didResume: false,
      clientEvent: 'play_start',
    }),
    false,
  );

  const watchPlayerSource = readFileSync('components/watch-player.tsx', 'utf8');
  assert.match(watchPlayerSource, /poster=\{poster\s*\?\?\s*cover\}/);
});

test('resolveVastSkipState & applyVastSkipButtonState handle countdown, disabled style and non-skippable -1', () => {
  const nonSkippable = resolveVastSkipState({
    before: true,
    creativeSkipDelay: -1,
    fallbackPlayDuration: 5,
    currentTime: 2,
  });
  assert.deepEqual(nonSkippable, { hidden: true, disabled: true, label: '' });

  const countdownStart = resolveVastSkipState({
    before: true,
    creativeSkipDelay: null,
    fallbackPlayDuration: 5,
    currentTime: 0,
  });
  assert.deepEqual(countdownStart, {
    hidden: false,
    disabled: true,
    label: '5 秒后可跳过',
  });

  const countdownMid = resolveVastSkipState({
    before: true,
    creativeSkipDelay: 5,
    fallbackPlayDuration: 10,
    currentTime: 2.2,
  });
  assert.deepEqual(countdownMid, {
    hidden: false,
    disabled: true,
    label: '3 秒后可跳过',
  });

  const skippable = resolveVastSkipState({
    before: true,
    creativeSkipDelay: 5,
    fallbackPlayDuration: 5,
    currentTime: 5,
  });
  assert.deepEqual(skippable, {
    hidden: false,
    disabled: false,
    label: '跳过广告',
  });

  const pauseState = resolveVastSkipState({
    before: false,
    creativeSkipDelay: -1,
    fallbackPlayDuration: 5,
    currentTime: 0,
  });
  assert.deepEqual(pauseState, {
    hidden: false,
    disabled: false,
    label: '关闭广告',
  });

  const fakeButton = {
    hidden: false,
    disabled: false,
    textContent: '',
    style: { display: '', opacity: '', cursor: '' },
  } as unknown as HTMLButtonElement;

  applyVastSkipButtonState(fakeButton, countdownStart);
  assert.equal(fakeButton.hidden, false);
  assert.equal(fakeButton.disabled, true);
  assert.equal(fakeButton.textContent, '5 秒后可跳过');
  assert.equal(fakeButton.style.opacity, '0.55');
  assert.equal(fakeButton.style.cursor, 'not-allowed');

  applyVastSkipButtonState(fakeButton, skippable);
  assert.equal(fakeButton.disabled, false);
  assert.equal(fakeButton.textContent, '跳过广告');
  assert.equal(fakeButton.style.opacity, '1');
  assert.equal(fakeButton.style.cursor, 'pointer');

  applyVastSkipButtonState(fakeButton, nonSkippable);
  assert.equal(fakeButton.hidden, true);
  assert.equal(fakeButton.style.display, 'none');
});

test('installVast gates pause VAST ads across seek grace windows and aborts on timeline scrub', () => {
  const listeners = new Map<string, Array<() => void>>();
  const emit = (event: string) => {
    for (const fn of listeners.get(event) ?? []) fn();
  };

  const appended: unknown[] = [];
  const fakeDoc = {
    createElement(tag: string) {
      return {
        tagName: tag.toUpperCase(),
        className: '',
        dataset: {} as Record<string, string>,
        style: { cssText: '', display: '', opacity: '', cursor: '', gridTemplate: '' },
        children: [] as unknown[],
        append(...nodes: unknown[]) {
          this.children.push(...nodes);
        },
        replaceChildren(...nodes: unknown[]) {
          this.children = [...nodes];
        },
        remove() {},
      };
    },
  };
  const prevDoc = (globalThis as { document?: unknown }).document;
  const prevWin = (globalThis as { window?: unknown }).window;
  (globalThis as { document?: unknown }).document = fakeDoc;
  (globalThis as { window?: unknown }).window = {
    setTimeout: () => 1,
    clearTimeout: () => {},
  };

  try {
    const fakePlayer = {
      isDestroy: false,
      currentTime: 25,
      duration: 120,
      loading: { show: false },
      mask: { show: false },
      controls: { show: false },
      video: {
        currentTime: 25,
        duration: 120,
        ended: false,
        seeking: false,
        pause() {},
        play: async () => {},
      },
      template: {
        $ads: { style: { display: 'none' } },
        $player: {
          append(node: unknown) {
            appended.push(node);
          },
        },
      },
      on(event: string, fn: () => void) {
        const list = listeners.get(event) ?? [];
        list.push(fn);
        listeners.set(event, list);
      },
    } as unknown as Artplayer;

    const config: ClientPlayerConfig = {
      ...structuredClone(DEFAULT_CLIENT_PLAYER_CONFIG),
      pauseAd: {
        ...DEFAULT_CLIENT_PLAYER_CONFIG.pauseAd,
        enabled: true,
        videoUrl: 'https://ads.example/vast-pause.xml',
      },
    };

    const vastActive = installVast(fakePlayer, config, () => false);
    assert.equal(vastActive(), false);

    // Simulate content playback followed by a timeline scrub -> pause within grace window.
    emit('video:playing');
    emit('video:seeking');
    emit('video:pause');
    assert.equal(vastActive(), false, 'pause within seek grace window must not start VAST pause ad');

    // Outside seek grace window: backdate Date.now by 1s to verify genuine pause starts VAST.
    const realNow = Date.now;
    Date.now = () => realNow() + 1_000;
    try {
      emit('video:pause');
      assert.equal(vastActive(), true, 'genuine pause outside seek grace window activates VAST pause ad');
      // Starting a seek aborts an active pause VAST ad immediately.
      emit('seek');
      assert.equal(vastActive(), false, 'timeline seek aborts active pause VAST ad');
    } finally {
      Date.now = realNow;
    }
  } finally {
    (globalThis as { document?: unknown }).document = prevDoc;
    (globalThis as { window?: unknown }).window = prevWin;
  }
});

test('WatchPage encodes VideoObject.thumbnailUrl, uses canonical tag links and strips add/remove junk tags', () => {
  const watchPageSource = readFileSync('app/(site)/watch/[id]/page.tsx', 'utf8');
  assert.match(watchPageSource, /const thumbnailUrl = absoluteMediaUrl\(anime\.cover\)/);
  assert.match(watchPageSource, /thumbnailUrl:\s*thumbnailUrl\s*\?\s*\[thumbnailUrl\]\s*:\s*undefined/);
  assert.doesNotMatch(watchPageSource, /tagName=/);
  assert.match(watchPageSource, /href=\{`\/browse\?tag=\$\{tag\.id\}`\}/);
  assert.match(watchPageSource, /new Set\(\['add',\s*'remove'\]\)/);
});
