import { listSitemapData } from '@/lib/anime-service';
import { listPublishedMangaSitemapData } from '@/lib/manga-client';
import { resolveSiteUrl } from '@/lib/site-url';
import { StaleReadCache } from '@/lib/server/shared/stale-read-cache';
import { getSystemSettingsService } from '@/lib/server/system';
import type { SitemapSource } from '@/lib/sitemap';

const SITEMAP_SOURCE_KEY = 'sitemap-source';

/**
 * One shared snapshot feeds the index and every child file, so a crawler walking all sections
 * does not repeat the catalog queries per request. Stale data is served while a refresh runs.
 */
const sitemapSourceCache = new StaleReadCache<SitemapSource>({
  maxEntries: 1,
  freshTtlMs: 10 * 60_000,
  staleTtlMs: 6 * 60 * 60_000,
  retryDelayMs: 30_000,
  onBackgroundError: (error) => console.error('[sitemap] refresh failed', error),
});

export type SitemapSourceLoaders = {
  loadCatalog: typeof listSitemapData;
  loadMangaSettings: () => Promise<{ enabled: boolean; curatedTags: readonly string[] }>;
  loadMangas: typeof listPublishedMangaSitemapData;
};

export async function loadSitemapSourceWith(
  loaders: SitemapSourceLoaders = {
    loadCatalog: listSitemapData,
    loadMangaSettings: async () => (await getSystemSettingsService().getSettings()).manga,
    loadMangas: listPublishedMangaSitemapData,
  },
): Promise<SitemapSource> {
  // Read system_settings.manga directly without swallowing DB errors: StaleReadCache must never
  // commit an empty mangaTags snapshot when system_settings fails, or /sitemaps/manga-tags-1.xml
  // would 404 for the cache window while the index dropped it.
  const [catalog, mangaSettings] = await Promise.all([
    loaders.loadCatalog(),
    loaders.loadMangaSettings(),
  ]);
  const [mangas, mangaTags] = mangaSettings.enabled
    ? [await loaders.loadMangas(), [...mangaSettings.curatedTags]]
    : [[], [] as readonly string[]];
  return { animes: catalog.animes, tags: catalog.tags, mangas, mangaTags };
}

export function getSitemapSource(): Promise<SitemapSource> {
  return sitemapSourceCache.get(SITEMAP_SOURCE_KEY, () => loadSitemapSourceWith());
}

export function resetSitemapSourceForTests(): void {
  sitemapSourceCache.clear();
}

export function sitemapBaseUrl(): string {
  return resolveSiteUrl(process.env.SITE_URL);
}
