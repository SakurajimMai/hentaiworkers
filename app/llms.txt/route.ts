import { resolveSiteUrl } from '@/lib/site-url';
import { getSiteSeo } from '@/lib/server/site-metadata';

export const dynamic = 'force-dynamic';

export async function GET() {
  const [siteUrl, seo] = await Promise.all([
    resolveSiteUrl(process.env.SITE_URL),
    getSiteSeo().catch(() => ({ title: 'AnimeStream', subtitle: '里番与漫画' })),
  ]);
  const brand = seo.title || 'AnimeStream';
  const body = `# ${brand}

> ${brand} is a Chinese-language media catalog for browsing hosted video works and reading published manga content.

## Public entry points

- [Home](${siteUrl}/): latest discovery and continue-watching entry points.
- [Browse videos](${siteUrl}/browse): searchable video catalog with latest and popular sorting.
- [Manga catalog](${siteUrl}/manga): published manga works with title search and manga-only tag filters.

## Content pages

- Video detail pages use /watch/{id} and expose the title, description, tags, media player, and related works.
- Manga detail pages use /manga/{id} and expose the title, author, tags, description, cover, chapter directory, and reading entry point.
- Manga reading pages use /manga/{id}/read/{number} (marked noindex, follow); /manga/{id} is the preferred summary URL.

## Indexing guidance

- The homepage, video catalog (/browse), manga catalog (/manga), curated tag listings, and detail pages (/watch/{id}, /manga/{id}) are server-rendered and may be indexed.
- API (/api), ad frames (/ads/), search (/search), authentication (/login, /register, /reset-password, /forgot-password, /verify-email), and personal library/account routes (/history, /favorites, /account) are disallowed in robots.txt and are not discovery pages.
- Manga reader routes (/manga/{id}/read/{number}), uncurated manga tag filters, and in-page search views emit robots noindex, follow so crawlers consolidate indexing on canonical catalog and work detail pages.
- Content is provided by the site operator and should be attributed to the original rights holders where applicable.

## Site map

- [XML sitemap index](${siteUrl}/sitemap.xml): links the chunked section files under /sitemaps/ (pages, videos, manga, tags).
- [Robots policy](${siteUrl}/robots.txt)
`;

  return new Response(body, {
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'public, max-age=300, s-maxage=900',
    },
  });
}
