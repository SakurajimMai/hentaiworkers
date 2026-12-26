import assert from 'node:assert/strict';
import test from 'node:test';
import { GET } from '../../app/ads/html/[...slot]/route';
import { resolveBannerAdVariantDimensions } from '../../components/banner-ad';
import { sanitizeFeedAdHref } from '../../components/feed-ad-card';
import {
  shouldLoadGlobalAdScripts,
  syncGlobalAdHostsVisibility,
} from '../../lib/client/global-ad-scripts';
import type { PublicReaderAdSlot } from '../../lib/public-api-types';
import { PUBLIC_READ_CACHE_CONTROL } from '../../lib/server/shared/stale-read-cache';
import {
  parseSystemSettings,
  toPublicAdsConfig,
} from '../../lib/server/system/domain/settings';
import { buildPublicHtmlAdDocument } from '../../lib/server/system/domain/html-ad-slot-document';
import { toPublicApiAdsConfig } from '../../lib/server/system/domain/public-api-ads';
import {
  setSystemSettingsServiceForTests,
  type SystemSettingsService,
} from '../../lib/server/system';

test('/ads/html/[...slot] caches public ads config, sets PUBLIC_READ_CACHE_CONTROL on 200, no-store on 404, and X-Robots-Tag without CSP sandbox', async () => {
  let loadCount = 0;
  const pub = toPublicAdsConfig(
    parseSystemSettings({
      ads: {
        banners: {
          home: {
            enabled: true,
            desktopHtml: '<div id="home-banner">Banner</div>',
          },
        },
        feedSlots: [
          {
            enabled: true,
            name: 'Feed 1',
            interval: 5,
            href: 'https://sponsor.example/offer',
            html: '<img src="https://cdn.example/card.jpg" width="300" height="250" alt="">',
          },
        ],
      },
    }),
  );

  setSystemSettingsServiceForTests({
    getPublicAdsConfig: async () => {
      loadCount += 1;
      return pub;
    },
  } as unknown as SystemSettingsService);

  try {
    const okRes = await GET(
      new Request('https://www.ixacg.de/ads/html/feed/0?mid=test1'),
      { params: Promise.resolve({ slot: ['feed', '0'] }) },
    );
    assert.equal(okRes.status, 200);
    assert.equal(okRes.headers.get('Cache-Control'), PUBLIC_READ_CACHE_CONTROL);
    assert.equal(okRes.headers.get('X-Robots-Tag'), 'noindex, nofollow');
    const csp = okRes.headers.get('Content-Security-Policy') ?? '';
    assert.equal(csp, "frame-ancestors 'self'");
    assert.doesNotMatch(csp, /sandbox/i);
    const body = await okRes.text();
    assert.match(body, /"clickUrl":"https:\/\/sponsor\.example\/offer"/);

    const cachedRes = await GET(
      new Request('https://www.ixacg.de/ads/html/banner/home-desktop?mid=test2'),
      { params: Promise.resolve({ slot: ['banner', 'home-desktop'] }) },
    );
    assert.equal(cachedRes.status, 200);
    assert.equal(loadCount, 1, 'second request within fresh TTL must hit StaleReadCache');

    const missRes = await GET(
      new Request('https://www.ixacg.de/ads/html/feed/9?mid=test3'),
      { params: Promise.resolve({ slot: ['feed', '9'] }) },
    );
    assert.equal(missRes.status, 404);
    assert.equal(missRes.headers.get('Cache-Control'), 'no-store');
    assert.equal(missRes.headers.get('X-Robots-Tag'), 'noindex, nofollow');
  } finally {
    setSystemSettingsServiceForTests(undefined);
  }
});

test('buildPublicHtmlAdDocument forwards configured feed slot href as clickUrl for both sized and fluid documents', () => {
  const ads = toPublicAdsConfig(
    parseSystemSettings({
      ads: {
        feedSlots: [
          {
            enabled: true,
            name: 'Clickable HTML Card',
            interval: 4,
            href: '  https://advertiser.example/landing  ',
            html: '<div style="width:300px;height:250px">Ad</div>',
            width: 300,
            height: 250,
          },
        ],
      },
    }),
  );

  const sized = buildPublicHtmlAdDocument(ads, ['feed', '0'], 'm1');
  assert.ok(sized);
  assert.match(sized, /"clickUrl":"https:\/\/advertiser\.example\/landing"/);

  const fluid = buildPublicHtmlAdDocument(ads, ['feed', '0'], 'm2', { fluid: true });
  assert.ok(fluid);
  assert.match(fluid, /"clickUrl":"https:\/\/advertiser\.example\/landing"/);
  assert.match(fluid, /"fill":true/);

  assert.equal(sanitizeFeedAdHref(' https://advertiser.example/go '), 'https://advertiser.example/go');
  assert.equal(sanitizeFeedAdHref('/promo/1'), '/promo/1');
  assert.equal(sanitizeFeedAdHref('//evil.example'), '');
  assert.equal(sanitizeFeedAdHref('javascript:alert(1)'), '');
});

test('resolveBannerAdVariantDimensions reserves matching PublicBannerAd dimensions and fallback minHeights', () => {
  const explicit = resolveBannerAdVariantDimensions({
    desktopHtml: '<div>desktop</div>',
    desktopWidth: 728,
    desktopHeight: 90,
    mobileHtml: '<div>mobile</div>',
    mobileWidth: 300,
    mobileHeight: 250,
  });
  assert.equal(explicit.hasCreative, true);
  assert.deepEqual(explicit.desktop, {
    html: '<div>desktop</div>',
    width: 728,
    height: 90,
    minHeight: 90,
  });
  assert.deepEqual(explicit.mobile, {
    html: '<div>mobile</div>',
    width: 300,
    height: 250,
    minHeight: 250,
  });

  // Single-variant fallback inherits dimensions and HTML cleanly.
  const singleMobile = resolveBannerAdVariantDimensions({
    desktopHtml: '',
    mobileHtml: '<iframe width="320" height="100" src="https://ads.example/m"></iframe>',
  });
  assert.equal(singleMobile.desktop.width, 320);
  assert.equal(singleMobile.desktop.height, 100);
  assert.equal(singleMobile.desktop.minHeight, 100);
  assert.equal(singleMobile.mobile.minHeight, 100);

  // Fluid/unsized creatives reserve 90px on desktop and 50px on mobile (matching CSS defaults).
  const fluid = resolveBannerAdVariantDimensions({
    desktopHtml: '<div class="fluid-banner">Ad</div>',
    mobileHtml: '<div class="fluid-banner-m">Ad</div>',
  });
  assert.equal(fluid.desktop.width, 0);
  assert.equal(fluid.desktop.minHeight, 90);
  assert.equal(fluid.mobile.width, 0);
  assert.equal(fluid.mobile.minHeight, 50);
});

test('GlobalAdScripts excludes /account and toggles host hidden state on SPA transitions', () => {
  assert.equal(shouldLoadGlobalAdScripts('/account'), false);
  assert.equal(shouldLoadGlobalAdScripts('/account/security'), false);
  assert.equal(shouldLoadGlobalAdScripts('/accountx'), true);

  const hosts = [
    { hidden: false, style: { display: '' } },
    { hidden: false, style: { display: '' } },
  ];
  const fakeDoc = {
    querySelectorAll(selector: string) {
      return selector === '[data-hw-global-ad]' ? hosts : [];
    },
  } as unknown as Document;

  syncGlobalAdHostsVisibility(false, fakeDoc);
  assert.deepEqual(hosts, [
    { hidden: true, style: { display: 'none' } },
    { hidden: true, style: { display: 'none' } },
  ]);

  syncGlobalAdHostsVisibility(true, fakeDoc);
  assert.deepEqual(hosts, [
    { hidden: false, style: { display: '' } },
    { hidden: false, style: { display: '' } },
  ]);
});

test('PublicReaderAdSlot includes optional floating flag matching toPublicApiAdsConfig output', () => {
  const pub = toPublicAdsConfig(
    parseSystemSettings({
      ads: {
        reader: {
          bottom: {
            enabled: true,
            html: '<ins id="float"></ins>',
            interval: 5,
            floating: true,
          },
        },
      },
    }),
  );
  const apiAds = toPublicApiAdsConfig(pub);
  const bottomSlot: PublicReaderAdSlot = apiAds.reader.bottom;
  assert.equal(bottomSlot.floating, true);
});
