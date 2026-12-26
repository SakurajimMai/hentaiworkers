import assert from 'node:assert/strict';
import test from 'node:test';
import { loadSitemapSourceWith } from '../../lib/server/seo/sitemap-source';

test('loadSitemapSourceWith propagates system_settings DB errors instead of caching empty mangaTags', async () => {
  await assert.rejects(
    () =>
      loadSitemapSourceWith({
        loadCatalog: async () => ({ animes: [], tags: [] }),
        loadMangaSettings: async () => {
          throw new Error('system_settings connection lost');
        },
        loadMangas: async () => [],
      }),
    /system_settings connection lost/,
  );
});

test('loadSitemapSourceWith propagates manga sitemap query errors when manga is enabled', async () => {
  await assert.rejects(
    () =>
      loadSitemapSourceWith({
        loadCatalog: async () => ({ animes: [], tags: [] }),
        loadMangaSettings: async () => ({ enabled: true, curatedTags: ['单行本'] }),
        loadMangas: async () => {
          throw new Error('mangas table unavailable');
        },
      }),
    /mangas table unavailable/,
  );
});

test('loadSitemapSourceWith returns curated mangaTags when enabled and empty manga sections when disabled', async () => {
  const enabledResult = await loadSitemapSourceWith({
    loadCatalog: async () => ({
      animes: [{ id: 1, createdAt: null, updatedAt: null, cover: null }],
      tags: [{ id: 2, name: '纯爱' }],
    }),
    loadMangaSettings: async () => ({ enabled: true, curatedTags: ['单行本', '全彩'] }),
    loadMangas: async () => [{ id: 9, slug: 'm-9', updatedAt: null, coverUrl: null }],
  });
  assert.deepEqual(enabledResult.mangaTags, ['单行本', '全彩']);
  assert.equal(enabledResult.mangas.length, 1);

  let mangaLoadedWhenDisabled = false;
  const disabledResult = await loadSitemapSourceWith({
    loadCatalog: async () => ({ animes: [], tags: [] }),
    loadMangaSettings: async () => ({ enabled: false, curatedTags: ['单行本'] }),
    loadMangas: async () => {
      mangaLoadedWhenDisabled = true;
      return [];
    },
  });
  assert.equal(mangaLoadedWhenDisabled, false);
  assert.deepEqual(disabledResult.mangas, []);
  assert.deepEqual(disabledResult.mangaTags, []);
});
