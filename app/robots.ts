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
        userAgent: ['GPTBot', 'ChatGPT-User', 'ClaudeBot', 'PerplexityBot', 'Google-Extended'],
        allow: ['/', '/browse', '/watch', '/manga', '/llms.txt'],
        disallow: [...ROBOTS_DISALLOW_PATHS],
      },
    ],
    // Index file; the chunked section files live under /sitemaps/*.xml.
    sitemap: `${siteUrl}/sitemap.xml`,
  };
}
