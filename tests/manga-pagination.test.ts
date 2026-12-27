import assert from 'node:assert/strict';
import test from 'node:test';
import { buildMangaListHref } from '../components/manga-pagination';
import { buildListingPaginationHref } from '../components/pagination-model';
import { mangaTagHref } from '../lib/manga-tags';

test('漫画分页在标签与榜单筛选时保留参数并与 Pagination 组件输出的 Canonical 完全一致', () => {
  assert.equal(buildMangaListHref(1, undefined, '巨乳'), '/manga?tag=%E5%B7%A8%E4%B9%B3');
  assert.equal(buildMangaListHref(2, undefined, '巨乳'), '/manga?tag=%E5%B7%A8%E4%B9%B3&page=2');
  assert.equal(buildMangaListHref(3, '老婆', '后宫'), '/manga?q=%E8%80%81%E5%A9%86&tag=%E5%90%8E%E5%AE%AB&page=3');
  assert.equal(buildMangaListHref(1, undefined, undefined, 'week'), '/manga?rank=week');

  assert.equal(
    buildMangaListHref(2, undefined, undefined, 'week'),
    buildListingPaginationHref('/manga', { rank: 'week' }, 2),
  );
  assert.equal(
    buildMangaListHref(2, undefined, '全彩 CG', 'month'),
    buildListingPaginationHref('/manga', { tag: '全彩 CG', rank: 'month' }, 2),
  );
});

test('manga listing hrefs encode spaces as %20 identically across canonical, sitemap, tag chips and pagination', () => {
  assert.equal(buildMangaListHref(1, undefined, '全彩 CG'), `/manga?tag=${encodeURIComponent('全彩 CG')}`);
  assert.equal(buildMangaListHref(1, undefined, '全彩 CG'), mangaTagHref('全彩 CG'));
  assert.equal(buildMangaListHref(1, undefined, "Girls' Love"), mangaTagHref("Girls' Love"));
  assert.equal(buildMangaListHref(1, undefined, 'NTR(寝取られ)'), mangaTagHref('NTR(寝取られ)'));
  assert.equal(buildMangaListHref(2, undefined, '全彩 CG'), `/manga?tag=${encodeURIComponent('全彩 CG')}&page=2`);
  assert.equal(
    buildListingPaginationHref('/manga', { tag: '全彩 CG' }, 2),
    `/manga?tag=${encodeURIComponent('全彩 CG')}&page=2`,
  );
  assert.equal(buildMangaListHref(1), '/manga');
  assert.equal(buildMangaListHref(3, undefined, undefined, 'day'), '/manga?rank=day&page=3');
});
