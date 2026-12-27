import type { MetadataRoute } from 'next';
import { resolveSiteUrl } from '@/lib/site-url';

export const dynamic = 'force-dynamic';

export const ROBOTS_DISALLOW_PATHS = [
  '/api',
  '/ads/',
  '/search',
  '/login',
  '/register',
  '/reset-password',
  '/forgot-password',
  '/history',
  '/favorites',
  '/account',
  '/verify-email',
] as const;

/**
 * Major AI search, browsing, and answer-engine crawlers explicitly welcomed on indexable hubs,
 * detail pages, sitemaps, and `/llms.txt` / `/llms-full.txt`.
 */
export const AI_CRAWLER_USER_AGENTS = [
  'GPTBot',
  'OAI-SearchBot',
  'ChatGPT-User',
  'ClaudeBot',
  'Claude-SearchBot',
  'Claude-User',
  'PerplexityBot',
  'Perplexity-User',
  'Google-Extended',
  'Applebot',
  'Applebot-Extended',
  'DuckAssistBot',
  'YouBot',
  'MistralAI-User',
  'Meta-ExternalAgent',
  'Amazonbot',
] as const;

export const AI_CRAWLER_ALLOW_PATHS = [
  '/',
  '/browse',
  '/watch',
  '/manga',
  '/privacy',
  '/terms',
  '/llms.txt',
  '/llms-full.txt',
  '/sitemap.xml',
  '/sitemaps/',
] as const;

export default function robots(): MetadataRoute.Robots {
  const siteUrl = resolveSiteUrl(process.env.SITE_URL);

  return {
    rules: [
      {
        userAgent: '*',
        allow: '/',
        disallow: [...ROBOTS_DISALLOW_PATHS],
      },
      {
        userAgent: [...AI_CRAWLER_USER_AGENTS],
        allow: [...AI_CRAWLER_ALLOW_PATHS],
        disallow: [...ROBOTS_DISALLOW_PATHS],
      },
    ],
    // Index file; the chunked section files live under /sitemaps/*.xml.
    sitemap: `${siteUrl}/sitemap.xml`,
  };
}
