import { getSiteSeo } from '@/lib/server/site-metadata';
import Link from 'next/link';
import type { Metadata } from 'next';
import { Suspense, cache } from 'react';
import { AnimeCard } from '@/components/AnimeCard';
import { IconClock, IconTrendingUp } from '@/components/icons';
import { FeedAdCard } from '@/components/feed-ad-card';
import { Pagination } from '@/components/pagination';
import { BROWSE_CATALOG_PAGE_SIZE, listAnimes, listTags, type SortType } from '@/lib/anime-service';
import { StructuredData } from '@/components/structured-data';
import {
  breadcrumbJsonLd,
  buildBrowseCanonicalPath,
  buildBrowseHref,
  cleanSeoText,
  collectionPageJsonLd,
  followOnlyRobots,
  indexableRobots,
  pageSocialMetadata,
} from '@/lib/seo';
import {
  extractScraperCollisionBaseTagName,
  isScraperCollisionTagName,
  isScraperJunkTagName,
} from '@/lib/sitemap';
import {
  interleaveFeedAds,
  withSmartlinkFallback,
} from '@/lib/server/system/domain/ads-settings-form';
import { htmlAdDocumentPath } from '@/lib/html-ad-document';
import { getSystemSettingsService } from '@/lib/server/system';

export const revalidate = 60;

type BrowseSearchParams = Record<string, string | string[] | undefined>;

function parseTagId(sp: BrowseSearchParams): number | undefined {
  const raw = typeof sp.tag === 'string' ? sp.tag : Array.isArray(sp.tag) ? sp.tag[0] : undefined;
  const id = raw ? parseInt(raw, 10) : NaN;
  return Number.isFinite(id) && id > 0 ? id : undefined;
}

type ResolvedBrowseTag = Readonly<{
  name: string;
  isJunk: boolean;
  isCollision: boolean;
  canonicalTagId?: number;
}>;

/**
 * Resolve the human name from the id alone. `?tagName=` is never trusted: it decides the title,
 * the description and the JSON-LD, so honouring it would let any URL mint an indexable page for a
 * tag that does not exist. Numbered scraper duplicates such as `1080p (1)` remain viewable for
 * users but canonicalise onto the primary tag (`1080p`) and stay `noindex, follow`.
 */
const resolveTagInfo = cache(async (tagId: number | undefined): Promise<ResolvedBrowseTag | null> => {
  if (!tagId) return null;
  try {
    const allTags = await listTags();
    const matched = allTags.find((tag) => tag.id === tagId);
    if (!matched) return null;
    const trimmedName = cleanSeoText(matched.name);
    if (isScraperJunkTagName(trimmedName)) {
      return { name: '', isJunk: true, isCollision: false };
    }
    const baseName = extractScraperCollisionBaseTagName(trimmedName);
    if (baseName) {
      const baseTag = allTags.find(
        (candidate) =>
          !isScraperCollisionTagName(candidate.name)
          && cleanSeoText(candidate.name).toLowerCase() === baseName.toLowerCase(),
      );
      return {
        name: trimmedName,
        isJunk: false,
        isCollision: true,
        canonicalTagId: baseTag?.id,
      };
    }
    return {
      name: trimmedName,
      isJunk: false,
      isCollision: false,
      canonicalTagId: matched.id,
    };
  } catch (error) {
    console.error('resolveTagInfo failed', error);
    return null;
  }
});

/** Listing data is read by both generateMetadata and the page; share one query per request. */
const loadBrowsePage = cache((page: number, search: string, tagId: number, sort: SortType) =>
  listAnimes({
    page,
    limit: BROWSE_CATALOG_PAGE_SIZE,
    search: search || undefined,
    tagId: tagId > 0 ? tagId : undefined,
    sort,
  }));

export async function generateMetadata({
  searchParams,
}: {
  searchParams: Promise<BrowseSearchParams>;
}): Promise<Metadata> {
  const sp = await searchParams;
  const search = typeof sp.search === 'string' ? sp.search.trim() : '';
  const tagId = parseTagId(sp);
  const tagInfo = await resolveTagInfo(tagId);
  const tag = tagInfo && !tagInfo.isJunk ? tagInfo.name : '';
  const hasValidTag = Boolean(tagId && tag);
  const isIndexableTag = Boolean(hasValidTag && !tagInfo?.isCollision);
  const sort: SortType = sp.sort === 'popular' ? 'popular' : 'latest';
  const popular = sort === 'popular';
  const page = Math.max(1, parseInt(String(sp.page || '1'), 10) || 1);
  // A page past the end renders an empty grid, so it must not be offered as its own landing page.
  const withinRange =
    page === 1 ||
    (await loadBrowsePage(page, search, tagId ?? 0, sort)
      .then((data) => page <= Math.max(1, data.pagination.totalPages))
      .catch(() => false));
  const pageSuffix = page > 1 && withinRange ? `（第 ${page} 页）` : '';
  const title = search
    ? `搜索：${search}`
    : hasValidTag
      ? `${tag} · 里番${pageSuffix}`
      : tagId
        ? '里番目录'
        : popular
          ? `热门里番${pageSuffix}`
          : `最近更新里番${pageSuffix}`;
  const seo = await getSiteSeo().catch(() => ({ title: 'AnimeStream', subtitle: '里番与漫画' }));
  const brand = seo.title || 'AnimeStream';
  const description = search
    ? `在 ${brand} 中搜索包含“${search}”的里番视频。`
    : hasValidTag
      ? `浏览 ${brand} 的「${tag}」标签作品。`
      : popular
        ? `浏览 ${brand} 里番片库中近期受欢迎的作品。`
        : `浏览 ${brand} 里番片库的最近更新内容。`;
  const canonical = buildBrowseCanonicalPath({
    search,
    tagId,
    canonicalTagId: hasValidTag ? tagInfo?.canonicalTagId : undefined,
    hasValidTag: Boolean(hasValidTag && (!tagInfo?.isCollision || tagInfo.canonicalTagId)),
    sort,
    page,
    withinRange,
  });
  // Unknown, junk, or numbered collision tags must not compete with canonical catalog/tag pages.
  const indexable = !search && (!tagId || isIndexableTag) && withinRange;
  return {
    title,
    description,
    alternates: { canonical },
    ...pageSocialMetadata({
      siteName: brand,
      siteSubtitle: seo.subtitle,
      title,
      description,
      type: 'website',
      url: canonical,
    }),
    robots: indexable ? indexableRobots : followOnlyRobots,
  };
}

export default async function BrowsePage({
  searchParams,
}: {
  searchParams: Promise<BrowseSearchParams>;
}) {
  const sp = await searchParams;
  const page = Math.max(1, parseInt(String(sp.page || '1'), 10) || 1);
  const search = typeof sp.search === 'string' ? sp.search.trim() : '';
  const tagId = parseTagId(sp);
  const tagInfo = await resolveTagInfo(tagId);
  const tagName = tagInfo && !tagInfo.isJunk ? tagInfo.name || undefined : undefined;
  const hasValidTag = Boolean(tagId && tagName);
  const sort: SortType = sp.sort === 'popular' ? 'popular' : 'latest';

  let data: Awaited<ReturnType<typeof listAnimes>> | null = null;
  let hasError = false;
  try {
    data = await loadBrowsePage(page, search, tagId ?? 0, sort);
  } catch {
    hasError = true;
  }

  const withinRange = page === 1 || Boolean(data && page <= Math.max(1, data.pagination.totalPages));
  const outOfRange = Boolean(data && page > 1 && page > Math.max(1, data.pagination.totalPages));

  const heading = search
    ? `「${search}」`
    : hasValidTag
      ? tagName!
      : tagId
        ? '里番目录'
        : sort === 'popular'
          ? '热门'
          : '最近更新';

  const canonicalPath = buildBrowseCanonicalPath({
    search,
    tagId,
    canonicalTagId: hasValidTag ? tagInfo?.canonicalTagId : undefined,
    hasValidTag: Boolean(hasValidTag && (!tagInfo?.isCollision || tagInfo.canonicalTagId)),
    sort,
    page,
    withinRange,
  });

  const qs = (next: { search?: string; tagId?: number; sort?: SortType; page?: number }) =>
    buildBrowseHref({
      search: search || undefined,
      tagId: hasValidTag ? tagId : undefined,
      sort,
      page: 1,
      ...next,
    });

  const adsConfig = data && data.data.length > 0
    ? await getSystemSettingsService().getPublicAdsConfig()
    : null;
  const feedSlots = adsConfig
    ? withSmartlinkFallback(adsConfig.feedSlots, adsConfig.smartlinkUrl)
    : [];
  const slots = data
    ? interleaveFeedAds(data.data, feedSlots, (item) => String(item.id))
    : null;

  const siteTitle = (await getSiteSeo().catch(() => ({ title: 'AnimeStream' }))).title || 'AnimeStream';

  return (
    <div className="pb-20 sm:pb-24">
      <div className="page-shell max-w-6xl pt-8 sm:pt-12">
        <StructuredData
          data={collectionPageJsonLd({
            name: `${heading} · ${siteTitle}`,
            description: tagName
              ? `${siteTitle}「${tagName}」标签下的里番作品。`
              : sort === 'popular'
                ? `${siteTitle} 里番片库热门作品排行目录。`
                : `${siteTitle} 里番视频目录，支持按最新更新、热门程度和标签浏览。`,
            path: canonicalPath,
            totalItems: data?.pagination.total,
            pageOffset: ((data?.pagination.page ?? page) - 1) * BROWSE_CATALOG_PAGE_SIZE,
            items: data?.data.map((anime) => ({
              name: anime.title,
              path: `/watch/${anime.id}`,
              image: anime.cover,
            })),
          })}
        />
        <StructuredData
          data={breadcrumbJsonLd(
            tagName && hasValidTag
              ? [
                  { name: '首页', path: '/' },
                  { name: '里番', path: '/browse' },
                  { name: tagName, path: canonicalPath },
                ]
              : [
                  { name: '首页', path: '/' },
                  { name: sort === 'popular' ? '热门里番' : '里番', path: canonicalPath },
                ],
          )}
        />
        <header className="mb-8 sm:mb-10 border-b border-border pb-6">
          <div className="flex flex-col sm:flex-row sm:items-end gap-5">
            <div className="flex-1 min-w-0">
              {tagName ? <p className="font-meta mb-2">里番标签</p> : null}
              <h1 className="section-title text-3xl sm:text-4xl text-ink">{heading}</h1>
              {(tagId || search) && (
                <p className="mt-3">
                  <Link href="/browse" className="link-soft font-ui text-[13px]">
                    查看全部里番
                  </Link>
                </p>
              )}
            </div>
            <div className="inline-flex self-start sm:self-auto items-center gap-1 rounded-full border border-border bg-card p-1 shadow-sm">
              <Link
                href={qs({ sort: 'latest' })}
                aria-current={sort === 'latest' ? 'page' : undefined}
                className={`inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 font-ui text-[12px] font-medium transition-all ${
                  sort === 'latest' ? 'bg-primary text-primary-foreground shadow-sm' : 'text-soft hover:text-ink hover:bg-secondary'
                }`}
              >
                <IconClock size={13} />
                最近更新
              </Link>
              <Link
                href={qs({ sort: 'popular' })}
                aria-current={sort === 'popular' ? 'page' : undefined}
                className={`inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 font-ui text-[12px] font-medium transition-all ${
                  sort === 'popular' ? 'bg-primary text-primary-foreground shadow-sm' : 'text-soft hover:text-ink hover:bg-secondary'
                }`}
              >
                <IconTrendingUp size={13} />
                热门
              </Link>
            </div>
          </div>
        </header>

        {hasError && (
          <div className="notice-error !text-sm !py-4">
            里番列表加载失败，请稍后刷新重试。
          </div>
        )}

        {data && data.data.length === 0 && (
          <div className="surface-panel max-w-xl mx-auto px-6 py-12 text-center sm:px-10">
            <p className="font-meta mb-2 text-soft">Catalog</p>
            <h2 className="section-title text-2xl text-ink">
              {outOfRange && data.pagination.total > 0
                ? '这一页没有更多里番了'
                : tagId && !hasValidTag
                  ? '未找到该里番标签'
                  : search || hasValidTag
                    ? '没有找到相关里番'
                    : '暂时还没有上架里番'}
            </h2>
            <p className="mt-2 font-ui text-sm text-soft leading-relaxed">
              {outOfRange && data.pagination.total > 0
                ? `当前共有 ${data.pagination.totalPages} 页内容，请返回第一页继续浏览。`
                : tagId && !hasValidTag
                  ? '该标签不存在或暂无上架作品，你可以浏览全部上架内容。'
                  : search || hasValidTag
                    ? '试试换个关键词或标签，或浏览全部上架内容。'
                    : '作品上架后会自动展示在这里。'}
            </p>
            <div className="mt-6 flex justify-center">
              <Link
                href={outOfRange && data.pagination.total > 0 ? qs({ page: 1 }) : '/browse'}
                className="btn-ink inline-flex"
              >
                {outOfRange && data.pagination.total > 0 ? '返回第一页' : '查看全部里番'}
              </Link>
            </div>
          </div>
        )}

        {data && data.data.length > 0 && slots && (
          <>
            <h2 className="sr-only">作品列表</h2>
            <div className="grid grid-cols-2 gap-x-3 gap-y-7 sm:grid-cols-3 sm:gap-x-4 md:grid-cols-5 md:gap-y-8">
              {slots.map((slot) =>
                slot.type === 'ad' ? (
                  <FeedAdCard
                    key={slot.key}
                    html={slot.ad.html}
                    href={slot.ad.href}
                    width={slot.ad.width}
                    height={slot.ad.height}
                    documentSrc={htmlAdDocumentPath({ kind: 'feed', id: slot.adIndex })}
                  />
                ) : (
                  <AnimeCard key={slot.key} anime={slot.item} />
                ),
              )}
            </div>
            <div className="flex justify-center pt-12">
              <Suspense fallback={null}>
                <Pagination page={data.pagination.page} totalPages={data.pagination.totalPages} />
              </Suspense>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
