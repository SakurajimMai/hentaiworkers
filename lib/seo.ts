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

export function organizationEntityId(origin = siteOrigin()): string {
  return `${origin.replace(/\/+$/, '')}/#organization`;
}

export function websiteEntityId(origin = siteOrigin()): string {
  return `${origin.replace(/\/+$/, '')}/#website`;
}

/** Normalize raw DB strings for titles, headings, alt text, and JSON-LD fields. */
export function cleanSeoText(value: string | null | undefined): string {
  if (!value) return '';
  return value.replace(/\\n/g, ' ').replace(/\s+/g, ' ').trim();
}

export function truncateMetaDescription(value: string, maxLength = 160): string {
  const cleaned = cleanSeoText(value);
  if (cleaned.length <= maxLength) return cleaned;
  const sliced = cleaned.slice(0, Math.max(1, maxLength - 1)).replace(/[，、；：,\s]+$/u, '');
  return `${sliced}…`;
}

export type SynthesizedSeoDescription = Readonly<{
  meta: string;
  full: string;
  isFallback: boolean;
}>;

const RICH_DESCRIPTION_MIN_LENGTH = 28;

/**
 * Build a factual, keyword-complete summary for an anime detail page.
 * Uses the stored synopsis when substantial, or composes a truthful description from title,
 * original Japanese title, release year, and verified tags so pages without prose synopses
 * remain informative to search snippets and AI search engines.
 */
export function buildAnimeSeoDescription(input: {
  title: string;
  titleJapanese?: string | null;
  titleEnglish?: string | null;
  description?: string | null;
  tags?: readonly string[];
  releaseYear?: number | null;
  releaseDate?: string | null;
  siteName?: string;
}): SynthesizedSeoDescription {
  const title = cleanSeoText(input.title) || '未命名作品';
  const rawDesc = cleanSeoText(input.description);
  if (rawDesc.length >= RICH_DESCRIPTION_MIN_LENGTH) {
    return {
      meta: truncateMetaDescription(rawDesc, 160),
      full: rawDesc,
      isFallback: false,
    };
  }

  const brand = cleanSeoText(input.siteName) || SITE_NAME;
  const jp = cleanSeoText(input.titleJapanese);
  const en = cleanSeoText(input.titleEnglish);
  const altTitle = jp && jp !== title ? jp : en && en !== title ? en : '';
  const year =
    input.releaseYear && Number.isFinite(input.releaseYear)
      ? `${input.releaseYear} 年`
      : cleanSeoText(input.releaseDate).slice(0, 4).match(/^\d{4}$/)
        ? `${cleanSeoText(input.releaseDate).slice(0, 4)} 年`
        : '';
  const tags = (input.tags ?? []).map(cleanSeoText).filter(Boolean).slice(0, 5);

  const clauses: string[] = [
    `在 ${brand} 在线观看${year ? `${year}里番作品` : '里番视频'}《${title}》${altTitle ? `（${altTitle}）` : ''}。`,
  ];
  if (rawDesc) {
    clauses.push(/[.。!！?？]$/u.test(rawDesc) ? rawDesc : `${rawDesc}。`);
  }
  if (tags.length > 0) {
    clauses.push(`收录标签涵盖${tags.join('、')}等题材分类。`);
  }
  clauses.push('支持高清托管 MP4 流畅播放、跨设备观看进度同步与个人片单收藏。');

  const full = clauses.join('');
  return {
    meta: truncateMetaDescription(full, 160),
    full,
    isFallback: true,
  };
}

/**
 * Build a factual, entity-rich summary for a manga detail page.
 * Most catalog manga rows carry structured metadata (author, tags, chapter/page counts) without
 * a prose synopsis; synthesizing a truthful summary avoids 20-char thin meta descriptions and
 * empty `Book.description` fields for search engines and LLM retrieval.
 */
export function buildMangaSeoDescription(input: {
  title: string;
  description?: string | null;
  author?: string | null;
  tags?: readonly string[];
  chapterCount?: number | null;
  pageCount?: number | null;
  siteName?: string;
}): SynthesizedSeoDescription {
  const title = cleanSeoText(input.title) || '未命名漫画';
  const rawDesc = cleanSeoText(input.description);
  if (rawDesc.length >= RICH_DESCRIPTION_MIN_LENGTH) {
    return {
      meta: truncateMetaDescription(rawDesc, 160),
      full: rawDesc,
      isFallback: false,
    };
  }

  const brand = cleanSeoText(input.siteName) || SITE_NAME;
  const author = cleanSeoText(input.author);
  const tags = (input.tags ?? []).map(cleanSeoText).filter(Boolean).slice(0, 5);
  const chapters = input.chapterCount && input.chapterCount > 1 ? `共 ${input.chapterCount} 话` : '';
  const pages = input.pageCount && input.pageCount > 0 ? `${chapters ? '、' : '共 '}${input.pageCount} 页` : '';
  const spec = chapters || pages ? `（${chapters}${pages}高清图源）` : '';

  const clauses: string[] = [
    `在 ${brand} 在线阅读${author ? `由 ${author} 创作的` : ''}漫画《${title}》${spec}。`,
  ];
  if (rawDesc) {
    clauses.push(/[.。!！?？]$/u.test(rawDesc) ? rawDesc : `${rawDesc}。`);
  }
  if (tags.length > 0) {
    clauses.push(`作品标签包含${tags.join('、')}等内容分类。`);
  }
  clauses.push('支持章节目录快速跳转、连续翻页阅读与跨设备阅读进度同步。');

  const full = clauses.join('');
  return {
    meta: truncateMetaDescription(full, 160),
    full,
    isFallback: true,
  };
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
  canonicalTagId?: number;
  hasValidTag: boolean;
  sort: 'latest' | 'popular';
  page: number;
  withinRange: boolean;
}): string {
  if (input.search.trim() || (input.tagId && !input.hasValidTag)) {
    return '/browse';
  }
  const effectiveTagId = input.canonicalTagId ?? (input.hasValidTag ? input.tagId : undefined);
  const redirectedToCanonicalTag =
    Boolean(input.canonicalTagId && input.tagId && input.canonicalTagId !== input.tagId);
  return buildBrowseHref({
    tagId: effectiveTagId,
    sort: input.sort,
    page: !redirectedToCanonicalTag && input.withinRange ? input.page : 1,
  });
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
      name: cleanSeoText(item.name),
      item: absoluteUrl(item.path),
    })),
  };
}

export function homeEntityGraphJsonLd(input: {
  siteUrl: string;
  title: string;
  subtitle?: string;
  description: string;
  telegramUrl?: string;
}): Record<string, unknown> {
  const origin = input.siteUrl.replace(/\/+$/, '');
  const brand = cleanSeoText(input.title) || SITE_NAME;
  const subtitle = cleanSeoText(input.subtitle);
  const sameAs: string[] = [];
  const rawTelegram = input.telegramUrl?.trim() ?? '';
  if (/^https?:\/\//i.test(rawTelegram)) {
    sameAs.push(rawTelegram);
  } else if (/^@[A-Za-z0-9_]{4,}$/.test(rawTelegram)) {
    sameAs.push(`https://t.me/${rawTelegram.slice(1)}`);
  }

  return {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'Organization',
        '@id': organizationEntityId(origin),
        name: brand,
        url: origin,
        description: cleanSeoText(input.description),
        logo: {
          '@type': 'ImageObject',
          url: `${origin}/brand/animestream-icon-512.png`,
          width: 512,
          height: 512,
        },
        ...(sameAs.length > 0 ? { sameAs } : {}),
      },
      {
        '@type': 'WebSite',
        '@id': websiteEntityId(origin),
        name: brand,
        ...(subtitle ? { alternateName: subtitle } : {}),
        description: cleanSeoText(input.description),
        url: origin,
        inLanguage: SITE_LANGUAGE,
        isFamilyFriendly: false,
        publisher: { '@id': organizationEntityId(origin) },
        potentialAction: {
          '@type': 'SearchAction',
          target: `${origin}/search?q={search_term_string}`,
          'query-input': 'required name=search_term_string',
        },
      },
    ],
  };
}

export type CollectionListItemInput = Readonly<{
  name: string;
  path: string;
  image?: string | null;
}>;

export function collectionPageJsonLd(input: {
  name: string;
  description: string;
  path: string;
  totalItems?: number;
  pageOffset?: number;
  items?: readonly CollectionListItemInput[];
}): Record<string, unknown> {
  const origin = siteOrigin();
  const offset = Math.max(0, input.pageOffset ?? 0);
  const listItems = (input.items ?? []).slice(0, 20).map((item, index) => {
    const img = absoluteMediaUrl(item.image);
    return {
      '@type': 'ListItem',
      position: offset + index + 1,
      url: absoluteUrl(item.path),
      name: cleanSeoText(item.name),
      ...(img ? { image: img } : {}),
    };
  });

  return {
    '@context': 'https://schema.org',
    '@type': 'CollectionPage',
    name: cleanSeoText(input.name),
    description: cleanSeoText(input.description),
    url: absoluteUrl(input.path),
    inLanguage: SITE_LANGUAGE,
    isFamilyFriendly: false,
    isPartOf: { '@id': websiteEntityId(origin) },
    ...(listItems.length > 0
      ? {
          mainEntity: {
            '@type': 'ItemList',
            itemListOrder: 'https://schema.org/ItemListOrderDescending',
            numberOfItems: input.totalItems ?? listItems.length,
            itemListElement: listItems,
          },
        }
      : {}),
  };
}

export function webPageJsonLd(input: {
  name: string;
  description: string;
  path: string;
}): Record<string, unknown> {
  const origin = siteOrigin();
  return {
    '@context': 'https://schema.org',
    '@type': 'WebPage',
    name: cleanSeoText(input.name),
    description: cleanSeoText(input.description),
    url: absoluteUrl(input.path),
    inLanguage: SITE_LANGUAGE,
    isPartOf: { '@id': websiteEntityId(origin) },
    publisher: { '@id': organizationEntityId(origin) },
  };
}
