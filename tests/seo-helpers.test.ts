import assert from 'node:assert/strict';
import test from 'node:test';
import {
  absoluteMediaUrl,
  buildAnimeSeoDescription,
  buildMangaSeoDescription,
  cleanSeoText,
  collectionPageJsonLd,
  followOnlyRobots,
  homeEntityGraphJsonLd,
  indexableRobots,
  isoDate,
  noIndexRobots,
  webPageJsonLd,
} from '../lib/seo';
import {
  LISTING_PARAMS,
  buildListingPaginationHref,
} from '../components/pagination-model';

function withSiteUrl<T>(siteUrl: string, run: () => T): T {
  const previous = process.env.SITE_URL;
  process.env.SITE_URL = siteUrl;
  try {
    return run();
  } finally {
    if (previous === undefined) delete process.env.SITE_URL;
    else process.env.SITE_URL = previous;
  }
}

test('zone-less catalog timestamps are read as UTC, not as server local time', () => {
  // animes.created_at is a plain `YYYY-MM-DD HH:MM:SS` text column.
  assert.equal(isoDate('2026-08-05 15:07:55'), '2026-08-05T15:07:55.000Z');
  assert.equal(isoDate('2026-08-05T15:07:55'), '2026-08-05T15:07:55.000Z');
  assert.equal(isoDate('2026-08-05 15:07:55.250'), '2026-08-05T15:07:55.250Z');
  // Values that already carry a zone, or a real Date, are passed through untouched.
  assert.equal(isoDate('2026-08-05T15:07:55.000Z'), '2026-08-05T15:07:55.000Z');
  assert.equal(isoDate(new Date('2026-08-05T15:07:55.000Z')), '2026-08-05T15:07:55.000Z');
  assert.equal(isoDate('not a date'), undefined);
  assert.equal(isoDate(null), undefined);
  assert.equal(isoDate(undefined), undefined);
});

test('structured data media URLs are absolute http(s) or omitted', () => {
  withSiteUrl('https://site.example', () => {
    // A relative catalog path still has to produce a usable contentUrl for VideoObject.
    assert.equal(absoluteMediaUrl('/media/a.mp4'), 'https://site.example/media/a.mp4');
    assert.equal(absoluteMediaUrl('media/a.mp4'), 'https://site.example/media/a.mp4');
    assert.equal(absoluteMediaUrl('https://cdn.example/a.mp4'), 'https://cdn.example/a.mp4');
    assert.equal(absoluteMediaUrl('//cdn.example/a.mp4'), 'https://cdn.example/a.mp4');
    assert.equal(absoluteMediaUrl('javascript:alert(1)'), undefined);
    assert.equal(absoluteMediaUrl('   '), undefined);
    assert.equal(absoluteMediaUrl(null), undefined);
  });
});

test('indexable pages keep the googleBot preview directives the root layout advertises', () => {
  // Next replaces robots per layer instead of merging, so listing pages must spread these.
  assert.equal(indexableRobots.index, true);
  assert.equal(indexableRobots.googleBot['max-image-preview'], 'large');
  assert.equal(indexableRobots.googleBot['max-snippet'], -1);
  assert.equal(indexableRobots.googleBot['max-video-preview'], -1);
  assert.deepEqual(followOnlyRobots, { index: false, follow: true });
  assert.deepEqual(noIndexRobots, { index: false, follow: false });
});

test('pagination links keep listing params in canonical order with %20 encoding and drop campaign params', () => {
  assert.deepEqual([...LISTING_PARAMS], ['search', 'q', 'tag', 'sort', 'rank']);

  assert.equal(
    buildListingPaginationHref('/browse', { tag: '3', tagName: 'X', utm_source: 'tw' }, 2),
    '/browse?tag=3&page=2',
    'tagName and utm params never enter a crawlable URL',
  );
  assert.equal(
    buildListingPaginationHref('/browse', { tag: '3', sort: 'popular' }, 1),
    '/browse?tag=3&sort=popular',
    'page 1 is the bare listing URL, matching its canonical',
  );
  assert.equal(buildListingPaginationHref('/manga', { rank: 'day', fbclid: 'abc' }, 4), '/manga?rank=day&page=4');
  assert.equal(
    buildListingPaginationHref('/manga', { tag: '全彩 CG', rank: 'week' }, 2),
    '/manga?tag=%E5%85%A8%E5%BD%A9%20CG&rank=week&page=2',
  );
  assert.equal(buildListingPaginationHref('/manga', {}, 1), '/manga');
  assert.equal(buildListingPaginationHref('/manga', { tag: '' }, 1), '/manga', 'empty values are dropped');
  assert.equal(buildListingPaginationHref('/browse', { tag: '3' }, 0), '/browse?tag=3', 'invalid pages fall back to 1');
});

test('cleanSeoText and synthesized descriptions enrich thin anime/manga detail pages while preserving real synopses', () => {
  assert.equal(cleanSeoText('  魅魔再教育物語 2 \\n '), '魅魔再教育物語 2');

  const fallbackManga = buildMangaSeoDescription({
    title: '日曜日のデカ尻先生 ',
    description: '',
    author: ' くらんきー ',
    tags: ['巨乳', '纯爱', '单行本'],
    chapterCount: 2,
    pageCount: 120,
    siteName: 'AnimeStream',
  });
  assert.equal(fallbackManga.isFallback, true);
  assert.match(fallbackManga.full, /由 くらんきー 创作的漫画《日曜日のデカ尻先生》/);
  assert.match(fallbackManga.full, /共 2 话、120 页高清图源/);
  assert.match(fallbackManga.full, /巨乳、纯爱、单行本/);
  assert.ok(fallbackManga.meta.length >= 40 && fallbackManga.meta.length <= 160);

  const realSynopsis = '这是一段已经非常完整的漫画剧情简介，详细介绍了角色关系、故事背景与章节看点，无需使用自动合成摘要。';
  const keptManga = buildMangaSeoDescription({
    title: '测试漫画',
    description: realSynopsis,
    author: '作者甲',
  });
  assert.equal(keptManga.isFallback, false);
  assert.equal(keptManga.full, realSynopsis);

  const fallbackAnime = buildAnimeSeoDescription({
    title: 'Pure Mail 1 ',
    titleJapanese: 'ピュアメール 第一話',
    releaseYear: 2001,
    tags: ['经典', '纯爱'],
    siteName: 'AnimeStream',
  });
  assert.equal(fallbackAnime.isFallback, true);
  assert.match(fallbackAnime.full, /2001 年里番作品《Pure Mail 1》（ピュアメール 第一話）/);
  assert.match(fallbackAnime.full, /经典、纯爱/);
});

test('JSON-LD entity graph helpers link Organization, WebSite, CollectionPage+ItemList and WebPage', () => {
  withSiteUrl('https://www.ixacg.de', () => {
    const graph = homeEntityGraphJsonLd({
      siteUrl: 'https://www.ixacg.de/',
      title: 'AnimeStream',
      subtitle: '里番与漫画',
      description: '站点介绍',
      telegramUrl: '@ixacg_official',
    }) as { '@graph': Array<Record<string, unknown>> };
    assert.equal(graph['@graph'].length, 2);
    assert.equal(graph['@graph'][0]['@type'], 'Organization');
    assert.equal(graph['@graph'][0]['@id'], 'https://www.ixacg.de/#organization');
    assert.deepEqual(graph['@graph'][0].sameAs, ['https://t.me/ixacg_official']);
    assert.equal(graph['@graph'][1]['@type'], 'WebSite');
    assert.equal(graph['@graph'][1]['@id'], 'https://www.ixacg.de/#website');

    const collection = collectionPageJsonLd({
      name: '漫画周榜 · AnimeStream',
      description: '热门漫画周榜',
      path: '/manga?rank=week',
      totalItems: 120,
      pageOffset: 0,
      items: [{ name: '作品 A ', path: '/manga/10', image: 'https://image.ixacg.de/a 1.jpg' }],
    }) as { mainEntity: { numberOfItems: number; itemListElement: Array<Record<string, unknown>> } };
    assert.equal(collection.mainEntity.numberOfItems, 120);
    assert.equal(collection.mainEntity.itemListElement[0].name, '作品 A');
    assert.equal(collection.mainEntity.itemListElement[0].image, 'https://image.ixacg.de/a%201.jpg');

    const webPage = webPageJsonLd({
      name: '隐私说明',
      description: '隐私政策',
      path: '/privacy',
    });
    assert.equal(webPage['@type'], 'WebPage');
    assert.equal(webPage.url, 'https://www.ixacg.de/privacy');
  });
});
