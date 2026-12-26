import { NextResponse } from 'next/server';
import {
  createPublicReadCache,
  PUBLIC_READ_CACHE_CONTROL,
} from '@/lib/server/shared/stale-read-cache';
import { buildPublicHtmlAdDocument } from '@/lib/server/system/domain/html-ad-slot-document';
import type { PublicAdsConfig } from '@/lib/server/system/domain/settings';
import { getSystemSettingsService } from '@/lib/server/system';

export const dynamic = 'force-dynamic';

const BASE_DOCUMENT_HEADERS = {
  'Content-Type': 'text/html; charset=utf-8',
  'X-Frame-Options': 'SAMEORIGIN',
  'Content-Security-Policy': "frame-ancestors 'self'",
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Robots-Tag': 'noindex, nofollow',
} as const;

const OK_DOCUMENT_HEADERS = {
  ...BASE_DOCUMENT_HEADERS,
  'Cache-Control': PUBLIC_READ_CACHE_CONTROL,
} as const;

const ERROR_DOCUMENT_HEADERS = {
  ...BASE_DOCUMENT_HEADERS,
  'Cache-Control': 'no-store',
} as const;

const adsCache = createPublicReadCache<PublicAdsConfig>(1, (error) => {
  console.error('[ads/html] background cache refresh failed', error);
});

const loadPublicAdsConfig = () =>
  adsCache.get('public-ads', () => getSystemSettingsService().getPublicAdsConfig());

export async function GET(
  request: Request,
  context: { params: Promise<{ slot: string[] }> },
) {
  const { slot } = await context.params;
  const query = new URL(request.url).searchParams;
  const mid = query.get('mid');
  const fluid = query.get('fluid') === '1';
  try {
    const ads = await loadPublicAdsConfig();
    const document = buildPublicHtmlAdDocument(ads, slot, mid || 'ad', { fluid });
    if (!document) {
      return new NextResponse('Not found', { status: 404, headers: ERROR_DOCUMENT_HEADERS });
    }
    return new NextResponse(document, { headers: OK_DOCUMENT_HEADERS });
  } catch (error) {
    console.error(error);
    return new NextResponse('Error', { status: 500, headers: ERROR_DOCUMENT_HEADERS });
  }
}
