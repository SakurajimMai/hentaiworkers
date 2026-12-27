import { getSiteSeo } from '@/lib/server/site-metadata';
import { siteSeoTitle } from '@/lib/site-seo';
import { homeEntityGraphJsonLd, pageSocialMetadata } from '@/lib/seo';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { AnimeCard } from '@/components/AnimeCard';
import { BannerAd } from '@/components/banner-ad';
import { FeedAdCard } from '@/components/feed-ad-card';
import { GuestContinueWatching } from '@/components/continue-watching-client';
import { HeroCarousel, type HeroItem } from '@/components/hero-carousel';
import { HorizontalCarousel } from '@/components/horizontal-carousel';
import { horizontalCarouselItemClass } from '@/components/horizontal-carousel-model';
import { MangaCard } from '@/components/MangaCard';
import { MediaImage } from '@/components/media-image';
import { getAnimeById, listAnimes, recommendFromSeeds } from '@/lib/anime-service';
import { isMangaEnabled, listMangas } from '@/lib/manga-client';
import {
  createPublicReadCache,
  publicReadCacheKey,
} from '@/lib/server/shared/stale-read-cache';
import {
  getFavoritesService,
  getIdentityService,
  getWatchProgressService,
} from '@/lib/server/identity';
import { getSystemSettingsService } from '@/lib/server/system';
import {
  interleaveFeedAds,
  withSmartlinkFallback,
} from '@/lib/server/system/domain/ads-settings-form';
import {
  effectiveHeroSlides,
  toPublicAdsConfig,
  type FeedAdSlot,
} from '@/lib/server/system/domain/settings';
import { htmlAdDocumentPath } from '@/lib/html-ad-document';
import { StructuredData } from '@/components/structured-data';
import { resolveSiteUrl } from '@/lib/site-url';
import type { Metadata } from 'next';

export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  const seo = await getSiteSeo();
  const title = siteSeoTitle(seo);
  return {
    alternates: { canonical: '/' },
    ...pageSocialMetadata({
      title,
      siteName: seo.title,
      siteSubtitle: seo.subtitle,
      description: seo.description,
      url: '/',
    }),
  };
}

const heroAnimeCache = createPublicReadCache<Awaited<ReturnType<typeof getAnimeById>>>(64);

function getCachedHeroAnime(animeId: number) {
  return heroAnimeCache.get(publicReadCacheKey(['hero-anime', animeId]), () =>
    getAnimeById(animeId),
  );
}

export default async function HomePage() {
  let popular: Awaited<ReturnType<typeof listAnimes>>['data'] = [];
  let latest: Awaited<ReturnType<typeof listAnimes>>['data'] = [];
  let hero: HeroItem[] = [];
  let heroIntervalSeconds = 7;
  let continueWatching: Array<{
    animeId: number;
    title: string;
    cover: string | null;
    positionSeconds: number;
    durationSeconds: number;
    completed: boolean;
  }> = [];
  let forYou: Awaited<ReturnType<typeof recommendFromSeeds>> = [];
  let mangas: Awaited<ReturnType<typeof listMangas>>['data'] = [];
  let loggedIn = false;
  let error: string | null = null;
  let feedSlots: FeedAdSlot[] = [];
  let homeBanner = { desktopHtml: '', mobileHtml: '' };
  let telegramUrl = '';

  try {
    const user = await getIdentityService().getCurrentUser();
    loggedIn = !!user;
    const mangaPromise = isMangaEnabled()
      .then((enabled) => (enabled ? listMangas({ page: 1, limit: 8 }) : null))
      .then((result) => result?.data ?? [])
      .catch(() => [] as Awaited<ReturnType<typeof listMangas>>['data']);
    const [pop, lat, progress, favoritesPage, mangaData, system] = await Promise.all([
      listAnimes({ page: 1, limit: 12, sort: 'popular' }),
      listAnimes({ page: 1, limit: 18, sort: 'latest' }),
      user ? getWatchProgressService().listMine(24) : Promise.resolve([]),
      user ? getFavoritesService().listMinePage(1, 100) : Promise.resolve(null),
      mangaPromise,
      getSystemSettingsService().getSettings(),
    ]);
    popular = pop.data;
    latest = lat.data;
    mangas = mangaData;
    heroIntervalSeconds = system.hero.intervalSeconds;
    telegramUrl = system.site.telegramUrl;
    const publicAds = toPublicAdsConfig(system);
    feedSlots = withSmartlinkFallback(publicAds.feedSlots, publicAds.smartlinkUrl);
    homeBanner = publicAds.banners.home;
    continueWatching = progress.filter((p) => !p.completed && p.positionSeconds > 5);
    const completedIds = progress.filter((p) => p.completed).map((p) => p.animeId);
    const favorites = favoritesPage?.items ?? [];
    const seedIds = [
      ...favorites.map((f) => f.id),
      ...progress.map((p) => p.animeId),
    ];
    const forYouPromise = seedIds.length
      ? recommendFromSeeds(seedIds, {
          excludeIds: [...completedIds, ...seedIds],
          limit: 12,
        })
      : Promise.resolve([] as Awaited<ReturnType<typeof recommendFromSeeds>>);
    const slides = effectiveHeroSlides(system.hero);
    const heroPromise: Promise<HeroItem[]> = slides.length
      ? Promise.all(
          slides.map(async (slide, index): Promise<HeroItem | null> => {
            if (slide.kind === 'custom') {
              return {
                id: `custom-${index}`,
                title: slide.title || '精选推荐',
                description: slide.description || null,
                imageUrl: slide.imageUrl || null,
                href: slide.linkUrl || '/browse',
                ctaLabel: '查看',
              };
            }
            if (!slide.animeId) return null;
            const anime = await getCachedHeroAnime(slide.animeId);
            if (!anime) return null;
            return {
              id: anime.id,
              title: slide.title || anime.title,
              titleJapanese: anime.titleJapanese,
              description: slide.description || anime.description,
              cover: anime.cover,
              fanart: anime.fanart,
              imageUrl: slide.imageUrl || null,
              href: slide.linkUrl || undefined,
            };
          }),
        ).then((resolved) => resolved.filter((item): item is HeroItem => item !== null))
      : Promise.all(
          lat.data.slice(0, 6).map(async (summary): Promise<HeroItem> => {
            const anime = await getCachedHeroAnime(summary.id).catch(() => null);
            if (!anime) {
              return {
                id: summary.id,
                title: summary.title,
                cover: summary.cover,
              };
            }
            return {
              id: anime.id,
              title: anime.title,
              titleJapanese: anime.titleJapanese,
              description: anime.description,
              cover: anime.cover,
              fanart: anime.fanart,
            };
          }),
        );
    [forYou, hero] = await Promise.all([forYouPromise, heroPromise]);
  } catch {
    error = '加载失败';
  }

  const siteUrl = resolveSiteUrl(process.env.SITE_URL);
  const seo = await getSiteSeo();

  return (
    <div className="pb-20 sm:pb-24">
      <StructuredData
        data={homeEntityGraphJsonLd({
          siteUrl,
          title: seo.title,
          subtitle: seo.subtitle,
          description: seo.description,
          telegramUrl,
        })}
      />
      <div className="page-shell pt-3 sm:pt-4">
        <h1 className="sr-only">{siteSeoTitle(seo)}</h1>
        <div className="space-y-14 sm:space-y-16">
        {error && (
          <div className="notice-error !text-sm">
            精选内容暂时加载异常，请稍后刷新重试。
          </div>
        )}

        {!error && popular.length === 0 && latest.length === 0 && (
          <div className="empty-state">
            <p className="font-meta mb-2">Catalog</p>
            <p className="section-title text-2xl text-ink">片库还是空的</p>
            <p className="mt-2 font-ui text-sm text-soft max-w-md mx-auto leading-relaxed">
              管理员可在后台新建或上架作品。
            </p>
            <div className="mt-6 flex flex-wrap justify-center gap-2">
              <Link href="/browse" className="btn-ink">
                打开浏览
              </Link>
            </div>
          </div>
        )}

        {hero.length > 0 && (
          <HeroCarousel intervalSeconds={heroIntervalSeconds} items={hero} />
        )}

        <BannerAd
          placement="home"
          desktopHtml={homeBanner.desktopHtml}
          mobileHtml={homeBanner.mobileHtml}
        />

        {loggedIn && continueWatching.length > 0 && (
          <HorizontalCarousel title="继续观看" viewAllHref="/history">
            {continueWatching.map((p) => {
              const pct =
                p.durationSeconds > 0
                  ? Math.min(100, Math.round((p.positionSeconds / p.durationSeconds) * 100))
                  : 0;
              return (
                <div key={p.animeId} className={horizontalCarouselItemClass}>
                  <Link href={`/watch/${p.animeId}`} className="group block space-y-2">
                    <div className="poster-frame aspect-[2/3]">
                      <MediaImage
                        src={p.cover}
                        alt={p.title}
                        width={400}
                        height={600}
                        sizes="(max-width: 640px) 42vw, 168px"
                        className="h-full w-full object-cover transition duration-500 group-hover:scale-[1.03]"
                        variant="poster"
                      />
                      <div className="absolute inset-x-0 bottom-0 h-1 bg-scrim/25">
                        <div className="h-full bg-scrim-foreground" style={{ width: `${pct}%` }} />
                      </div>
                    </div>
                    <div>
                      <p className="font-ui text-[13px] font-medium text-ink line-clamp-2 leading-snug">
                        {p.title}
                      </p>
                      <p className="font-meta text-[11px] normal-case tracking-normal text-muted-foreground mt-1 tabular">
                        继续 · {pct}%
                      </p>
                    </div>
                  </Link>
                </div>
              );
            })}
          </HorizontalCarousel>
        )}

        {!loggedIn && <GuestContinueWatching />}

        {loggedIn && forYou.length > 0 && (
          <HomeFeedRail
            title="根据收藏推荐"
            viewAllHref="/browse?sort=popular"
            items={forYou}
            ads={feedSlots}
            itemKey={(anime) => String(anime.id)}
            renderItem={(anime) => <AnimeCard anime={anime} />}
          />
        )}

        {popular.length > 0 && (
          <HomeFeedRail
            title="热门"
            viewAllHref="/browse?sort=popular"
            items={popular}
            ads={feedSlots}
            itemKey={(anime) => String(anime.id)}
            renderItem={(anime) => <AnimeCard anime={anime} />}
          />
        )}

        {latest.length > 0 && (
          <HomeFeedRail
            title="最近更新"
            viewAllHref="/browse"
            items={latest}
            ads={feedSlots}
            itemKey={(anime) => String(anime.id)}
            renderItem={(anime) => <AnimeCard anime={anime} />}
          />
        )}

        {mangas.length > 0 && (
          <HomeFeedRail
            title="漫画更新"
            viewAllHref="/manga"
            items={mangas}
            ads={feedSlots}
            itemKey={(manga) => String(manga.id)}
            renderItem={(manga) => (
              <MangaCard
                manga={{
                  id: manga.id,
                  title: manga.title,
                  coverUrl: manga.coverUrl,
                  pageCount: manga.pageCount,
                }}
              />
            )}
          />
        )}
        </div>
      </div>
    </div>
  );
}

function HomeFeedRail<T>({
  title,
  viewAllHref,
  items,
  ads,
  itemKey,
  renderItem,
}: {
  title: string;
  viewAllHref: string;
  items: readonly T[];
  ads: readonly FeedAdSlot[];
  itemKey: (item: T, index: number) => string;
  renderItem: (item: T) => ReactNode;
}) {
  const slots = interleaveFeedAds(items, ads, itemKey);
  return (
    <HorizontalCarousel title={title} viewAllHref={viewAllHref}>
      {slots.map((slot) =>
        slot.type === 'ad' ? (
          <div key={slot.key} className={horizontalCarouselItemClass}>
            <FeedAdCard
              html={slot.ad.html}
              href={slot.ad.href}
              width={slot.ad.width}
              height={slot.ad.height}
              documentSrc={htmlAdDocumentPath({ kind: 'feed', id: slot.adIndex })}
            />
          </div>
        ) : (
          <div key={slot.key} className={horizontalCarouselItemClass}>
            {renderItem(slot.item)}
          </div>
        ),
      )}
    </HorizontalCarousel>
  );
}
