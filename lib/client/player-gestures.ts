import type Artplayer from 'artplayer';

export type WebPlayerDragAxis = 'undecided' | 'seek' | 'brightness' | 'volume';

export const WEB_GESTURE_DECISION_SLOP_PX = 10;
export const WEB_GESTURE_LEVEL_SENSITIVITY = 1.15;
export const WEB_MAX_BRIGHTNESS_DIM_OPACITY = 0.82;
export const WEB_HUD_AUTO_HIDE_MS = 850;
export const WEB_SYNTHETIC_CLICK_GUARD_MS = 280;

export type PlayerViewportRect = Readonly<{
  left: number;
  top: number;
  width: number;
  height: number;
}>;

export type MappedTouchVector = Readonly<{
  visualStartX: number;
  visualStartY: number;
  visualWidth: number;
  visualHeight: number;
  /** Positive = rightward along the video frame. */
  dx: number;
  /** Negative = upward toward the top of the video frame (increases brightness/volume). */
  dy: number;
}>;

export function clampUnitLevel(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.min(1, Math.max(0, value));
}

/**
 * Map physical touch coordinates into the video's visual coordinate frame.
 * When ArtPlayer's `autoOrientation` rotates `$player` +90deg clockwise on a portrait screen
 * (`isRotate === true`), the video's left-to-right axis runs along physical top-to-bottom (`Y`),
 * and dragging upward toward the top of the video moves toward physical right (`+clientX`).
 */
export function mapPlayerTouchVector(input: {
  startClientX: number;
  startClientY: number;
  clientX: number;
  clientY: number;
  rect: PlayerViewportRect;
  isRotate: boolean;
}): MappedTouchVector {
  const { startClientX, startClientY, clientX, clientY, rect, isRotate } = input;
  if (isRotate) {
    return {
      visualStartX: startClientY - rect.top,
      visualStartY: rect.left + rect.width - startClientX,
      visualWidth: Math.max(1, rect.height),
      visualHeight: Math.max(1, rect.width),
      dx: clientY - startClientY,
      dy: startClientX - clientX,
    };
  }
  return {
    visualStartX: startClientX - rect.left,
    visualStartY: startClientY - rect.top,
    visualWidth: Math.max(1, rect.width),
    visualHeight: Math.max(1, rect.height),
    dx: clientX - startClientX,
    dy: clientY - startClientY,
  };
}

export function decideWebPlayerDragAxis(input: {
  visualStartX: number;
  visualWidth: number;
  dx: number;
  dy: number;
  slopPx?: number;
}): WebPlayerDragAxis {
  const slop = input.slopPx ?? WEB_GESTURE_DECISION_SLOP_PX;
  if (Math.hypot(input.dx, input.dy) < slop) {
    return 'undecided';
  }
  if (Math.abs(input.dx) >= Math.abs(input.dy)) {
    return 'seek';
  }
  return input.visualWidth > 0 && input.visualStartX < input.visualWidth / 2
    ? 'brightness'
    : 'volume';
}

/**
 * Compute updated 0..1 level from the gesture origin level and accumulated visual vertical delta.
 * Dragging up (`dy < 0`) raises the level; dragging down (`dy > 0`) lowers it.
 */
export function adjustWebGestureLevel(
  originLevel: number,
  accumulatedDy: number,
  visualHeight: number,
  sensitivity = WEB_GESTURE_LEVEL_SENSITIVITY,
): number {
  const safeOrigin = clampUnitLevel(originLevel);
  if (!Number.isFinite(accumulatedDy) || !Number.isFinite(visualHeight) || visualHeight <= 0) {
    return safeOrigin;
  }
  const delta = (-accumulatedDy / visualHeight) * sensitivity;
  return clampUnitLevel(safeOrigin + delta);
}

/**
 * Convert a 0..1 brightness level (`1` = full original video brightness, `0` = maximum night dim)
 * into a black scrim opacity. Avoiding CSS `filter: brightness()` on `<video>` keeps hardware
 * video overlay compositing intact on mobile Safari and Chrome.
 */
export function brightnessLevelToDimOpacity(
  brightnessLevel: number,
  maxDimOpacity = WEB_MAX_BRIGHTNESS_DIM_OPACITY,
): number {
  const clamped = clampUnitLevel(brightnessLevel);
  const cap = Math.min(0.95, Math.max(0, maxDimOpacity));
  return Number(((1 - clamped) * cap).toFixed(4));
}

export function formatGesturePercent(level: number): string {
  return `${Math.round(clampUnitLevel(level) * 100)}%`;
}

const BRIGHTNESS_SVG =
  '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></svg>';

const VOLUME_HIGH_SVG =
  '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg>';

const VOLUME_MUTE_SVG =
  '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/></svg>';

function isInteractiveOverlayTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || typeof el.closest !== 'function') return false;
  return Boolean(
    el.closest(
      '.art-bottom, .art-controls, .art-progress, .art-settings, .art-contextmenus, .art-lock, .art-pause-ad, .vast-ad, .art-ads',
    ),
  );
}

/**
 * Install mobile/tablet touch vertical drag gestures on ArtPlayer:
 * - Left half vertical drag -> video brightness (`0%..100%`) via lightweight dimming layer
 * - Right half vertical drag -> playback volume (`0%..100%`, with iOS hardware-volume fallback)
 * - Horizontal drag continues through ArtPlayer's built-in timeline seek.
 */
export function installTouchLevelGestures(
  art: Artplayer,
  options: {
    accentColor?: string;
    isBlocked?: () => boolean;
  } = {},
): () => void {
  const playerEl = art.template?.$player as HTMLElement | undefined;
  const videoEl = art.template?.$video as HTMLVideoElement | undefined;
  if (!playerEl || !videoEl) return () => {};

  const accent = options.accentColor || '#E53935';
  let brightnessLevel = 1;
  let dimmerEl: HTMLElement | null = null;
  let hudRootEl: HTMLElement | null = null;
  let hudIconEl: HTMLElement | null = null;
  let hudLabelEl: HTMLElement | null = null;
  let hudFillEl: HTMLElement | null = null;
  let hudValueEl: HTMLElement | null = null;
  let hudHideTimer: number | null = null;
  let suppressClickUntil = 0;

  art.layers.add({
    name: 'gesture-brightness-dimmer',
    html: '<div class="art-gesture-dimmer" style="position:absolute;inset:0;background:#000;opacity:0;pointer-events:none;transition:opacity 60ms linear"></div>',
    style: {
      position: 'absolute',
      inset: '0',
      pointerEvents: 'none',
      zIndex: '11',
    },
    mounted(el: HTMLElement) {
      dimmerEl = el.querySelector('.art-gesture-dimmer') as HTMLElement | null;
    },
  });

  art.layers.add({
    name: 'gesture-level-hud',
    html: `<div class="art-gesture-hud" role="status" aria-live="polite" style="display:none;align-items:center;gap:10px;padding:10px 16px;border-radius:14px;background:rgba(12,13,18,0.82);backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px);color:#f6f4ef;font-size:13px;font-weight:600;line-height:1;box-shadow:0 8px 24px rgba(0,0,0,0.38);pointer-events:none;user-select:none"><span data-hud-icon="1" style="display:inline-flex;align-items:center;justify-content:center;color:#f6f4ef"></span><span data-hud-label="1" style="white-space:nowrap;font-size:12px;opacity:0.9"></span><span style="position:relative;width:88px;height:4px;border-radius:999px;background:rgba(255,255,255,0.22);overflow:hidden"><span data-hud-fill="1" style="position:absolute;left:0;top:0;bottom:0;width:100%;border-radius:999px;background:${accent}"></span></span><span data-hud-value="1" style="min-width:36px;text-align:right;font-variant-numeric:tabular-nums">100%</span></div>`,
    style: {
      position: 'absolute',
      inset: '0',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      pointerEvents: 'none',
      zIndex: '55',
    },
    mounted(el: HTMLElement) {
      hudRootEl = el.querySelector('.art-gesture-hud') as HTMLElement | null;
      hudIconEl = el.querySelector('[data-hud-icon="1"]') as HTMLElement | null;
      hudLabelEl = el.querySelector('[data-hud-label="1"]') as HTMLElement | null;
      hudFillEl = el.querySelector('[data-hud-fill="1"]') as HTMLElement | null;
      hudValueEl = el.querySelector('[data-hud-value="1"]') as HTMLElement | null;
    },
  });

  const clearHudTimer = () => {
    if (hudHideTimer !== null) {
      window.clearTimeout(hudHideTimer);
      hudHideTimer = null;
    }
  };

  const showHud = (kind: 'brightness' | 'volume', level: number, customValue?: string) => {
    if (!hudRootEl || !hudIconEl || !hudLabelEl || !hudFillEl || !hudValueEl) return;
    const clamped = clampUnitLevel(level);
    const pct = formatGesturePercent(clamped);
    hudIconEl.innerHTML =
      kind === 'brightness'
        ? BRIGHTNESS_SVG
        : clamped <= 0.005
          ? VOLUME_MUTE_SVG
          : VOLUME_HIGH_SVG;
    hudLabelEl.textContent = kind === 'brightness' ? '亮度' : '音量';
    hudFillEl.style.width = pct;
    hudValueEl.textContent = customValue ?? pct;
    hudRootEl.style.display = 'inline-flex';
    clearHudTimer();
    hudHideTimer = window.setTimeout(() => {
      hudHideTimer = null;
      if (hudRootEl) hudRootEl.style.display = 'none';
    }, WEB_HUD_AUTO_HIDE_MS);
  };

  let activeTouch = false;
  let axis: WebPlayerDragAxis = 'undecided';
  let startClientX = 0;
  let startClientY = 0;
  let lockAnchorDy = 0;
  let originLevel = 1;
  let startRect: PlayerViewportRect = { left: 0, top: 0, width: 1, height: 1 };
  let startRotated = false;

  const readCurrentVolume = (): number => {
    if (art.muted || videoEl.muted) return 0;
    const raw = typeof art.volume === 'number' ? art.volume : videoEl.volume;
    return clampUnitLevel(raw);
  };

  const resetTouchState = () => {
    activeTouch = false;
    axis = 'undecided';
    lockAnchorDy = 0;
  };

  const onTouchStart = (event: TouchEvent) => {
    if (event.touches.length !== 1) {
      resetTouchState();
      return;
    }
    if (art.isLock || options.isBlocked?.() || isInteractiveOverlayTarget(event.target)) {
      resetTouchState();
      return;
    }
    const rect = playerEl.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      resetTouchState();
      return;
    }
    const touch = event.touches[0];
    activeTouch = true;
    axis = 'undecided';
    startClientX = touch.clientX;
    startClientY = touch.clientY;
    lockAnchorDy = 0;
    startRect = {
      left: rect.left,
      top: rect.top,
      width: rect.width,
      height: rect.height,
    };
    startRotated = Boolean(art.isRotate);
  };

  const onTouchMove = (event: TouchEvent) => {
    if (!activeTouch || event.touches.length !== 1) return;
    if (art.isLock || options.isBlocked?.()) {
      resetTouchState();
      return;
    }

    const touch = event.touches[0];
    const mapped = mapPlayerTouchVector({
      startClientX,
      startClientY,
      clientX: touch.clientX,
      clientY: touch.clientY,
      rect: startRect,
      isRotate: startRotated,
    });

    if (axis === 'undecided') {
      const decided = decideWebPlayerDragAxis({
        visualStartX: mapped.visualStartX,
        visualWidth: mapped.visualWidth,
        dx: mapped.dx,
        dy: mapped.dy,
      });
      if (decided === 'undecided') return;
      axis = decided;
      if (axis === 'seek') {
        // Let ArtPlayer's native horizontal timeline seek take over cleanly.
        return;
      }
      lockAnchorDy = mapped.dy;
      originLevel = axis === 'brightness' ? brightnessLevel : readCurrentVolume();
    }

    if (axis === 'seek') return;

    if (event.cancelable) {
      event.preventDefault();
    }
    event.stopImmediatePropagation();

    const effectiveDy = mapped.dy - lockAnchorDy;
    const nextLevel = adjustWebGestureLevel(originLevel, effectiveDy, mapped.visualHeight);

    if (axis === 'brightness') {
      brightnessLevel = nextLevel;
      if (dimmerEl) {
        dimmerEl.style.opacity = String(brightnessLevelToDimOpacity(nextLevel));
      }
      showHud('brightness', nextLevel);
      return;
    }

    // Right half: volume control (`0..1`), with graceful mute/unmute fallback on iOS Safari
    // where `HTMLVideoElement.volume` is locked to hardware buttons.
    const shouldMute = nextLevel <= 0.005;
    try {
      art.muted = shouldMute;
      if (!shouldMute) {
        art.volume = nextLevel;
      }
    } catch {
      /* ignore read-only media volume errors */
    }
    const readOnlyHardwareVolume =
      !shouldMute
      && nextLevel < 0.92
      && Math.abs((videoEl.volume ?? 1) - 1) < 0.001
      && Math.abs((videoEl.volume ?? 1) - nextLevel) > 0.08;
    if (readOnlyHardwareVolume) {
      const iosMute = nextLevel <= 0.15;
      try {
        art.muted = iosMute;
      } catch {
        /* ignore */
      }
      showHud('volume', iosMute ? 0 : 1, iosMute ? '静音' : '开启');
    } else {
      showHud('volume', shouldMute ? 0 : nextLevel);
    }
  };

  const onTouchEndOrCancel = () => {
    if (activeTouch && (axis === 'brightness' || axis === 'volume')) {
      suppressClickUntil = Date.now() + WEB_SYNTHETIC_CLICK_GUARD_MS;
    }
    resetTouchState();
  };

  const onClickCapture = (event: MouseEvent) => {
    if (suppressClickUntil > Date.now()) {
      suppressClickUntil = 0;
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  };

  playerEl.addEventListener('touchstart', onTouchStart, { passive: true, capture: true });
  playerEl.addEventListener('touchmove', onTouchMove, { passive: false, capture: true });
  playerEl.addEventListener('touchend', onTouchEndOrCancel, { passive: true, capture: true });
  playerEl.addEventListener('touchcancel', onTouchEndOrCancel, { passive: true, capture: true });
  playerEl.addEventListener('click', onClickCapture, { capture: true });

  const cleanup = () => {
    clearHudTimer();
    playerEl.removeEventListener('touchstart', onTouchStart, { capture: true });
    playerEl.removeEventListener('touchmove', onTouchMove, { capture: true });
    playerEl.removeEventListener('touchend', onTouchEndOrCancel, { capture: true });
    playerEl.removeEventListener('touchcancel', onTouchEndOrCancel, { capture: true });
    playerEl.removeEventListener('click', onClickCapture, { capture: true });
  };

  art.once('destroy', cleanup);
  return cleanup;
}
