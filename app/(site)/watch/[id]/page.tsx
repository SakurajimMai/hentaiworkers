import { getSiteSeo } from '@/lib/server/site-metadata';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import type { Metadata } from 'next';
import { after } from 'next/server';
import { AnimeCard } from '@/components/AnimeCard';
import { BannerAd } from '@/components/banner-ad';
import { FavoriteButton } from '@/components/favorite-button';
import { HistoryBackLink } from '@/components/history-back-link';
import { IconArrowLeft, IconCalendar, IconEye } from '@/components/icons';
import { AspectRatio } from '@/components/ui/aspect-ratio';
import { WatchPlayer } from '@/components/watch-player';
import { BROWSE_CATALOG_PAGE_SIZE, getAnimeById, getSimilarAnimes } from '@/lib/anime-service';
import { recordAnimeView } from '@/lib/anime-views';
import {
  getFavoritesService,
  getIdentityService,
  getWatchProgressService,
} from '@/lib/server/identity';
import { getSystemSettingsService } from '@/lib/server/system';
import { StructuredData } from '@/components/structured-data';
import { MediaImage } from '@/components/media-image';
import { absoluteMediaUrl, breadcrumbJsonLd, isoDate, pageOpenGraph, siteOrigin } from '@/lib/seo';
import { formatCompactCount } from '@/lib/format-count';
import { getCatalogQueryService } from '@/lib/server/catalog';

export const dynamic = 'force-dynamic';

const JUNK_TAG_TOKENS = new Set(['add', 'remove']);

function filterDisplayTags<T extends { name: string }>(
  tags: readonly T[] | null | undefined,
): T[] {
  if (!tags?.length) return [];
  return tags.filter((tag) => {
    const normalized = tag.name.trim().toLowerCase();
    return normalized.length > 0 && !JUNK_TAG_TOKENS.has(normalized);
  });
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<Metadata> {
  const { id: idStr } = await params;
  const id = parseInt(idStr, 10);
  if (!Number.isFinite(id)) return { title: '作品不存在' };
  const anime = await getAnimeById(id);
  if (!anime) return { title: '作品不存在', robots: { index: false, follow: false } };
  const visibleTags = filterDisplayTags(anime.tags);
  const description = anime.description?.replace(/\\n/g, ' ').replace(/\s+/g, ' ').trim()
    || `在线观看 ${anime.title}，支持播放进度同步与收藏。`;
  return {
    title: anime.title,
    description: description.slice(0, 160),
    keywords: visibleTags.length ? visibleTags.map((tag) => tag.name) : undefined,
    alternates: { canonical: `/watch/${id}` },
    openGraph: pageOpenGraph({
      siteName: (await getSiteSeo()).title,
      title: anime.title,
      description: description.slice(0, 160),
      type: 'video.other',
      url: `/watch/${id}`,
      images: anime.cover ? [{ url: anime.cover, alt: anime.title }] : undefined,
    }),
    twitter: {
      card: 'summary_large_image',
      title: anime.title,
      description: description.slice(0, 160),
    },
  };
}

export default async function WatchPage({ params }: { params: Promise<{ id: string }> }) {
  const { id: idStr } = await params;
  const id = parseInt(idStr, 10);
  if (!Number.isFinite(id)) notFound();

  const anime = await getAnimeById(id);
  if (!anime) notFound();

  // Deferred so the deduped view write never delays the player response.
  after(recordAnimeView(id));

  const user = await getIdentityService().getCurrentUser();
  const [similar, favorited, progress, playerConfig, adsConfig] = await Promise.all([
    getSimilarAnimes(id),
    getFavoritesService().isFavorite(id),
    user ? getWatchProgressService().getMine(id) : Promise.resolve(null),
    getSystemSettingsService().getPublicPlayerConfig(),
    getSystemSettingsService().getPublicAdsConfig(),
  ]);
  const fanartList = anime.fanart
    ? anime.fanart.split(',').map((u) => u.trim()).filter(Boolean)
    : [];
  const visibleTags = filterDisplayTags(anime.tags);
  // Same rule as the manga detail page: fall back to the catalog page holding this work.
  const catalogPage = await getCatalogQueryService().findCatalogPage(id, BROWSE_CATALOG_PAGE_SIZE);
  const catalogHref = catalogPage > 1 ? `/browse?page=${catalogPage}` : '/browse';
  const watchUrl = `${siteOrigin()}/watch/${id}`;
  const videoUrl = absoluteMediaUrl(anime.videoUrl);
  const thumbnailUrl = absoluteMediaUrl(anime.cover);

  return (
    <div className="pb-20 sm:pb-24">
      <StructuredData
        data={{
          '@context': 'https://schema.org',
          '@type': 'VideoObject',
          name: anime.title,
          alternateName: [anime.titleJapanese, anime.titleEnglish].filter(Boolean),
          description: anime.description?.replace(/\\n/g, ' ').replace(/\s+/g, ' ').trim() || `在线观看 ${anime.title}`,
          thumbnailUrl: thumbnailUrl ? [thumbnailUrl] : undefined,
          // Google requires contentUrl or embedUrl for video results; the page itself is not an embed.
          contentUrl: videoUrl,
          uploadDate: isoDate(anime.createdAt),
          dateModified: isoDate(anime.updatedAt),
          url: watchUrl,
          inLanguage: 'ja',
          isFamilyFriendly: false,
          keywords: visibleTags.length ? visibleTags.map((tag) => tag.name).join(', ') : undefined,
          interactionStatistic: anime.viewCount != null
            ? {
                '@type': 'InteractionCounter',
                interactionType: { '@type': 'WatchAction' },
                userInteractionCount: anime.viewCount,
              }
            : undefined,
        }}
      />
      <StructuredData
        data={breadcrumbJsonLd([
          { name: '首页', path: '/' },
          { name: '里番', path: '/browse' },
          { name: anime.title, path: `/watch/${id}` },
        ])}
      />
      <div className="page-shell py-5 sm:py-8">
        <HistoryBackLink
          href={catalogHref}
          className="inline-flex items-center gap-2 rounded-full px-2.5 py-1.5 font-ui text-sm text-soft hover:bg-card hover:text-ink mb-5 transition"
        >
          <IconArrowLeft size={16} />
          返回里番馆
        </HistoryBackLink>

        <div className="overflow-hidden rounded-2xl border border-border bg-scrim shadow-ink">
          <AspectRatio ratio={16 / 9}>
            <WatchPlayer
              animeId={id}
              videoUrl={anime.videoUrl}
              poster={anime.cover}
              title={anime.title}
              cover={anime.cover}
              initialPositionSeconds={progress?.positionSeconds ?? 0}
              initialDurationSeconds={progress?.durationSeconds ?? 0}
              loggedIn={!!user}
              playerConfig={playerConfig}
            />
          </AspectRatio>
        </div>

        {progress && progress.positionSeconds > 5 && !progress.completed && (
          <p className="mt-3 font-meta text-[11px] normal-case tracking-normal text-muted-foreground">
            云端进度约 {Math.floor(progress.positionSeconds / 60)}:
            {String(Math.floor(progress.positionSeconds % 60)).padStart(2, '0')}
            {progress.durationSeconds > 0
              ? ` / ${Math.floor(progress.durationSeconds / 60)}:${String(Math.floor(progress.durationSeconds % 60)).padStart(2, '0')}`
              : ''}
            · 打开后将自动续播
          </p>
        )}

        <BannerAd
          placement="watch"
          {...adsConfig.banners.watch}
          className="mt-5"
        />

        <div className="mt-6 sm:mt-8 grid lg:grid-cols-3 gap-8 lg:gap-10">
          <div className="lg:col-span-2 space-y-8">
            <div className="space-y-3">
              <p className="font-meta">Now playing</p>
              <h1 className="section-title text-2xl sm:text-3xl text-ink">{anime.title}</h1>
              <div className="flex flex-wrap gap-x-3 font-ui text-sm text-soft">
                {anime.titleJapanese && <span>{anime.titleJapanese}</span>}
                {anime.titleEnglish && <span>{anime.titleEnglish}</span>}
              </div>
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <FavoriteButton
                  animeId={id}
                  favorited={favorited}
                  returnTo={`/watch/${id}`}
                />
                {anime.viewCount != null && (
                  <span className="inline-flex items-center gap-1.5 rounded-full bg-[hsl(var(--success-soft))] px-2.5 py-1 font-ui text-[11px] font-medium text-[hsl(var(--success))] tabular">
                    <IconEye size={12} />
                    {formatCompactCount(anime.viewCount)} 次播放
                  </span>
                )}
                {anime.createdAt && (
                  <span className="inline-flex items-center gap-1.5 rounded-full bg-accent-soft px-2.5 py-1 font-ui text-[11px] font-medium text-accent">
                    <IconCalendar size={12} />
                    {anime.createdAt.slice(0, 10)}
                  </span>
                )}
              </div>
            </div>

            <section className="border-t border-border pt-6">
              <h2 className="font-meta mb-3">简介</h2>
              <p className="font-ui text-[14px] leading-[1.7] text-foreground/90 whitespace-pre-line max-w-prose">
                {anime.description
                  ? anime.description.replace(/\\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
                  : '暂无简介'}
              </p>
            </section>

            {fanartList.length > 0 && (
              <section className="border-t border-border pt-6 space-y-4">
                <h2 className="section-title text-lg text-ink">剧照</h2>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                  {fanartList.map((url, index) => (
                    <div key={index} className="aspect-video overflow-hidden rounded-xl border border-border">
                      <MediaImage
                        src={url}
                        alt={`${anime.title} 剧照 ${index + 1}`}
                        className="h-full w-full object-cover"
                        variant="wide"
                      />
                    </div>
                  ))}
                </div>
              </section>
            )}

            {similar.length > 0 && (
              <section className="border-t border-border pt-6 space-y-4">
                <h2 className="section-title text-lg text-ink">相关推荐</h2>
                <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3 sm:gap-4">
                  {similar.map((s) => (
                    <AnimeCard key={s.id} anime={s} />
                  ))}
                </div>
              </section>
            )}
          </div>

          <aside>
            {visibleTags.length > 0 && (
              <div className="surface-panel p-5 lg:sticky lg:top-20">
                <h2 className="font-meta mb-3">里番标签</h2>
                <div className="flex flex-wrap gap-1.5">
                  {visibleTags.map((tag, i) => {
                    const pastels = [
                      'bg-secondary text-secondary-foreground',
                      'bg-[hsl(var(--success-soft))] text-[hsl(var(--success))]',
                      'bg-accent-soft text-accent',
                      'bg-[hsl(var(--danger-soft))] text-danger',
                    ];
                    return (
                      <Link
                        key={tag.id}
                        href={`/browse?tag=${tag.id}`}
                        className={`inline-flex rounded-full px-2.5 py-1 font-ui text-[11px] font-medium ${pastels[i % pastels.length]}`}
                      >
                        {tag.name}
                      </Link>
                    );
                  })}
                </div>
              </div>
            )}
          </aside>
        </div>
      </div>
    </div>
  );
}
