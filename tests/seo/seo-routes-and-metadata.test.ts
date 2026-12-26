import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import React from 'react';
import robots, { ROBOTS_DISALLOW_PATHS } from '../../app/robots';
import { GET as getLlmsTxt, dynamic as llmsDynamic } from '../../app/llms.txt/route';
import { generateMetadata as generatePrivacyMetadata } from '../../app/(site)/privacy/page';
import { generateMetadata as generateTermsMetadata } from '../../app/(site)/terms/page';
import OpenGraphImage, {
  alt as ogDefaultAlt,
  contentType as ogContentType,
  dynamic as ogDynamic,
  size as ogSize,
} from '../../app/opengraph-image';
import {
  absoluteMediaUrl,
  buildBrowseCanonicalPath,
  buildBrowseHref,
  buildDefaultOgImage,
  mangaRankTitle,
  pageSocialMetadata,
  selectBrowseFilterTags,
} from '../../lib/seo';
import { buildSiteMetadata, siteSeoImageAlt, siteSeoSchema } from '../../lib/site-seo';

function withSiteUrl<T>(siteUrl: string, run: () => T): T {
  const prev = process.env.SITE_URL;
  process.env.SITE_URL = siteUrl;
  try {
    return run();
  } finally {
    if (prev === undefined) delete process.env.SITE_URL;
    else process.env.SITE_URL = prev;
  }
}

test('pageSocialMetadata and buildSiteMetadata emit matching openGraph + twitter cards with dynamic image alt', () => {
  const seo = siteSeoSchema.parse({
    title: 'AnimeStream',
    subtitle: '里番、成人动漫与漫画在线观看',
    description: '自定义描述',
    keywords: '里番,漫画',
  });
  assert.equal(siteSeoImageAlt(seo), 'AnimeStream · 里番、成人动漫与漫画在线观看');
  assert.equal(siteSeoImageAlt({ title: 'AnimeStream', subtitle: '' }), 'AnimeStream');

  const rootMeta = buildSiteMetadata(seo);
  assert.deepEqual(rootMeta.openGraph?.images, [
    {
      url: '/opengraph-image',
      width: 1200,
      height: 630,
      alt: 'AnimeStream · 里番、成人动漫与漫画在线观看',
    },
  ]);
  assert.deepEqual(rootMeta.twitter, {
    card: 'summary_large_image',
    title: 'AnimeStream · 里番、成人动漫与漫画在线观看',
    description: '自定义描述',
    images: [
      {
        url: '/opengraph-image',
        width: 1200,
        height: 630,
        alt: 'AnimeStream · 里番、成人动漫与漫画在线观看',
      },
    ],
  });

  const listingSocial = pageSocialMetadata({
    siteName: seo.title,
    siteSubtitle: seo.subtitle,
    title: '漫画周榜',
    description: '浏览 AnimeStream 漫画周榜热门已发布漫画作品。',
    url: '/manga?rank=week',
  });
  assert.equal(listingSocial.openGraph?.url, '/manga?rank=week');
  assert.equal(listingSocial.openGraph?.title, '漫画周榜');
  assert.deepEqual(listingSocial.twitter, {
    card: 'summary_large_image',
    title: '漫画周榜',
    description: '浏览 AnimeStream 漫画周榜热门已发布漫画作品。',
    images: [buildDefaultOgImage(seo.title, seo.subtitle)],
  });
});

test('absoluteMediaUrl percent-encodes spaces, non-ASCII, unencoded #, brackets and stray %', () => {
  withSiteUrl('https://www.ixacg.de', () => {
    assert.equal(
      absoluteMediaUrl('https://static.ixacg.de/2025/01/OVA イクイク #2 [Sub]/100% Pure.mp4'),
      'https://static.ixacg.de/2025/01/OVA%20%E3%82%A4%E3%82%AF%E3%82%A4%E3%82%AF%20%232%20%5BSub%5D/100%25%20Pure.mp4',
    );
  });
});

test('browse href/canonical helpers omit page=1 and tagName, canonicalize unknown tags and out-of-range pages', () => {
  assert.equal(buildBrowseHref({ page: 1, sort: 'latest' }), '/browse');
  assert.equal(buildBrowseHref({ page: 1, sort: 'popular' }), '/browse?sort=popular');
  assert.equal(buildBrowseHref({ tagId: 948, page: 1, sort: 'latest' }), '/browse?tag=948');
  assert.equal(buildBrowseHref({ tagId: 948, page: 2, sort: 'popular' }), '/browse?tag=948&sort=popular&page=2');

  assert.equal(
    buildBrowseCanonicalPath({
      search: '',
      tagId: 948,
      hasValidTag: true,
      sort: 'latest',
      page: 1,
      withinRange: true,
    }),
    '/browse?tag=948',
  );
  assert.equal(
    buildBrowseCanonicalPath({
      search: '',
      tagId: 9999999,
      hasValidTag: false,
      sort: 'popular',
      page: 1,
      withinRange: true,
    }),
    '/browse',
    'unknown tag IDs canonicalize to /browse',
  );
  assert.equal(
    buildBrowseCanonicalPath({
      search: '',
      tagId: 948,
      hasValidTag: true,
      sort: 'latest',
      page: 99999,
      withinRange: false,
    }),
    '/browse?tag=948',
    'out-of-range pagination drops bogus page number from canonical',
  );
  assert.equal(
    buildBrowseCanonicalPath({
      search: 'OVA',
      tagId: undefined,
      hasValidTag: false,
      sort: 'latest',
      page: 3,
      withinRange: true,
    }),
    '/browse',
  );
});

test('selectBrowseFilterTags excludes scraper junk tokens, deprioritizes numbered duplicates, and keeps active tag', () => {
  const tags = [
    { id: 1, name: 'add' },
    { id: 2, name: ' REMOVE ' },
    { id: 3, name: '1080p (1)' },
    { id: 4, name: '纯爱' },
    { id: 5, name: '学园' },
    { id: 6, name: '科幻' },
    { id: 7, name: '触手' },
  ];
  const selected = selectBrowseFilterTags(tags, 3, 3);
  assert.equal(selected.some((t) => t.name.trim().toLowerCase() === 'add'), false);
  assert.equal(selected.some((t) => t.name.trim().toLowerCase() === 'remove'), false);
  assert.equal(selected[0]?.id, 3, 'active valid tag stays visible even when outside top slice');
  assert.equal(selected.length, 3);
});

test('mangaRankTitle maps day/week/month/all to canonical ranking titles', () => {
  assert.equal(mangaRankTitle('day'), '漫画日榜');
  assert.equal(mangaRankTitle('week'), '漫画周榜');
  assert.equal(mangaRankTitle('month'), '漫画月榜');
  assert.equal(mangaRankTitle('all'), '漫画总榜');
  assert.equal(mangaRankTitle(''), '');
  assert.equal(mangaRankTitle(undefined), '');
});

test('robots keeps AI-bot disallow paths strictly synced with User-agent *', () => {
  withSiteUrl('https://www.ixacg.de', () => {
    const config = robots();
    assert.ok(Array.isArray(config.rules));
    const [general, ai] = config.rules;
    assert.deepEqual(general.disallow, [...ROBOTS_DISALLOW_PATHS]);
    assert.deepEqual(ai.disallow, [...ROBOTS_DISALLOW_PATHS]);
    for (const requiredAuthRoute of ['/reset-password', '/forgot-password', '/verify-email']) {
      assert.ok((ai.disallow as string[]).includes(requiredAuthRoute), requiredAuthRoute);
    }
  });
});

test('llms.txt advertises canonical /manga/{id} URLs and accurate robots/noindex guidance', async () => {
  const prev = process.env.SITE_URL;
  process.env.SITE_URL = 'https://www.ixacg.de';
  try {
    assert.equal(llmsDynamic, 'force-dynamic');
    const response = await getLlmsTxt();
    assert.equal(response.status, 200);
    const body = await response.text();
    assert.match(body, /\/manga\/\{id\}/);
    assert.match(body, /\/manga\/\{id\}\/read\/\{number\}/);
    assert.doesNotMatch(body, /\/manga\/\{slug\}/);
    assert.doesNotMatch(body, /Admin.*disallowed in robots\.txt/i);
    assert.match(body, /noindex, follow/);
  } finally {
    if (prev === undefined) delete process.env.SITE_URL;
    else process.env.SITE_URL = prev;
  }
});

test('opengraph-image is force-dynamic so builds without DB never freeze fallback PNGs', async () => {
  assert.equal(ogDynamic, 'force-dynamic');
  assert.deepEqual(ogSize, { width: 1200, height: 630 });
  assert.equal(ogContentType, 'image/png');
  assert.ok(ogDefaultAlt.length > 0);

  const g = globalThis as { React?: typeof React };
  const prevReact = g.React;
  g.React = React;
  try {
    const response = await OpenGraphImage();
    assert.equal(response.status, 200);
    assert.match(response.headers.get('cache-control') ?? '', /max-age=300/);
    const png = Buffer.from(await response.arrayBuffer());
    assert.deepEqual(png.subarray(0, 8), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    assert.equal(png.readUInt32BE(16), 1200);
    assert.equal(png.readUInt32BE(20), 630);
  } finally {
    if (prevReact === undefined) delete g.React;
    else g.React = prevReact;
  }
});

test('privacy and terms pages expose canonical, openGraph, and twitter metadata', async () => {
  const [privacyMeta, termsMeta] = await Promise.all([
    generatePrivacyMetadata(),
    generateTermsMetadata(),
  ]);

  assert.equal(privacyMeta.title, '隐私说明');
  assert.equal(privacyMeta.alternates?.canonical, '/privacy');
  assert.equal(privacyMeta.openGraph?.title, '隐私说明');
  assert.equal(privacyMeta.openGraph?.url, '/privacy');
  assert.equal((privacyMeta.twitter as { card?: string })?.card, 'summary_large_image');
  assert.equal(privacyMeta.twitter?.title, '隐私说明');

  assert.equal(termsMeta.title, '使用条款');
  assert.equal(termsMeta.alternates?.canonical, '/terms');
  assert.equal(termsMeta.openGraph?.title, '使用条款');
  assert.equal(termsMeta.openGraph?.url, '/terms');
  assert.equal((termsMeta.twitter as { card?: string })?.card, 'summary_large_image');
  assert.equal(termsMeta.twitter?.title, '使用条款');
});

test('public/favicon.ico is a valid multi-size ICO containing a crisp 32x32 PNG frame', () => {
  const icoPath = join(process.cwd(), 'public/favicon.ico');
  assert.equal(existsSync(icoPath), true, 'public/favicon.ico must exist');
  const buf = readFileSync(icoPath);
  assert.ok(buf.length > 22, 'ICO file must contain header + directory + image payloads');
  assert.equal(buf.readUInt16LE(0), 0, 'ICO reserved word must be 0');
  assert.equal(buf.readUInt16LE(2), 1, 'ICO type must be 1');
  const count = buf.readUInt16LE(4);
  assert.ok(count >= 1, 'ICO must contain at least one icon frame');

  let expectedOffset = 6 + count * 16;
  const sizes: number[] = [];
  for (let i = 0; i < count; i += 1) {
    const entryOffset = 6 + i * 16;
    const width = buf.readUInt8(entryOffset) || 256;
    const height = buf.readUInt8(entryOffset + 1) || 256;
    const bpp = buf.readUInt16LE(entryOffset + 6);
    const byteLength = buf.readUInt32LE(entryOffset + 8);
    const dataOffset = buf.readUInt32LE(entryOffset + 12);
    assert.equal(width, height);
    assert.equal(bpp, 32);
    assert.equal(dataOffset, expectedOffset);
    const frame = buf.subarray(dataOffset, dataOffset + byteLength);
    // Verify embedded PNG signature & IHDR dimensions
    assert.deepEqual(frame.subarray(0, 8), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    assert.equal(frame.subarray(12, 16).toString('ascii'), 'IHDR');
    assert.equal(frame.readUInt32BE(16), width);
    assert.equal(frame.readUInt32BE(20), height);
    sizes.push(width);
    expectedOffset += byteLength;
  }
  assert.equal(expectedOffset, buf.length, 'ICO payload bytes must match exact file size');
  assert.ok(sizes.includes(32), 'ICO must include a 32x32 frame');
});
