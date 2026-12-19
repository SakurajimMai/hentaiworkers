import type { PublicAdsConfig as ApiPublicAdsConfig } from '@/lib/public-api-types';
import { isVastUrl } from '@/lib/vast-url';
import { withSmartlinkFallback } from './ads-settings-form';
import type { PublicAdsConfig } from './settings';

// Android expects a playable media URL and cannot consume VAST XML.
function mobileAd<T extends PublicAdsConfig['player']['pauseAd']>(slot: T, smartlink: string) {
  return {
    ...slot,
    ...(isVastUrl(slot.videoUrl) && { enabled: false, videoUrl: '' }),
    clickUrl: slot.clickUrl.trim() || smartlink,
  };
}

export function toPublicApiAdsConfig(ads: PublicAdsConfig): ApiPublicAdsConfig {
  const smartlink = ads.smartlinkUrl.trim();
  return {
    feedSlots: withSmartlinkFallback(ads.feedSlots, smartlink),
    reader: ads.reader,
    player: {
      preRollAd: mobileAd(ads.player.preRollAd, smartlink),
      pauseAd: mobileAd(ads.player.pauseAd, smartlink),
    },
    banners: {
      home: { ...ads.banners.home },
      watch: { ...ads.banners.watch },
      manga: { ...ads.banners.manga },
    },
    smartlinkUrl: smartlink,
  };
}
