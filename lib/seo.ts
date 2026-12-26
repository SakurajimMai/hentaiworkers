import type { Metadata } from 'next';
import { resolveSiteUrl } from '@/lib/site-url';

export const SITE_NAME = 'AnimeStream';
export const SITE_LOCALE = 'zh_CN';
export const SITE_LANGUAGE = 'zh-CN';

/** Utility / account surfaces that must not enter the index. */
export const noIndexRobots = { index: false, follow: false } as const;

/**
 * Next resolves `robots` per layer without merging, so a page that sets its own robots object
 * replaces the root layout's wholesale. Listing pages must therefore spread these, or they
 * silently lose the googleBot preview directives the rest of the site advertises.
 */
export const googleBotDirectives = {
  index: true,
  follow: true,
  'max-image-preview': 'large',
  'max-snippet': -1,
  'max-video-preview': -1,
} as const;

export const indexableRobots = {
  index: true,
  follow: true,
  googleBot: googleBotDirectives,
} as const;

/** Not a landing page, but its links are still worth following. */
export const followOnlyRobots = { index: false, follow: true } as const;

export const noIndexMetadata = {
  robots: noIndexRobots,
} satisfies Metadata;

/**
 * Google asks explicit sites to label themselves so SafeSearch can classify pages instead of
 * guessing; it does not remove pages from the index. Bing honours the same tag.
 */
export const ADULT_RATING_META = { rating: 'adult' } as const;

export function siteOrigin(): string {
  return resolveSiteUrl(process.env.SITE_URL);
}

export function absoluteUrl(path: string): string {
  return new URL(path, `${siteOrigin()}/`).toString();
}

/** ISO 8601 string for schema.org date fields, or undefined when the source value is unusable. */
export function isoDate(value: string | Date | null | undefined): string | undefined {
  if (!value) return undefined;
  // `animes.created_at` is a zone-less `YYYY-MM-DD HH:MM:SS` text column. Left alone, the runtime
  // reads it in the server's local zone and the published date silently shifts.
  const normalized =
    typeof value === 'string' && /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(\.\d+)?$/.test(value.trim())
      ? `${value.trim().replace(' ', 'T')}Z`
      : value;
  const date = normalized instanceof Date ? normalized : new Date(normalized);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

function encodeRfc3986Part(part: string): string {
  return part.replace(/[\[\]|^`{}]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`);
}

/**
 * Absolute http(s) URL for structured data, or undefined when the value cannot become one.
 * Catalog media fields may hold a site-relative path, and a VideoObject without contentUrl or
 * embedUrl is rejected by Google.
 */
export function absoluteMediaUrl(value: string | null | undefined): string | undefined {
  const raw = value?.trim();
  if (!raw || /^[a-zA-Z][a-zA-Z\d+.-]*:/u.test(raw) && !/^https?:/iu.test(raw)) return undefined;
  try {
    const prepared = raw.replace(/%(?![0-9A-Fa-f]{2})/g, '%25').replaceAll('#', '%23');
    const url = new URL(prepared, `${siteOrigin()}/`);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined;
    const auth = url.username ? `${url.username}${url.password ? `:${url.password}` : ''}@` : '';
    return `${url.protocol}//${auth}${url.host}${encodeRfc3986Part(url.pathname)}${encodeRfc3986Part(url.search)}`;
  } catch {
    return undefined;
  }
}

export const DEFAULT_OG_IMAGE_PATH = '/opengraph-image';
export const DEFAULT_OG_IMAGE_SIZE = { width: 1200, height: 630 } as const;

export type PageOpenGraphImage = {
  url: string;
  width?: number;
  height?: number;
  alt?: string;
};

export function buildDefaultOgImage(siteName?: string, siteSubtitle?: string): PageOpenGraphImage {
  const title = siteName?.trim() || SITE_NAME;
  const subtitle = siteSubtitle?.trim();
  return {
    url: DEFAULT_OG_IMAGE_PATH,
    ...DEFAULT_OG_IMAGE_SIZE,
    alt: [title, subtitle].filter(Boolean).join(' · '),
  };
}

export type PageSocialMetadataInput = {
  title: string;
  siteName?: string;
  siteSubtitle?: string;
  description: string;
  url?: string;
  images?: PageOpenGraphImage[];
  type?: 'website' | 'article' | 'video.other';
};

export function pageOpenGraph(input: PageSocialMetadataInput): NonNullable<Metadata['openGraph']> {
  return {
    title: input.title,
    description: input.description,
    type: input.type ?? 'website',
    locale: SITE_LOCALE,
    siteName: input.siteName?.trim() || SITE_NAME,
    ...(input.url !== undefined ? { url: input.url } : {}),
    ...(input.images !== undefined ? { images: input.images } : {}),
  };
}

/**
 * Matching Open Graph + Twitter large-summary card metadata so listing and static pages never
 * fall back to root homepage `twitter:title` / `twitter:description` or hardcoded OG image alt.
 */
export function pageSocialMetadata(
  input: PageSocialMetadataInput,
): Pick<Metadata, 'openGraph' | 'twitter'> {
  const images =
    input.images && input.images.length > 0
      ? input.images
      : [buildDefaultOgImage(input.siteName, input.siteSubtitle)];
  return {
    openGraph: pageOpenGraph({
      ...input,
      images,
    }),
    twitter: {
      card: 'summary_large_image',
      title: input.title,
      description: input.description,
      images,
    },
  };
}

export function buildBrowseHref(input: {
  search?: string;
  tagId?: number;
  sort?: 'latest' | 'popular';
  page?: number;
}): string {
  const params = new URLSearchParams();
  const search = input.search?.trim();
  if (search) params.set('search', search);
  if (input.tagId && input.tagId > 0) params.set('tag', String(input.tagId));
  if (input.sort === 'popular') params.set('sort', 'popular');
  if (input.page && input.page > 1) params.set('page', String(input.page));
  const query = params.toString();
  return query ? `/browse?${query}` : '/browse';
}

export function buildBrowseCanonicalPath(input: {
  search: string;
  tagId?: number;
  hasValidTag: boolean;
  sort: 'latest' | 'popular';
  page: number;
  withinRange: boolean;
}): string {
  if (input.search.trim() || (input.tagId && !input.hasValidTag)) {
    return '/browse';
  }
  return buildBrowseHref({
    tagId: input.hasValidTag ? input.tagId : undefined,
    sort: input.sort,
    page: input.withinRange ? input.page : 1,
  });
}

export function selectBrowseFilterTags<T extends { id: number; name: string }>(
  tags: readonly T[],
  activeTagId?: number,
  limit = 24,
): T[] {
  const valid = tags.filter((tag) => {
    const normalized = tag.name.trim().toLowerCase();
    return Boolean(normalized) && normalized !== 'add' && normalized !== 'remove';
  });
  const duplicateSuffix = /\s*\(\d+\)$/u;
  const primary = valid.filter((tag) => !duplicateSuffix.test(tag.name.trim()));
  const secondary = valid.filter((tag) => duplicateSuffix.test(tag.name.trim()));
  const ordered = [...primary, ...secondary];
  const selected = ordered.slice(0, Math.max(0, limit));
  if (activeTagId && !selected.some((tag) => tag.id === activeTagId)) {
    const active = valid.find((tag) => tag.id === activeTagId);
    if (active) {
      return [active, ...selected.slice(0, Math.max(0, limit - 1))];
    }
  }
  return selected;
}

export function mangaRankTitle(rank: string | undefined): string {
  switch (rank) {
    case 'day':
      return '漫画日榜';
    case 'week':
      return '漫画周榜';
    case 'month':
      return '漫画月榜';
    case 'all':
      return '漫画总榜';
    default:
      return '';
  }
}

export type BreadcrumbItem = { name: string; path: string };

/** schema.org BreadcrumbList so result snippets show the section a page belongs to. */
export function breadcrumbJsonLd(items: readonly BreadcrumbItem[]): Record<string, unknown> {
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: items.map((item, index) => ({
      '@type': 'ListItem',
      position: index + 1,
      name: item.name,
      item: absoluteUrl(item.path),
    })),
  };
}
