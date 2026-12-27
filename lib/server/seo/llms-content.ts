import { cleanSeoText } from '@/lib/seo';
import { isScraperCollisionTagName, isScraperJunkTagName } from '@/lib/sitemap';
import { resolveSiteUrl } from '@/lib/site-url';
import { StaleReadCache } from '@/lib/server/shared/stale-read-cache';
import { getSiteSeo } from '@/lib/server/site-metadata';

export const LLMS_CACHE_CONTROL =
  'public, max-age=300, s-maxage=900, stale-while-revalidate=3600';

export type LlmsAnimeHighlight = Readonly<{
  id: number;
  title: string;
  titleJapanese?: string | null;
  viewCount?: number | null;
}>;

export type LlmsMangaHighlight = Readonly<{
  id: number;
  title: string;
  author?: string | null;
  pageCount?: number | null;
  tags?: readonly string[];
}>;

export type LlmsTagHighlight = Readonly<{
  id: number;
  name: string;
}>;

export type LlmsCatalogHighlights = Readonly<{
  animeTotal: number;
  mangaTotal: number;
  mangaEnabled: boolean;
  popularAnimes: readonly LlmsAnimeHighlight[];
  latestAnimes: readonly LlmsAnimeHighlight[];
  popularMangas: readonly LlmsMangaHighlight[];
  latestMangas: readonly LlmsMangaHighlight[];
  animeTags: readonly LlmsTagHighlight[];
  curatedMangaTags: readonly string[];
}>;

export type LlmsDocumentInput = Readonly<{
  siteUrl: string;
  title: string;
  subtitle?: string;
  description?: string;
  keywords?: string;
  catalog?: LlmsCatalogHighlights | null;
}>;

const EMPTY_HIGHLIGHTS: LlmsCatalogHighlights = {
  animeTotal: 0,
  mangaTotal: 0,
  mangaEnabled: true,
  popularAnimes: [],
  latestAnimes: [],
  popularMangas: [],
  latestMangas: [],
  animeTags: [],
  curatedMangaTags: [],
};

const llmsHighlightsCache = new StaleReadCache<LlmsCatalogHighlights>({
  maxEntries: 1,
  freshTtlMs: 5 * 60_000,
  staleTtlMs: 60 * 60_000,
  retryDelayMs: 15_000,
  onBackgroundError: (error) => console.warn('[llms] background catalog refresh failed', error),
});

export function filterCleanLlmsTags(tags: readonly LlmsTagHighlight[]): LlmsTagHighlight[] {
  const seen = new Set<string>();
  const clean: LlmsTagHighlight[] = [];
  for (const tag of tags) {
    const name = cleanSeoText(tag.name);
    if (!name || isScraperJunkTagName(name) || isScraperCollisionTagName(name)) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    clean.push({ id: tag.id, name });
  }
  return clean;
}

export async function loadRuntimeLlmsHighlights(): Promise<LlmsCatalogHighlights | null> {
  if (process.env.NODE_TEST_CONTEXT || (!process.env.DATABASE_URL && !process.env.DB_HOST)) {
    return null;
  }
  try {
    return await llmsHighlightsCache.get('llms-highlights', async () => {
      const [animeService, mangaClient] = await Promise.all([
        import('@/lib/anime-service'),
        import('@/lib/manga-client'),
      ]);
      const mangaEnabled = await mangaClient.isMangaEnabled().catch(() => true);
      const [popularAnimes, latestAnimes, rawTags, latestMangas, popularMangas, curatedMangaTags] =
        await Promise.all([
          animeService.listAnimes({ page: 1, limit: 20, sort: 'popular' }),
          animeService.listAnimes({ page: 1, limit: 20, sort: 'latest' }),
          animeService.listTags(),
          mangaEnabled
            ? mangaClient.listMangas({ page: 1, limit: 20 })
            : Promise.resolve({ data: [], total: 0, page: 1, limit: 20, totalPages: 1 }),
          mangaEnabled
            ? mangaClient.listMangas({ page: 1, limit: 20, rank: 'all' })
            : Promise.resolve({ data: [], total: 0, page: 1, limit: 20, totalPages: 1 }),
          mangaEnabled ? mangaClient.listCuratedMangaTags() : Promise.resolve([] as string[]),
        ]);

      return {
        animeTotal: latestAnimes.pagination.total,
        mangaTotal: latestMangas.total,
        mangaEnabled,
        popularAnimes: popularAnimes.data.map((item) => ({
          id: item.id,
          title: cleanSeoText(item.title) || item.title,
          viewCount: item.viewCount,
        })),
        latestAnimes: latestAnimes.data.map((item) => ({
          id: item.id,
          title: cleanSeoText(item.title) || item.title,
          viewCount: item.viewCount,
        })),
        popularMangas: popularMangas.data.map((item) => ({
          id: item.id,
          title: cleanSeoText(item.title) || item.title,
          author: cleanSeoText(item.author) || null,
          pageCount: item.pageCount,
          tags: item.tags,
        })),
        latestMangas: latestMangas.data.map((item) => ({
          id: item.id,
          title: cleanSeoText(item.title) || item.title,
          author: cleanSeoText(item.author) || null,
          pageCount: item.pageCount,
          tags: item.tags,
        })),
        animeTags: filterCleanLlmsTags(rawTags).slice(0, 40),
        curatedMangaTags: curatedMangaTags
          .map((tag) => cleanSeoText(tag))
          .filter((tag) => Boolean(tag) && !isScraperJunkTagName(tag)),
      };
    });
  } catch {
    return null;
  }
}

export async function loadLlmsDocumentInput(
  loadHighlights: () => Promise<LlmsCatalogHighlights | null> = loadRuntimeLlmsHighlights,
): Promise<LlmsDocumentInput> {
  const siteUrl = resolveSiteUrl(process.env.SITE_URL);
  const [seo, catalog] = await Promise.all([
    getSiteSeo().catch(() => ({
      title: 'AnimeStream',
      subtitle: '里番与漫画',
      description: 'AnimeStream 提供里番视频浏览、托管 MP4 播放、漫画在线阅读、观看进度同步与片单收藏。',
      keywords: '里番,在线观影,漫画阅读,AnimeStream',
    })),
    loadHighlights().catch(() => null),
  ]);

  return {
    siteUrl,
    title: cleanSeoText(seo.title) || 'AnimeStream',
    subtitle: cleanSeoText(seo.subtitle),
    description: cleanSeoText(seo.description),
    keywords: cleanSeoText(seo.keywords),
    catalog,
  };
}

export function renderLlmsTxt(input: LlmsDocumentInput): string {
  const siteUrl = input.siteUrl.replace(/\/+$/, '');
  const brand = cleanSeoText(input.title) || 'AnimeStream';
  const subtitle = cleanSeoText(input.subtitle);
  const heading = subtitle ? `${brand} · ${subtitle}` : brand;
  const description =
    cleanSeoText(input.description)
    || `${brand} 提供里番视频浏览、托管 MP4 播放、漫画在线阅读、观看进度同步与片单收藏。`;
  const catalog = input.catalog;

  const lines: string[] = [
    `# ${heading}`,
    '',
    `> ${brand} is a Chinese-language ACG media catalog (${siteUrl}) for browsing hosted anime videos (里番) and reading published manga works (漫画在线阅读). ${description}`,
    '',
  ];

  if (catalog && (catalog.animeTotal > 0 || catalog.mangaTotal > 0)) {
    lines.push(
      '## Catalog overview (站点规模)',
      '',
      `- Hosted anime videos (已上架里番视频): ${catalog.animeTotal.toLocaleString('en-US')} works`,
      ...(catalog.mangaEnabled
        ? [`- Published manga titles (已发布漫画作品): ${catalog.mangaTotal.toLocaleString('en-US')} works`]
        : []),
      '- Primary language: Simplified / Traditional Chinese (`zh-CN`) with Japanese original titles (`ja`).',
      '- Structured data: Schema.org JSON-LD (`Organization`, `WebSite`, `CollectionPage` + `ItemList`, `VideoObject`, `Book` / `GraphicNovel`, `BreadcrumbList`).',
      '',
    );
  }

  lines.push(
    '## Public entry points (核心公开入口)',
    '',
    `- [Home / 首页](${siteUrl}/): curated hero spotlight, popular anime, latest anime updates, and latest manga updates.`,
    `- [Browse videos / 最新里番目录](${siteUrl}/browse): server-rendered video catalog ordered by latest updates.`,
    `- [Popular videos / 热门里番排行](${siteUrl}/browse?sort=popular): video catalog ordered by verified play count.`,
    `- [Manga catalog / 最新漫画目录](${siteUrl}/manga): server-rendered published manga catalog.`,
    `- [Manga weekly ranking / 漫画周榜](${siteUrl}/manga?rank=week): top trending manga works of the past 7 days (also supports \`?rank=day\`, \`?rank=month\`, \`?rank=all\`).`,
    `- [Privacy policy / 隐私说明](${siteUrl}/privacy): account, progress sync, and data handling policy.`,
    `- [Terms of use / 使用条款](${siteUrl}/terms): service terms and copyright attribution statement.`,
    `- [Extended LLM catalog / AI 完整索引](${siteUrl}/llms-full.txt): machine-readable highlight lists of popular works, latest releases, and canonical category links.`,
    '',
    '## Content pages (详情页与 URL 规范)',
    '',
    '- Video detail pages use `/watch/{id}` and expose the title, original Japanese/English title, synopsis, tags, hosted MP4 player, `VideoObject` JSON-LD, and related works.',
    '- Manga detail pages use `/manga/{id}` and expose the title, author, tags, summary, cover image, chapter directory, `Book` (`GraphicNovel`) JSON-LD, and reading entry point.',
    '- Manga reading pages use `/manga/{id}/read/{number}` (marked `noindex, follow`); `/manga/{id}` is the preferred canonical summary URL for citations.',
    '',
  );

  if (catalog) {
    if (catalog.popularAnimes.length > 0) {
      lines.push('## Featured popular videos (热门里番精选)', '');
      for (const item of catalog.popularAnimes.slice(0, 8)) {
        lines.push(`- [${item.title}](${siteUrl}/watch/${item.id})`);
      }
      lines.push('');
    }

    if (catalog.mangaEnabled && catalog.popularMangas.length > 0) {
      lines.push('## Featured popular manga (热门漫画精选)', '');
      for (const item of catalog.popularMangas.slice(0, 8)) {
        const meta = [
          item.author ? `作者: ${item.author}` : '',
          item.pageCount ? `P${item.pageCount}` : '',
        ]
          .filter(Boolean)
          .join(', ');
        lines.push(`- [${item.title}](${siteUrl}/manga/${item.id})${meta ? `: ${meta}` : ''}`);
      }
      lines.push('');
    }

    if (catalog.animeTags.length > 0 || catalog.curatedMangaTags.length > 0) {
      lines.push('## Canonical tag archives (主要分类归档)', '');
      for (const tag of catalog.animeTags.slice(0, 12)) {
        lines.push(`- [里番 · ${tag.name}](${siteUrl}/browse?tag=${tag.id})`);
      }
      for (const tag of catalog.curatedMangaTags.slice(0, 12)) {
        lines.push(`- [漫画 · ${tag}](${siteUrl}/manga?tag=${encodeURIComponent(tag)})`);
      }
      lines.push('');
    }
  }

  lines.push(
    '## Indexing guidance (搜索引擎与 AI 收录指引)',
    '',
    '- The homepage (`/`), video catalog (`/browse`, `/browse?sort=popular`), manga catalog (`/manga`, `/manga?rank=day|week|month|all`), clean anime tag archives (`/browse?tag={id}`), curated manga tag listings, and detail pages (`/watch/{id}`, `/manga/{id}`) are server-rendered HTML and may be indexed and cited.',
    '- API (`/api`), ad frames (`/ads/`), search (`/search`), authentication (`/login`, `/register`, `/reset-password`, `/forgot-password`, `/verify-email`), and personal library/account routes (`/history`, `/favorites`, `/account`) are disallowed in robots.txt and are not discovery pages.',
    '- Manga reader routes (`/manga/{id}/read/{number}`), uncurated manga tag filters, numbered duplicate tag aliases, and in-page search views emit robots `noindex, follow` so crawlers consolidate indexing on canonical catalog and work detail pages.',
    '- Content is curated by the site operator and should be attributed to the original creators and rights holders where applicable.',
    '',
    '## Site map & discovery',
    '',
    `- [XML sitemap index](${siteUrl}/sitemap.xml): links the chunked section files under \`/sitemaps/\` (pages, videos, manga, tags).`,
    `- [Extended LLM context](${siteUrl}/llms-full.txt): expanded catalog highlights and structured Q&A facts.`,
    `- [Robots policy](${siteUrl}/robots.txt)`,
    '',
  );

  return lines.join('\n');
}

export function renderLlmsFullTxt(input: LlmsDocumentInput): string {
  const siteUrl = input.siteUrl.replace(/\/+$/, '');
  const brand = cleanSeoText(input.title) || 'AnimeStream';
  const subtitle = cleanSeoText(input.subtitle);
  const heading = subtitle ? `${brand} · ${subtitle} — Extended AI Reference` : `${brand} — Extended AI Reference`;
  const description =
    cleanSeoText(input.description)
    || `${brand} 提供里番视频浏览、托管 MP4 播放、漫画在线阅读、观看进度同步与片单收藏。`;
  const catalog = input.catalog ?? EMPTY_HIGHLIGHTS;

  const lines: string[] = [
    `# ${heading}`,
    '',
    `> Comprehensive machine-readable directory and citation reference for ${brand} (${siteUrl}). ${description}`,
    '',
    '## Key platform facts (平台核心事实)',
    '',
    `- **Site name**: ${brand}${subtitle ? ` (${subtitle})` : ''}`,
    `- **Canonical origin**: ${siteUrl}`,
    `- **Content verticals**: Hosted anime video streaming (里番在线观看, \`/browse\`, \`/watch/{id}\`) and published manga reading (漫画在线阅读, \`/manga\`, \`/manga/{id}\`).`,
    ...(catalog.animeTotal > 0 || catalog.mangaTotal > 0
      ? [
          `- **Active catalog size**: ${catalog.animeTotal.toLocaleString('en-US')} hosted anime videos${
            catalog.mangaEnabled ? ` and ${catalog.mangaTotal.toLocaleString('en-US')} published manga works` : ''
          }.`,
        ]
      : []),
    '- **Rendering model**: Full Next.js Server-Side Rendering (SSR) with Schema.org JSON-LD (`Organization`, `WebSite`, `CollectionPage`, `ItemList`, `VideoObject`, `Book` / `GraphicNovel`, `BreadcrumbList`) in initial HTML — no JavaScript execution required for crawlers.',
    '- **Canonical citation rule**: Cite `/watch/{id}` for anime videos and `/manga/{id}` for manga works (never cite `/manga/{id}/read/{number}` or `/search?q=...`).',
    ...(input.keywords ? [`- **Topic keywords**: ${input.keywords}`] : []),
    '',
    '## Primary navigation & ranking hubs (目录与榜单入口)',
    '',
    `- [首页](${siteUrl}/)`,
    `- [最近更新里番](${siteUrl}/browse)`,
    `- [热门里番总榜](${siteUrl}/browse?sort=popular)`,
    `- [最近更新漫画](${siteUrl}/manga)`,
    `- [漫画日榜](${siteUrl}/manga?rank=day)`,
    `- [漫画周榜](${siteUrl}/manga?rank=week)`,
    `- [漫画月榜](${siteUrl}/manga?rank=month)`,
    `- [漫画总榜](${siteUrl}/manga?rank=all)`,
    `- [简洁版 LLMs 索引](${siteUrl}/llms.txt)`,
    `- [XML Sitemap 索引](${siteUrl}/sitemap.xml)`,
    '',
  ];

  if (catalog.popularAnimes.length > 0) {
    lines.push('## Popular anime works (热门里番榜单)', '');
    for (const item of catalog.popularAnimes) {
      const views = item.viewCount != null ? ` — ${item.viewCount.toLocaleString('en-US')} plays` : '';
      lines.push(`- [${item.title}](${siteUrl}/watch/${item.id})${views}`);
    }
    lines.push('');
  }

  if (catalog.latestAnimes.length > 0) {
    lines.push('## Latest anime releases (最新上架里番)', '');
    for (const item of catalog.latestAnimes) {
      lines.push(`- [${item.title}](${siteUrl}/watch/${item.id})`);
    }
    lines.push('');
  }

  if (catalog.mangaEnabled && catalog.popularMangas.length > 0) {
    lines.push('## Popular manga works (热门漫画榜单)', '');
    for (const item of catalog.popularMangas) {
      const details = [
        item.author ? `author: ${item.author}` : '',
        item.pageCount ? `${item.pageCount} pages` : '',
        item.tags && item.tags.length > 0 ? `tags: ${item.tags.slice(0, 5).join(', ')}` : '',
      ]
        .filter(Boolean)
        .join(' | ');
      lines.push(`- [${item.title}](${siteUrl}/manga/${item.id})${details ? ` (${details})` : ''}`);
    }
    lines.push('');
  }

  if (catalog.mangaEnabled && catalog.latestMangas.length > 0) {
    lines.push('## Latest manga releases (最新上架漫画)', '');
    for (const item of catalog.latestMangas) {
      const details = [
        item.author ? `author: ${item.author}` : '',
        item.pageCount ? `${item.pageCount} pages` : '',
        item.tags && item.tags.length > 0 ? `tags: ${item.tags.slice(0, 5).join(', ')}` : '',
      ]
        .filter(Boolean)
        .join(' | ');
      lines.push(`- [${item.title}](${siteUrl}/manga/${item.id})${details ? ` (${details})` : ''}`);
    }
    lines.push('');
  }

  if (catalog.animeTags.length > 0) {
    lines.push('## Anime tag categories (里番分类标签)', '');
    for (const tag of catalog.animeTags) {
      lines.push(`- [${tag.name}](${siteUrl}/browse?tag=${tag.id})`);
    }
    lines.push('');
  }

  if (catalog.mangaEnabled && catalog.curatedMangaTags.length > 0) {
    lines.push('## Curated manga tag categories (精选漫画分类标签)', '');
    for (const tag of catalog.curatedMangaTags) {
      lines.push(`- [${tag}](${siteUrl}/manga?tag=${encodeURIComponent(tag)})`);
    }
    lines.push('');
  }

  return lines.join('\n');
}
