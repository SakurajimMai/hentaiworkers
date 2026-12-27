import type { MetadataRoute } from 'next';
import { getSiteSeo } from '@/lib/server/site-metadata';

export const dynamic = 'force-dynamic';

export default async function manifest(): Promise<MetadataRoute.Manifest> {
  const seo = await getSiteSeo().catch(() => ({
    title: 'AnimeStream',
    subtitle: '里番与漫画',
    description: '里番视频与漫画内容在线浏览',
  }));
  const title = seo.title?.trim() || 'AnimeStream';
  const description = seo.description?.trim() || '里番视频与漫画内容在线浏览';

  return {
    name: title,
    short_name: title.slice(0, 24),
    description,
    lang: 'zh-CN',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    background_color: '#F6F4EF',
    theme_color: '#121318',
    icons: [
      {
        src: '/brand/animestream-icon-192.png',
        sizes: '192x192',
        type: 'image/png',
        purpose: 'any',
      },
      {
        src: '/brand/animestream-icon-512.png',
        sizes: '512x512',
        type: 'image/png',
        purpose: 'any',
      },
      {
        src: '/brand/animestream-icon-maskable-512.png',
        sizes: '512x512',
        type: 'image/png',
        purpose: 'maskable',
      },
    ],
  };
}
