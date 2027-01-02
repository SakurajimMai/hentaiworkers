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
  adjustWebGestureLevel,
  brightnessLevelToDimOpacity,
  decideWebPlayerDragAxis,
  formatGesturePercent,
  installTouchLevelGestures,
  mapPlayerTouchVector,
} from '../../lib/client/player-gestures';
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
  const tagDisplaySource = readFileSync('lib/tag-display.ts', 'utf8');
  assert.match(watchPageSource, /const thumbnailUrl = absoluteMediaUrl\(anime\.cover\)/);
  assert.match(watchPageSource, /thumbnailUrl:\s*thumbnailUrls\.length > 0 \? thumbnailUrls : undefined/);
  assert.doesNotMatch(watchPageSource, /tagName=/);
  assert.match(watchPageSource, /href=\{`\/browse\?tag=\$\{tag\.id\}`\}/);
  assert.match(watchPageSource, /resolveWatchDisplayTags/);
  assert.match(tagDisplaySource, /new Set\(\['add',\s*'remove'\]\)/);
});

test('web touch gesture geometry maps left brightness, right volume, horizontal seek and +90deg autoOrientation', () => {
  const landscapeRect = { left: 0, top: 40, width: 800, height: 450 };

  // Small jitter below slop stays undecided.
  const tiny = mapPlayerTouchVector({
    startClientX: 120,
    startClientY: 240,
    clientX: 124,
    clientY: 235,
    rect: landscapeRect,
    isRotate: false,
  });
  assert.equal(
    decideWebPlayerDragAxis({
      visualStartX: tiny.visualStartX,
      visualWidth: tiny.visualWidth,
      dx: tiny.dx,
      dy: tiny.dy,
    }),
    'undecided',
  );

  // Left half vertical upward swipe -> brightness, raises level.
  const leftUp = mapPlayerTouchVector({
    startClientX: 150,
    startClientY: 300,
    clientX: 154,
    clientY: 160,
    rect: landscapeRect,
    isRotate: false,
  });
  assert.equal(
    decideWebPlayerDragAxis({
      visualStartX: leftUp.visualStartX,
      visualWidth: leftUp.visualWidth,
      dx: leftUp.dx,
      dy: leftUp.dy,
    }),
    'brightness',
  );
  assert.ok(adjustWebGestureLevel(0.5, leftUp.dy, leftUp.visualHeight) > 0.8);

  // Right half vertical downward swipe -> volume, lowers level.
  const rightDown = mapPlayerTouchVector({
    startClientX: 640,
    startClientY: 140,
    clientX: 636,
    clientY: 300,
    rect: landscapeRect,
    isRotate: false,
  });
  assert.equal(
    decideWebPlayerDragAxis({
      visualStartX: rightDown.visualStartX,
      visualWidth: rightDown.visualWidth,
      dx: rightDown.dx,
      dy: rightDown.dy,
    }),
    'volume',
  );
  assert.ok(adjustWebGestureLevel(0.7, rightDown.dy, rightDown.visualHeight) < 0.35);

  // Horizontal drag -> seek.
  const horiz = mapPlayerTouchVector({
    startClientX: 200,
    startClientY: 200,
    clientX: 340,
    clientY: 210,
    rect: landscapeRect,
    isRotate: false,
  });
  assert.equal(
    decideWebPlayerDragAxis({
      visualStartX: horiz.visualStartX,
      visualWidth: horiz.visualWidth,
      dx: horiz.dx,
      dy: horiz.dy,
    }),
    'seek',
  );

  // ArtPlayer autoOrientation (+90deg clockwise on a 390x844 portrait phone):
  // Top half of portrait phone is video left half (brightness); moving toward physical right (+clientX) is visual UP.
  const rotatedRect = { left: 0, top: 0, width: 390, height: 844 };
  const rotatedLeftUp = mapPlayerTouchVector({
    startClientX: 120,
    startClientY: 200,
    clientX: 260,
    clientY: 205,
    rect: rotatedRect,
    isRotate: true,
  });
  assert.equal(
    decideWebPlayerDragAxis({
      visualStartX: rotatedLeftUp.visualStartX,
      visualWidth: rotatedLeftUp.visualWidth,
      dx: rotatedLeftUp.dx,
      dy: rotatedLeftUp.dy,
    }),
    'brightness',
  );
  assert.ok(rotatedLeftUp.dy < 0);
  assert.ok(adjustWebGestureLevel(0.4, rotatedLeftUp.dy, rotatedLeftUp.visualHeight) > 0.75);

  const rotatedRightDown = mapPlayerTouchVector({
    startClientX: 280,
    startClientY: 660,
    clientX: 120,
    clientY: 655,
    rect: rotatedRect,
    isRotate: true,
  });
  assert.equal(
    decideWebPlayerDragAxis({
      visualStartX: rotatedRightDown.visualStartX,
      visualWidth: rotatedRightDown.visualWidth,
      dx: rotatedRightDown.dx,
      dy: rotatedRightDown.dy,
    }),
    'volume',
  );
  assert.ok(rotatedRightDown.dy > 0);
  assert.ok(adjustWebGestureLevel(0.8, rotatedRightDown.dy, rotatedRightDown.visualHeight) < 0.4);

  assert.equal(brightnessLevelToDimOpacity(1), 0);
  assert.equal(brightnessLevelToDimOpacity(0), 0.82);
  assert.equal(formatGesturePercent(0.646), '65%');
});

test('installTouchLevelGestures adjusts dimmer brightness on left drag, volume on right drag, and guards synthetic click', () => {
  const prevWin = (globalThis as { window?: unknown }).window;
  (globalThis as { window?: unknown }).window = {
    setTimeout: () => 1,
    clearTimeout: () => {},
  };

  try {
    type ListenerEntry = { fn: (ev: Record<string, unknown>) => void; capture: boolean };
    const listeners = new Map<string, ListenerEntry[]>();
    const playerEl = {
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 600, height: 300 }),
      addEventListener(type: string, fn: (ev: Record<string, unknown>) => void, opts?: { capture?: boolean }) {
        const list = listeners.get(type) ?? [];
        list.push({ fn, capture: Boolean(opts?.capture) });
        listeners.set(type, list);
      },
      removeEventListener(type: string, fn: (ev: Record<string, unknown>) => void) {
        listeners.set(
          type,
          (listeners.get(type) ?? []).filter((item) => item.fn !== fn),
        );
      },
    };
    const dispatch = (type: string, ev: Record<string, unknown>) => {
      for (const entry of listeners.get(type) ?? []) {
        entry.fn(ev);
      }
    };

    const dimmerNode = { style: { opacity: '0' } };
    const hudRoot = { style: { display: 'none' } };
    const hudIcon = { innerHTML: '' };
    const hudLabel = { textContent: '' };
    const hudFill = { style: { width: '100%' } };
    const hudValue = { textContent: '100%' };

    const videoEl = { volume: 0.5, muted: false };
    let blocked = false;
    const destroyCbs: Array<() => void> = [];
    const fakeArt = {
      isLock: false,
      isRotate: false,
      muted: false,
      get volume() {
        return videoEl.volume;
      },
      set volume(v: number) {
        videoEl.volume = v;
      },
      template: {
        $player: playerEl,
        $video: videoEl,
      },
      layers: {
        add(spec: { name: string; mounted?: (el: unknown) => void }) {
          if (spec.name === 'gesture-brightness-dimmer') {
            spec.mounted?.({
              querySelector: (sel: string) => (sel === '.art-gesture-dimmer' ? dimmerNode : null),
            });
          } else if (spec.name === 'gesture-level-hud') {
            spec.mounted?.({
              querySelector: (sel: string) => {
                if (sel === '.art-gesture-hud') return hudRoot;
                if (sel === '[data-hud-icon="1"]') return hudIcon;
                if (sel === '[data-hud-label="1"]') return hudLabel;
                if (sel === '[data-hud-fill="1"]') return hudFill;
                if (sel === '[data-hud-value="1"]') return hudValue;
                return null;
              },
            });
          }
        },
      },
      once(event: string, cb: () => void) {
        if (event === 'destroy') destroyCbs.push(cb);
      },
    } as unknown as Artplayer;

    installTouchLevelGestures(fakeArt, {
      accentColor: '#D36322',
      isBlocked: () => blocked,
    });

    // 1. Left-half drag downward lowers brightness from 100% and updates dimmer opacity + HUD.
    let prevented = false;
    let stopped = false;
    dispatch('touchstart', { touches: [{ clientX: 120, clientY: 80 }], target: {} });
    dispatch('touchmove', {
      touches: [{ clientX: 122, clientY: 95 }],
      cancelable: true,
      preventDefault: () => { prevented = true; },
      stopImmediatePropagation: () => { stopped = true; },
    });
    dispatch('touchmove', {
      touches: [{ clientX: 124, clientY: 210 }],
      cancelable: true,
      preventDefault: () => { prevented = true; },
      stopImmediatePropagation: () => { stopped = true; },
    });
    dispatch('touchend', { touches: [] });

    assert.equal(prevented, true);
    assert.equal(stopped, true);
    assert.equal(hudLabel.textContent, '亮度');
    assert.ok(Number(dimmerNode.style.opacity) > 0.3);

    // Immediate synthetic click after vertical gesture is suppressed so play/pause does not misfire.
    let clickStopped = false;
    dispatch('click', {
      preventDefault: () => {},
      stopImmediatePropagation: () => { clickStopped = true; },
    });
    assert.equal(clickStopped, true);

    // 2. Right-half drag upward raises volume above initial 50%.
    dispatch('touchstart', { touches: [{ clientX: 480, clientY: 220 }], target: {} });
    dispatch('touchmove', {
      touches: [{ clientX: 480, clientY: 205 }],
      cancelable: true,
      preventDefault: () => {},
      stopImmediatePropagation: () => {},
    });
    dispatch('touchmove', {
      touches: [{ clientX: 482, clientY: 110 }],
      cancelable: true,
      preventDefault: () => {},
      stopImmediatePropagation: () => {},
    });
    dispatch('touchend', { touches: [] });

    assert.equal(hudLabel.textContent, '音量');
    assert.ok(videoEl.volume > 0.8);

    // 3. Blocked (e.g. pre-roll / VAST active) ignores vertical drags.
    const prevVolume = videoEl.volume;
    blocked = true;
    dispatch('touchstart', { touches: [{ clientX: 480, clientY: 100 }], target: {} });
    dispatch('touchmove', {
      touches: [{ clientX: 480, clientY: 260 }],
      cancelable: true,
      preventDefault: () => {},
      stopImmediatePropagation: () => {},
    });
    assert.equal(videoEl.volume, prevVolume);

    for (const cb of destroyCbs) cb();
  } finally {
    (globalThis as { window?: unknown }).window = prevWin;
  }
});
