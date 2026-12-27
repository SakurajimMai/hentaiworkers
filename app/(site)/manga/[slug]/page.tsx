import { getSiteSeo } from '@/lib/server/site-metadata';
import Link from 'next/link';
import { notFound, permanentRedirect } from 'next/navigation';
import type { Metadata } from 'next';
import { MangaCard } from '@/components/MangaCard';
import { BannerAd } from '@/components/banner-ad';
import { getManga, isMangaEnabled, listMangas } from '@/lib/manga-client';
import { findMangaCatalogPage } from '@/lib/manga-service';
import { mangaChapterLabel } from '@/lib/manga-tags';
import { buildMangaListHref } from '@/components/manga-pagination';
import { MediaImage } from '@/components/media-image';
import { AspectRatio } from '@/components/ui/aspect-ratio';
import { HistoryBackLink } from '@/components/history-back-link';
import { IconArrowLeft, IconPlay } from '@/components/icons';
import { StructuredData } from '@/components/structured-data';
import {
  absoluteMediaUrl,
  breadcrumbJsonLd,
  buildMangaSeoDescription,
  cleanSeoText,
  isoDate,
  organizationEntityId,
  pageSocialMetadata,
  siteOrigin,
  websiteEntityId,
} from '@/lib/seo';
import { getIdentityService } from '@/lib/server/identity';
import { isMangaFavorite } from '@/lib/server/manga-favorites';
import { getMangaProgressForCurrentUser } from '@/lib/server/manga-progress';
import { getSystemSettingsService } from '@/lib/server/system';
import { MangaFavoriteButton } from '@/components/manga-favorite-button';

type Params = Promise<{ slug: string }>;

function formatDate(value: Date | null) {
  if (!value) return '-';
  return new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(value));
}

export async function generateMetadata({
  params,
}: {
  params: Params;
}): Promise<Metadata> {
  const { slug } = await params;
  if (!(await isMangaEnabled())) return { title: '漫画未开放', robots: { index: false, follow: false } };
  const manga = await getManga(slug);
  if (!manga) return { title: '漫画不存在', robots: { index: false, follow: false } };
  const seo = await getSiteSeo();
  const title = cleanSeoText(manga.title) || manga.title;
  const author = cleanSeoText(manga.author) || undefined;
  const summary = buildMangaSeoDescription({
    title,
    description: manga.description,
    author,
    tags: manga.tags,
    chapterCount: manga.chapters.length || manga.chapterCount,
    pageCount: manga.pageCount,
    siteName: seo.title,
  });
  const coverImage = absoluteMediaUrl(manga.coverUrl);
  return {
    title,
    description: summary.meta,
    authors: author ? [{ name: author }] : undefined,
    keywords: manga.tags.length ? manga.tags : undefined,
    alternates: { canonical: `/manga/${manga.id}` },
    ...pageSocialMetadata({
      siteName: seo.title,
      siteSubtitle: seo.subtitle,
      title,
      description: summary.meta,
      type: 'article',
      url: `/manga/${manga.id}`,
      images: coverImage ? [{ url: coverImage, alt: title }] : undefined,
    }),
  };
}

export default async function MangaDetailPage({ params }: { params: Params }) {
  const { slug } = await params;

  if (!(await isMangaEnabled())) {
    notFound();
  }

  const manga = await getManga(slug);
  if (!manga) notFound();
  if (slug !== String(manga.id)) permanentRedirect(`/manga/${manga.id}`);

  // Returning to page 1 loses the reader's place; link to the page this work is actually on.
  // In-app navigation still wins: HistoryBackLink compares paths and prefers router.back().
  const catalogHref = buildMangaListHref(await findMangaCatalogPage(manga.id));
  const firstChapter = manga.chapters[0]?.number;
  const user = await getIdentityService().getCurrentUser();
  const [favorited, savedProgress, adsConfig] = await Promise.all([
    user ? isMangaFavorite(manga.id) : Promise.resolve(false),
    user ? getMangaProgressForCurrentUser(manga.id) : Promise.resolve(null),
    getSystemSettingsService().getPublicAdsConfig().catch(() => null),
  ]);
  const resumeChapter = savedProgress
    && manga.chapters.some((chapter) => chapter.number === savedProgress.chapterNumber)
    ? savedProgress.chapterNumber
    : null;
  let recommendations: Awaited<ReturnType<typeof listMangas>>['data'] = [];
  try {
    const result = await listMangas({
      page: 1,
      limit: 7,
      tag: manga.tags[0],
    });
    recommendations = result.data.filter((item) => item.id !== manga.id).slice(0, 6);
    if (recommendations.length < 3) {
      const latest = await listMangas({ page: 1, limit: 7 });
      const seen = new Set(recommendations.map((item) => item.id));
      for (const item of latest.data) {
        if (item.id === manga.id || seen.has(item.id)) continue;
        recommendations.push(item);
        if (recommendations.length >= 6) break;
      }
    }
  } catch {
    // The work page remains usable if recommendations are temporarily unavailable.
  }

  const siteTitle = (await getSiteSeo().catch(() => ({ title: 'AnimeStream' }))).title || 'AnimeStream';
  const displayTitle = cleanSeoText(manga.title) || manga.title;
  const displayAuthor = cleanSeoText(manga.author) || null;
  const origin = siteOrigin();
  const summary = buildMangaSeoDescription({
    title: displayTitle,
    description: manga.description,
    author: displayAuthor,
    tags: manga.tags,
    chapterCount: manga.chapters.length || manga.chapterCount,
    pageCount: manga.pageCount,
    siteName: siteTitle,
  });

  return (
    <div className="page-shell py-7 sm:py-11 pb-20">
      <StructuredData
        data={{
          '@context': 'https://schema.org',
          '@type': 'Book',
          name: displayTitle,
          description: summary.full,
          image: absoluteMediaUrl(manga.coverUrl),
          numberOfPages: manga.pageCount > 0 ? manga.pageCount : undefined,
          url: `${origin}/manga/${manga.id}`,
          author: displayAuthor ? { '@type': 'Person', name: displayAuthor } : undefined,
          publisher: {
            '@type': 'Organization',
            '@id': organizationEntityId(origin),
            name: siteTitle,
          },
          genre: manga.tags.length ? manga.tags.slice(0, 10) : undefined,
          keywords: manga.tags.length ? manga.tags.join(', ') : undefined,
          dateModified: isoDate(manga.updatedAt),
          inLanguage: 'zh-CN',
          isFamilyFriendly: false,
          bookFormat: 'https://schema.org/GraphicNovel',
          isPartOf: {
            '@type': 'CollectionPage',
            name: `${siteTitle} 漫画目录`,
            url: `${origin}/manga`,
            isPartOf: { '@id': websiteEntityId(origin) },
          },
          ...(manga.chapters.length > 1
            ? {
                hasPart: manga.chapters.slice(0, 50).map((chapter) => ({
                  '@type': 'Chapter',
                  position: chapter.number,
                  name: mangaChapterLabel(chapter.number, chapter.title),
                  ...(chapter.pageCount > 0 ? { numberOfPages: chapter.pageCount } : {}),
                })),
              }
            : {}),
        }}
      />
      <StructuredData
        data={breadcrumbJsonLd([
          { name: '首页', path: '/' },
          { name: '漫画', path: '/manga' },
          { name: displayTitle, path: `/manga/${manga.id}` },
        ])}
      />
      <HistoryBackLink href={catalogHref} className="link-soft mb-7 gap-1.5 font-ui text-[12px]">
        <IconArrowLeft size={15} /> 漫画目录
      </HistoryBackLink>

      <div className="grid gap-7 sm:grid-cols-[190px_minmax(0,1fr)] sm:gap-10 lg:grid-cols-[230px_minmax(0,1fr)] lg:gap-14">
        <div className="mx-auto w-[min(48vw,190px)] shrink-0 sm:mx-0 sm:w-full lg:w-[230px]">
          <div className="poster-frame overflow-hidden rounded-2xl border border-border shadow-ink">
            <AspectRatio ratio={2 / 3}>
              <MediaImage
                src={manga.coverUrl}
                alt={manga.title}
                width={400}
                height={600}
                sizes="(max-width: 640px) 48vw, 230px"
                className="h-full w-full object-cover"
                variant="poster"
              />
            </AspectRatio>
          </div>
        </div>

        <div className="min-w-0 self-center">
          <p className="font-meta mb-3">作品详情</p>
          <h1 className="section-title max-w-3xl text-3xl text-ink sm:text-4xl lg:text-5xl">{displayTitle}</h1>
          {displayAuthor && (
            <p className="mt-4 font-ui text-[13px] text-soft">作者：<span className="font-medium text-ink">{displayAuthor}</span></p>
          )}
          {manga.tags.length > 0 && (
            <div className="mt-4 flex flex-wrap gap-2" aria-label="漫画标签">
              {manga.tags.map((tag) => (
                <Link
                  key={tag}
                  href={`/manga?tag=${encodeURIComponent(tag)}`}
                  className="rounded-full border border-border bg-card px-2.5 py-1 font-ui text-[11px] text-soft transition-colors hover:border-ink/20 hover:bg-secondary hover:text-ink"
                >
                  {tag}
                </Link>
              ))}
            </div>
          )}
          <p className="mt-5 max-w-2xl whitespace-pre-wrap font-ui text-[14px] leading-relaxed text-soft">
            {manga.description?.trim() ? manga.description.trim() : summary.full}
          </p>
          <div className="mt-7 flex flex-wrap items-center gap-x-7 gap-y-3 border-y border-border py-4">
            <div>
              <p className="font-meta text-[10px]">内容</p>
              <p className="mt-1 font-ui text-[14px] font-medium text-ink">P{manga.pageCount || '—'}</p>
            </div>
            <div>
              <p className="font-meta text-[10px]">更新</p>
              <p className="mt-1 font-ui text-[14px] font-medium text-ink">{formatDate(manga.updatedAt)}</p>
            </div>
          </div>

          <div className="mt-7 flex flex-wrap items-center gap-3">
            {resumeChapter != null ? (
              <>
                <Link
                  href={`/manga/${manga.id}/read/${resumeChapter}`}
                  className="btn-ink inline-flex min-h-11 !rounded-xl !px-5"
                >
                  <IconPlay size={13} />
                  继续阅读 第 {resumeChapter} 话
                </Link>
                {firstChapter != null && firstChapter !== resumeChapter && (
                  <Link
                    href={`/manga/${manga.id}/read/${firstChapter}`}
                    className="btn-ghost inline-flex min-h-11 !rounded-xl !px-4"
                  >
                    从第 {firstChapter} 话开始
                  </Link>
                )}
              </>
            ) : (
              firstChapter != null && (
                <Link
                  href={`/manga/${manga.id}/read/${firstChapter}`}
                  className="btn-ink inline-flex min-h-11 !rounded-xl !px-5"
                >
                  <IconPlay size={13} />
                  开始阅读
                </Link>
              )
            )}
            <MangaFavoriteButton
              mangaId={manga.id}
              favorited={favorited}
              returnTo={`/manga/${manga.id}`}
            />
          </div>
        </div>
      </div>

      {manga.chapters.length > 1 && (
        <nav aria-labelledby="chapter-list-title" className="mt-10">
          <div className="mb-4 flex items-baseline gap-3">
            <h2 id="chapter-list-title" className="section-title text-2xl text-ink">章节目录</h2>
            <span className="font-ui text-sm text-soft">共 {manga.chapters.length} 话</span>
          </div>
          <ol className="divide-y divide-border border-y border-border">
            {manga.chapters.map((chapter) => (
              <li key={chapter.id}>
                <Link
                  href={`/manga/${manga.id}/read/${chapter.number}`}
                  prefetch={false}
                  className="flex min-h-12 items-center justify-between gap-4 py-3 font-ui text-sm text-ink hover:bg-secondary"
                >
                  <span className="min-w-0 break-words">{mangaChapterLabel(chapter.number, chapter.title)}</span>
                  <span className="shrink-0 text-xs tabular-nums text-soft">{chapter.pageCount} 页</span>
                </Link>
              </li>
            ))}
          </ol>
        </nav>
      )}

      {adsConfig ? (
        <BannerAd
          placement="manga"
          desktopHtml={adsConfig.banners.manga.desktopHtml}
          mobileHtml={adsConfig.banners.manga.mobileHtml}
          className="mt-10"
        />
      ) : null}

      {recommendations.length > 0 && (
        <section className="mt-14 border-t border-border pt-8 sm:mt-20 sm:pt-10">
          <div className="mb-6 flex items-end justify-between gap-4">
            <div>
              <p className="font-meta mb-2">继续浏览</p>
              <h2 className="section-title text-2xl text-ink sm:text-3xl">推荐内容</h2>
            </div>
            <Link href="/manga" className="link-soft font-ui text-[12px]">
              查看全部
            </Link>
          </div>
          <div className="grid grid-cols-2 gap-x-3 gap-y-8 sm:grid-cols-3 sm:gap-x-4 sm:gap-y-10 md:grid-cols-4 lg:grid-cols-6">
            {recommendations.map((item) => (
              <MangaCard
                key={item.id}
                manga={{
                  id: item.id,
                  title: item.title,
                  coverUrl: item.coverUrl,
                  pageCount: item.pageCount,
                }}
              />
            ))}
          </div>
        </section>
      )}

    </div>
  );
}
