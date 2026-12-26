import { ImageResponse } from 'next/og';
import { BrandMark } from '@/components/brand-mark';
import { getSiteSeo } from '@/lib/server/site-metadata';

export const dynamic = 'force-dynamic';
export const alt = 'AnimeStream';
export const size = { width: 1200, height: 630 };
export const contentType = 'image/png';

const CACHE_CONTROL = 'public, max-age=300, s-maxage=3600, stale-while-revalidate=86400';

export default async function OpenGraphImage() {
  const seo = await getSiteSeo().catch(() => ({ title: 'AnimeStream', subtitle: '里番与漫画' }));
  const title = seo.title?.trim() || 'AnimeStream';
  const subtitle = (seo.subtitle ?? '里番与漫画').trim();

  return new ImageResponse(
    (
      <div
        style={{
          background: '#121318',
          color: '#F6F4EF',
          width: '100%',
          height: '100%',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'center',
          padding: 88,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 34 }}>
          <BrandMark style={{ width: 128, height: 128 }} />
          <div style={{ display: 'flex', flexDirection: 'column' }}>
            <div style={{ fontSize: 72, fontWeight: 700 }}>{title}</div>
            {subtitle ? (
              <div style={{ fontSize: 34, marginTop: 18, opacity: 0.7 }}>{subtitle}</div>
            ) : null}
          </div>
        </div>
      </div>
    ),
    {
      ...size,
      headers: { 'Cache-Control': CACHE_CONTROL },
    },
  );
}
