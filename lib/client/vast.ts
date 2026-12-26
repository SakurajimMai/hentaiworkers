import type Artplayer from 'artplayer';
import { isVastUrl } from '../vast-url';
import {
  PAUSE_AD_SEEK_GRACE_MS,
  shouldShowPauseAdOnPause,
} from './player-ads';
import type { ClientPlayerConfig } from './player-config';

export type VastSkipState = Readonly<{
  hidden: boolean;
  disabled: boolean;
  label: string;
}>;

export function resolveVastSkipState(options: {
  before: boolean;
  creativeSkipDelay: number | null | undefined;
  fallbackPlayDuration: number;
  currentTime: number;
}): VastSkipState {
  if (!options.before) {
    return {
      hidden: false,
      disabled: false,
      label: '关闭广告',
    };
  }
  if (options.creativeSkipDelay === -1) {
    return {
      hidden: true,
      disabled: true,
      label: '',
    };
  }
  const delay = Math.max(
    0,
    Number(options.creativeSkipDelay ?? options.fallbackPlayDuration) || 0,
  );
  const current = Math.max(0, Number(options.currentTime) || 0);
  const remaining = Math.ceil(delay - current);
  if (remaining > 0) {
    return {
      hidden: false,
      disabled: true,
      label: `${remaining} 秒后可跳过`,
    };
  }
  return {
    hidden: false,
    disabled: false,
    label: '跳过广告',
  };
}

export function applyVastSkipButtonState(
  button: HTMLButtonElement,
  state: VastSkipState,
): void {
  button.hidden = state.hidden;
  button.disabled = state.disabled;
  button.textContent = state.label;
  button.style.display = state.hidden ? 'none' : '';
  button.style.opacity = state.disabled ? '0.55' : '1';
  button.style.cursor = state.disabled ? 'not-allowed' : 'pointer';
}

export function installVast(
  player: Artplayer,
  config: ClientPlayerConfig,
  legacyActive: () => boolean,
) {
  const { preRollAd: pre, pauseAd: pause } = config;
  let pending = pre.enabled && isVastUrl(pre.videoUrl);
  const onPause = pause.enabled && isVastUrl(pause.videoUrl);
  if (!pending && !onPause) return () => false;
  let active: AbortController | undefined;
  let activeIsPreRoll = false;
  let played = false;
  let lastSeekActivityAt = 0;

  const hidePlayerChromeForAd = () => {
    if (player.loading) player.loading.show = false;
    if (player.mask) player.mask.show = false;
    if (player.controls) player.controls.show = false;
  };

  async function show(before: boolean) {
    const controller = new AbortController();
    active = controller;
    activeIsPreRoll = before;
    const { signal } = controller;
    const slot = before ? pre : pause;
    const box = document.createElement('div');
    box.className = 'vast-ad';
    box.dataset.vastSlot = before ? 'preroll' : 'pause';
    box.style.cssText = 'position:absolute;inset:0;z-index:100;display:grid;place-items:center;background:#000b;color:white;cursor:auto';
    box.onclick = (e) => e.stopPropagation();
    const close = document.createElement('button');
    close.type = 'button';
    close.style.cssText = 'position:absolute;right:8px;top:8px;background:#111d;color:white;border-radius:6px;padding:8px;z-index:1;cursor:pointer';
    close.textContent = before ? '跳过广告' : '关闭广告';
    box.append(close);
    const finish = () => {
      if (signal.aborted) return;
      controller.abort();
      if (before && !player.isDestroy) {
        void player.video.play().catch(() => {
          if (player.mask) player.mask.show = true;
          if (player.controls) player.controls.show = true;
        });
      }
    };
    let timer = window.setTimeout(finish, 5500);
    signal.onabort = () => {
      active = undefined;
      activeIsPreRoll = false;
      clearTimeout(timer);
      box.remove();
    };
    if (before) {
      player.video.pause();
      hidePlayerChromeForAd();
      box.append('广告加载中…');
      close.onclick = () => {
        if (close.disabled || close.hidden) return;
        finish();
      };
      player.template.$player.append(box);
    }
    try {
      const { VASTClient, VASTTracker } = await import('@dailymotion/vast-client');
      if (signal.aborted) return;
      const client = new VASTClient();
      const response = await client.get(slot.videoUrl, {
        timeout: 3000,
        wrapperLimit: 4,
        withCredentials: false,
      });
      if (signal.aborted) return;
      for (const ad of response.ads) {
        for (const creative of ad.creatives) {
          const video = document.createElement('video');
          const file = creative.mediaFiles?.find(
            (f: { mimeType: string; fileURL: string; apiFramework?: string }) =>
              !f.apiFramework
              && /^https:\/\//i.test(f.fileURL)
              && f.mimeType
              && video.canPlayType(f.mimeType),
          );
          const image = creative.variations?.find(
            (v: { type: string; staticResource: string }) =>
              /^image\/(jpeg|png|webp|gif)$/i.test(v.type)
              && /^https:\/\//i.test(v.staticResource),
          );
          if (!file && !image) continue;
          const tracker = new VASTTracker(client, ad, creative, image, slot.muted);
          const media = file ? video : new Image();
          media.style.cssText = 'max-width:100%;max-height:100%;object-fit:contain;cursor:pointer;grid-area:1/1';
          box.style.gridTemplate = 'minmax(0,1fr) / minmax(0,1fr)';
          box.replaceChildren(close, media);
          tracker.on('clickthrough', (url: string) => {
            if (/^https?:\/\//i.test(url)) window.open(url, '_blank', 'noopener,noreferrer');
          });
          media.onclick = () => tracker.click();
          media.onerror = finish;
          close.onclick = () => {
            if (close.disabled || close.hidden) return;
            if (before) tracker.skip();
            else tracker.close();
            finish();
          };
          const visible = () => {
            if (signal.aborted) return;
            if (!before) player.template.$player.append(box);
            else hidePlayerChromeForAd();
            clearTimeout(timer);
            if (before) {
              const nonSkippableDuration =
                creative.skipDelay === -1 && Number(creative.duration) > 0
                  ? Math.min(180, Math.ceil(Number(creative.duration)))
                  : 0;
              timer = window.setTimeout(
                finish,
                Math.max(1, pre.totalDuration, nonSkippableDuration) * 1000,
              );
            }
            tracker.trackImpression();
          };
          if (file) {
            applyVastSkipButtonState(
              close,
              resolveVastSkipState({
                before,
                creativeSkipDelay: creative.skipDelay,
                fallbackPlayDuration: pre.playDuration,
                currentTime: 0,
              }),
            );
            video.muted = slot.muted;
            video.playsInline = true;
            video.addEventListener('playing', visible, { once: true, signal });
            video.ontimeupdate = () => {
              if (signal.aborted) return;
              tracker.setProgress(video.currentTime);
              if (before) {
                applyVastSkipButtonState(
                  close,
                  resolveVastSkipState({
                    before,
                    creativeSkipDelay: creative.skipDelay,
                    fallbackPlayDuration: pre.playDuration,
                    currentTime: video.currentTime,
                  }),
                );
              }
            };
            video.onended = () => {
              tracker.complete();
              finish();
            };
            signal.addEventListener('abort', () => {
              video.pause();
              video.removeAttribute('src');
              video.load();
            });
            video.src = file.fileURL;
            await video.play();
          } else {
            applyVastSkipButtonState(close, {
              hidden: false,
              disabled: false,
              label: before ? '跳过广告' : '关闭广告',
            });
            media.onload = visible;
            media.src = image.staticResource;
          }
          return;
        }
      }
      finish();
    } catch {
      finish();
    }
  }

  const markSeekActivity = () => {
    lastSeekActivityAt = Date.now();
    if (active && !activeIsPreRoll) {
      active.abort();
    }
  };

  const mainVideo = player.video as HTMLVideoElement | undefined;
  mainVideo?.addEventListener?.('seeking', markSeekActivity);
  mainVideo?.addEventListener?.('seeked', markSeekActivity);
  player.on('seek', markSeekActivity);
  player.on('video:seeking', markSeekActivity);
  player.on('video:seeked', markSeekActivity);

  player.on('video:play', () => {
    active?.abort();
    if (pending) {
      pending = false;
      void show(true);
    }
  });
  player.on('video:playing', () => {
    if (!active) played = true;
  });
  player.on('video:pause', () => {
    if (!onPause || !played || active || player.video?.ended) return;
    const msSinceSeek = lastSeekActivityAt > 0 ? Date.now() - lastSeekActivityAt : null;
    const adsEl = (player.template as { $ads?: HTMLElement } | undefined)?.$ads;
    const preRollDomVisible = Boolean(adsEl && adsEl.style.display !== 'none');
    if (
      !shouldShowPauseAdOnPause({
        preRollActive: legacyActive(),
        preRollDomVisible,
        currentTime: Number(player.currentTime ?? player.video?.currentTime) || 0,
        duration: Number(player.duration ?? player.video?.duration) || 0,
        seeking: Boolean(player.video?.seeking),
        msSinceSeekActivity: msSinceSeek,
        seekGraceMs: PAUSE_AD_SEEK_GRACE_MS,
      })
    ) {
      return;
    }
    played = false;
    void show(false);
  });
  player.on('destroy', () => {
    active?.abort();
    mainVideo?.removeEventListener?.('seeking', markSeekActivity);
    mainVideo?.removeEventListener?.('seeked', markSeekActivity);
  });
  return () => Boolean(active);
}
