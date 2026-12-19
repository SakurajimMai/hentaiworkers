import type Artplayer from 'artplayer';
import { isVastUrl } from '../vast-url';
import type { ClientPlayerConfig } from './player-config';

export function installVast(player: Artplayer, config: ClientPlayerConfig, legacyActive: () => boolean) {
  const { preRollAd: pre, pauseAd: pause } = config;
  let pending = pre.enabled && isVastUrl(pre.videoUrl);
  const onPause = pause.enabled && isVastUrl(pause.videoUrl);
  if (!pending && !onPause) return () => false;
  let active: AbortController | undefined;
  let played = false;

  async function show(before: boolean) {
    const controller = new AbortController();
    active = controller;
    const { signal } = controller;
    const slot = before ? pre : pause;
    const box = document.createElement('div');
    box.className = 'vast-ad';
    box.style.cssText = 'position:absolute;inset:0;z-index:100;display:grid;place-items:center;background:#000b;color:white;cursor:auto';
    box.onclick = e => e.stopPropagation();
    const close = document.createElement('button');
    close.type = 'button';
    close.style.cssText = 'position:absolute;right:8px;top:8px;background:#111d;color:white;border-radius:6px;padding:8px;z-index:1';
    close.textContent = before ? '跳过广告' : '关闭广告';
    box.append(close);
    const finish = () => {
      if (signal.aborted) return;
      controller.abort();
      if (before && !player.isDestroy) void player.video.play().catch(() => { player.mask.show = true; });
    };
    let timer = window.setTimeout(finish, 5500);
    signal.onabort = () => {
      active = undefined;
      clearTimeout(timer);
      box.remove();
    };
    if (before) {
      player.video.pause();
      box.append('广告加载中…');
      close.onclick = finish;
      player.template.$player.append(box);
    }
    try {
      const { VASTClient, VASTTracker } = await import('@dailymotion/vast-client');
      if (signal.aborted) return;
      const client = new VASTClient();
      const response = await client.get(slot.videoUrl, { timeout: 3000, wrapperLimit: 4, withCredentials: false });
      if (signal.aborted) return;
      for (const ad of response.ads) {
        for (const creative of ad.creatives) {
          const video = document.createElement('video');
          const file = creative.mediaFiles?.find((f: {mimeType: string; fileURL: string; apiFramework?: string}) =>
            !f.apiFramework && /^https:\/\//i.test(f.fileURL) && f.mimeType && video.canPlayType(f.mimeType));
          const image = creative.variations?.find((v: {type: string; staticResource: string}) =>
            /^image\/(jpeg|png|webp|gif)$/i.test(v.type) && /^https:\/\//i.test(v.staticResource));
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
            if (before) tracker.skip();
            else tracker.close();
            finish();
          };
          const visible = () => {
            if (signal.aborted) return;
            if (!before) player.template.$player.append(box);
            clearTimeout(timer);
            if (before) timer = window.setTimeout(finish, Math.max(1, pre.totalDuration) * 1000);
            tracker.trackImpression();
          };
          if (file) {
            close.disabled = before && (creative.skipDelay ?? pre.playDuration) > 0;
            video.muted = slot.muted;
            video.playsInline = true;
            video.addEventListener('playing', visible, { once: true, signal });
            video.ontimeupdate = () => {
              if (signal.aborted) return;
              tracker.setProgress(video.currentTime);
              if (before) close.disabled = video.currentTime < (creative.skipDelay ?? pre.playDuration);
            };
            video.onended = () => { tracker.complete(); finish(); };
            signal.addEventListener('abort', () => {
              video.pause();
              video.removeAttribute('src');
              video.load();
            });
            video.src = file.fileURL;
            await video.play();
          } else {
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

  player.on('video:play', () => {
    active?.abort();
    if (pending) {
      pending = false;
      void show(true);
    }
  });
  player.on('video:playing', () => { if (!active) played = true; });
  player.on('video:pause', () => {
    if (onPause && played && !active && !legacyActive() && !player.video.ended && !player.video.seeking) {
      played = false;
      void show(false);
    }
  });
  player.on('destroy', () => active?.abort());
  return () => Boolean(active);
}
