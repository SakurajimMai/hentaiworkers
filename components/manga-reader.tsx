'use client';

import {
  memo,
  Suspense,
  use,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type SyntheticEvent,
} from 'react';
import Link from 'next/link';
import { HistoryBackLink } from '@/components/history-back-link';
import { IconArrowLeft, IconArrowUp, IconMaximize } from '@/components/icons';
import { MangaFavoriteButton } from '@/components/manga-favorite-button';
import { MediaImage } from '@/components/media-image';
import { ThemeMenu } from '@/components/theme-menu';
import { HtmlAd } from '@/components/html-ad';
import { normalizeAdDimensions, type AdDimensions } from '@/lib/ad-dimensions';
import { htmlAdDocumentPath } from '@/lib/html-ad-document';
import { mangaChapterLabel } from '@/lib/manga-tags';
import { createReaderProgressWriteQueue } from '@/components/manga-reader-progress';
import { ReaderImageScheduler } from '@/components/manga-reader-scheduler';
import {
  clampReaderPage,
  getReaderAdRenderPolicy,
  getReaderImageRequestPolicy,
  READER_DIRECT_IMAGE_POLICY,
  getStoredReaderPage,
  isReaderViewportTransition,
  READER_INITIAL_PREFETCH_DELAY_MS,
  READER_RESTORE_SCROLL_OPTIONS,
  selectActiveReaderPage,
  shouldSyncReaderProgress,
  type ReaderPageIntersection,
} from '@/components/manga-reader-policy';

type ReaderPage = {
  index: number;
  imageUrl: string;
};

export type MangaReaderSessionState = Readonly<{
  available: boolean;
  authenticated: boolean;
}>;

export type MangaReaderFavoriteState = Readonly<{
  available: boolean;
  favorited: boolean;
}>;

export type MangaReaderAds = Readonly<{
  topHtml: string;
  bottomHtml: string;
  topSize?: AdDimensions;
  bottomSize?: AdDimensions;
  /** Dock the bottom creative to the screen bottom while reading instead of after the last page. */
  bottomFloating?: boolean;
}>;

type MangaReaderProps = {
  title: string;
  mangaId: number;
  chapterNumber: number;
  chapterTitle?: string | null;
  prevChapterNumber?: number | null;
  nextChapterNumber?: number | null;
  savedChapterNumber?: number | null;
  pages: ReaderPage[];
  pageCount: number;
  session: Promise<MangaReaderSessionState>;
  favorite: Promise<MangaReaderFavoriteState>;
  readerAds: Promise<MangaReaderAds>;
  initialPage?: number;
  /** Admin 阅读页直连图床: plain <img> per page, no admission scheduling or prefetch. */
  directImages?: boolean;
};

export function MangaReader(props: MangaReaderProps) {
  return <MangaReaderEntry key={`${props.mangaId}:${props.chapterNumber}`} {...props} />;
}

function MangaReaderEntry({
  title,
  mangaId,
  chapterNumber,
  chapterTitle = null,
  prevChapterNumber = null,
  nextChapterNumber = null,
  savedChapterNumber,
  pages,
  pageCount,
  session,
  favorite,
  readerAds,
  initialPage = 0,
  directImages = false,
}: MangaReaderProps) {
  const boundedInitialPage = pages.find((page) => page.index === initialPage)?.index
    ?? pages[clampReaderPage(initialPage, pages.length)]?.index
    ?? 0;
  const [activePage, setActivePage] = useState(boundedInitialPage);
  const [initialPriorityPage, setInitialPriorityPage] = useState(boundedInitialPage);
  const [adsReady, setAdsReady] = useState(false);
  const [hasViewportTransition, setHasViewportTransition] = useState(false);
  const [wasRestored, setWasRestored] = useState(
    boundedInitialPage > 0
      && (savedChapterNumber == null || savedChapterNumber === chapterNumber),
  );
  const [showTop, setShowTop] = useState(false);
  const [chromeHidden, setChromeHidden] = useState(false);
  const [canFullscreen, setCanFullscreen] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [scheduler, setScheduler] = useState(
    () => new ReaderImageScheduler(pages.map((page) => page.index), boundedInitialPage),
  );
  // Resolve browser-only restoration before admitting speculative neighbors.
  const [admittedPages, setAdmittedPages] = useState<ReadonlySet<number>>(
    () => new Set(pages.length > 0 ? [boundedInitialPage] : []),
  );
  const pageRefs = useRef(new Map<number, HTMLElement>());
  const visiblePages = useRef(new Map<number, ReaderPageIntersection>());
  const activePageRef = useRef(boundedInitialPage);
  const initialPriorityPageRef = useRef(boundedInitialPage);
  const lastScrollY = useRef(0);
  const scrollFrame = useRef<number | null>(null);
  const readerKey = useMemo(
    () => `manga-progress:${mangaId}:${chapterNumber}`,
    [chapterNumber, mangaId],
  );
  const totalPages = pageCount || pages.length;
  const everyPage = useMemo(() => new Set(pages.map((page) => page.index)), [pages]);

  const settlePage = useCallback((index: number, result: 'success' | 'error') => {
    if (directImages) return;
    if (scheduler.settle(index, result)) setAdmittedPages(scheduler.admittedPages);
  }, [directImages, scheduler]);

  const retryPage = useCallback((index: number) => {
    if (!directImages) scheduler.retry(index);
  }, [directImages, scheduler]);

  const registerPage = useCallback((index: number, element: HTMLElement | null) => {
    if (element) pageRefs.current.set(index, element);
    else pageRefs.current.delete(index);
  }, []);

  const commitActivePage = useCallback((index: number) => {
    if (!isReaderViewportTransition(activePageRef.current, index)) return;
    activePageRef.current = index;
    setActivePage(index);
    setHasViewportTransition(true);
    try {
      window.localStorage.setItem(readerKey, String(index));
    } catch {
      // Private browsing or storage policy may reject writes; reading continues.
    }
  }, [readerKey]);

  useLayoutEffect(() => {
    const indexes = [...pageRefs.current.keys()];
    const pageBound = indexes.reduce((maximum, index) => Math.max(maximum, index + 1), 0);
    let rawStored: string | null = null;
    let saved: number | null = null;
    try {
      rawStored = window.localStorage.getItem(readerKey);
      saved = getStoredReaderPage(rawStored, pageBound);
      if (saved != null && !indexes.includes(saved)) saved = null;
    } catch {
      rawStored = null;
      saved = null;
    }
    const cloudAlreadyOnThisChapter =
      savedChapterNumber !== undefined
        ? savedChapterNumber === chapterNumber
        : rawStored !== null || boundedInitialPage > 0;
    setWasRestored(
      (rawStored !== null || boundedInitialPage > 0) && cloudAlreadyOnThisChapter,
    );
    const restoredPage = saved ?? boundedInitialPage;
    if (restoredPage !== boundedInitialPage) {
      initialPriorityPageRef.current = restoredPage;
      activePageRef.current = restoredPage;
      setInitialPriorityPage(restoredPage);
      setActivePage(restoredPage);
      setAdsReady(false);
    }
    if (restoredPage > 0) {
      pageRefs.current.get(restoredPage)?.scrollIntoView(READER_RESTORE_SCROLL_OPTIONS);
    } else {
      window.scrollTo({ top: 0, behavior: 'instant' });
    }
    // Direct mode mounts every page up front; there is nothing to admit or prefetch.
    if (directImages) return undefined;
    const restoredScheduler = new ReaderImageScheduler(indexes, restoredPage, false);
    setScheduler(restoredScheduler);
    setAdmittedPages(restoredScheduler.admittedPages);
    // Give the critical transfer a short head start. A slow or failed first image
    // cannot hold speculative work indefinitely, and viewport admission bypasses this.
    const prefetchTimer = window.setTimeout(() => {
      if (restoredScheduler.enablePrefetch()) setAdmittedPages(restoredScheduler.admittedPages);
    }, READER_INITIAL_PREFETCH_DELAY_MS);
    return () => window.clearTimeout(prefetchTimer);
  }, [boundedInitialPage, chapterNumber, directImages, pages.length, readerKey, savedChapterNumber]);

  const refreshViewport = useCallback(() => {
    // IntersectionObserver entries are only deltas. Refresh geometry so long pages
    // and rapid scrolls cannot leave an old reading-line candidate behind.
    const intersections = [...visiblePages.current.keys()].flatMap((index) => {
      const node = pageRefs.current.get(index);
      if (!node) return [];
      const bounds = node.getBoundingClientRect();
      return [{ index, isIntersecting: true, top: bounds.top, bottom: bounds.bottom }];
    });
    const visible = intersections.filter((entry) => entry.bottom > 0 && entry.top < window.innerHeight);
    const next = selectActiveReaderPage(visible, window.innerHeight, activePageRef.current);
    if (next != null) {
      if (!directImages && scheduler.updateViewport(next, visible.map((entry) => entry.index))) {
        setAdmittedPages(scheduler.admittedPages);
      }
      commitActivePage(next);
    }
  }, [commitActivePage, directImages, scheduler]);

  useEffect(() => {
    const nodes = [...pageRefs.current.values()];
    if (!nodes.length) return;
    const visible = visiblePages.current;

    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          const index = Number((entry.target as HTMLElement).dataset.pageIndex);
          if (!Number.isInteger(index)) return;
          if (!entry.isIntersecting) {
            visible.delete(index);
            return;
          }
          visible.set(index, {
            index,
            isIntersecting: true,
            top: entry.boundingClientRect.top,
            bottom: entry.boundingClientRect.bottom,
          });
        });
        refreshViewport();
      },
      {
        rootMargin: '0px',
        threshold: Array.from({ length: 21 }, (_, index) => index / 20),
      },
    );

    nodes.forEach((node) => observer.observe(node));
    return () => {
      observer.disconnect();
      visible.clear();
    };
  }, [pages.length, refreshViewport]);

  const markPrioritySettled = useCallback((index: number) => {
    if (initialPriorityPageRef.current === index) setAdsReady(true);
  }, []);

  useEffect(() => {
    if (!adsReady || wasRestored || pages.length === 0) return;
    try {
      if (window.localStorage.getItem(readerKey) == null) {
        window.localStorage.setItem(readerKey, String(activePageRef.current));
      }
    } catch {
      // Storage may be unavailable in private browsing.
    }
  }, [adsReady, pages.length, readerKey, wasRestored]);

  useEffect(() => {
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onScroll = () => {
      if (scrollFrame.current != null) return;
      scrollFrame.current = window.requestAnimationFrame(() => {
        scrollFrame.current = null;
        refreshViewport();
        const maxScroll = Math.max(
          0,
          document.documentElement.scrollHeight - window.innerHeight,
        );
        const y = Math.min(Math.max(0, window.scrollY), maxScroll);
        setShowTop(y > 480);
        const delta = y - lastScrollY.current;
        if (!reduceMotion.matches) {
          if (y <= 48) {
            setChromeHidden(false);
            lastScrollY.current = y;
          } else if (Math.abs(delta) >= 8) {
            setChromeHidden(delta > 0 && y > 96);
            lastScrollY.current = y;
          }
        } else {
          lastScrollY.current = y;
        }
      });
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      window.removeEventListener('scroll', onScroll);
      if (scrollFrame.current != null) window.cancelAnimationFrame(scrollFrame.current);
    };
  }, [refreshViewport]);

  useEffect(() => {
    setCanFullscreen(
      Boolean(document.fullscreenEnabled && document.documentElement.requestFullscreen),
    );
    const onFullscreenChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFullscreenChange);
    return () => document.removeEventListener('fullscreenchange', onFullscreenChange);
  }, []);

  const toggleFullscreen = useCallback(() => {
    if (document.fullscreenElement) {
      void document.exitFullscreen?.();
      return;
    }
    void document.documentElement.requestFullscreen?.();
  }, []);

  const onCanvasClick = useCallback((event: MouseEvent<HTMLElement>) => {
    if (pages.length === 0) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const target = event.target as HTMLElement | null;
    if (!target) return;
    if (
      target.closest(
        'a, button, input, select, textarea, summary, iframe, [role="button"], [role="link"], .reader-ad, .reader-chapter-nav',
      )
    ) {
      return;
    }
    if (window.getSelection()?.toString()) return;
    setChromeHidden((hidden) => !hidden);
  }, [pages.length]);

  const progress = totalPages ? Math.round(((activePage + 1) / totalPages) * 100) : 0;
  const shouldMountProgress = pages.length > 0 && (hasViewportTransition || (adsReady && !wasRestored));

  return (
    <div data-reader-shell className="reader-shell min-h-dvh">
      <header className={`reader-header ${chromeHidden ? 'is-hidden' : ''}`}>
        <div className="mx-auto flex min-h-14 max-w-5xl items-center gap-2 px-3 sm:px-5">
          <HistoryBackLink
            href={`/manga/${mangaId}`}
            className="reader-icon-button"
            aria-label="返回作品"
            title="返回作品"
          >
            <IconArrowLeft size={17} />
          </HistoryBackLink>
          <div className="min-w-0 flex-1 px-1">
            <p className="truncate font-ui text-[13px] font-medium text-ink">{title}</p>
            <p className="flex items-center gap-1.5 truncate font-meta text-[10px] tabular">
              <span className="truncate">{mangaChapterLabel(chapterNumber, chapterTitle)}</span>
              <span aria-hidden="true">·</span>
              <span className="shrink-0" aria-live="polite">
                P{activePage + 1} / P{totalPages || '—'}
              </span>
            </p>
          </div>
          <div className="flex items-center gap-1.5">
            <Suspense fallback={<ReaderFavoriteFallback />}>
              <ReaderFavoriteSlot
                state={favorite}
                mangaId={mangaId}
                chapterNumber={chapterNumber}
              />
            </Suspense>
            {canFullscreen && (
              <button
                type="button"
                className="reader-icon-button"
                aria-label={isFullscreen ? '退出全屏' : '全屏阅读'}
                title={isFullscreen ? '退出全屏' : '全屏阅读'}
                onClick={toggleFullscreen}
              >
                <IconMaximize size={15} />
              </button>
            )}
            <ThemeMenu compact />
          </div>
        </div>
        <div className="reader-progress" aria-hidden="true">
          <div className="reader-progress-bar" style={{ width: `${progress}%` }} />
        </div>
      </header>

      <main className="reader-canvas mx-auto w-full" onClick={onCanvasClick}>
        {pages.length === 0 ? (
          <div className="px-5 py-24 text-center">
            <p className="font-ui text-sm text-soft">这部作品还没有可阅读内容。</p>
            <HistoryBackLink href={`/manga/${mangaId}`} className="mt-5 inline-flex btn-ghost">
              返回作品
            </HistoryBackLink>
          </div>
        ) : (
          <ReaderPageList
            title={title}
            mangaId={mangaId}
            prevChapterNumber={prevChapterNumber}
            nextChapterNumber={nextChapterNumber}
            pages={pages}
            admittedPages={directImages ? everyPage : admittedPages}
            directImages={directImages}
            priorityPage={activePage}
            initialPriorityPage={initialPriorityPage}
            nonCriticalReady={adsReady}
            readerAds={readerAds}
            registerPage={registerPage}
            onPrioritySettled={markPrioritySettled}
            onSettled={settlePage}
            onRetry={retryPage}
          />
        )}
      </main>

      {shouldMountProgress ? (
        <Suspense fallback={null}>
          <ReaderProgressSlot
            session={session}
            mangaId={mangaId}
            chapterNumber={chapterNumber}
            activePage={activePage}
          />
        </Suspense>
      ) : null}

      {showTop && (
        <button
          type="button"
          className="reader-icon-button reader-to-top fixed z-40"
          aria-label="回到顶部"
          title="回到顶部"
          onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
        >
          <IconArrowUp size={17} />
        </button>
      )}
    </div>
  );
}

function ReaderFavoriteFallback() {
  return (
    <button
      type="button"
      className="reader-icon-button"
      aria-label="收藏状态载入中"
      disabled
    >
      <span aria-hidden className="text-[14px] leading-none">♡</span>
    </button>
  );
}

function ReaderFavoriteSlot({
  state,
  mangaId,
  chapterNumber,
}: {
  state: Promise<MangaReaderFavoriteState>;
  mangaId: number;
  chapterNumber: number;
}) {
  const favorite = use(state);
  if (!favorite.available) return <ReaderFavoriteFallback />;
  return (
    <MangaFavoriteButton
      mangaId={mangaId}
      favorited={favorite.favorited}
      returnTo={`/manga/${mangaId}/read/${chapterNumber}`}
      compact
    />
  );
}

function ReaderProgressSlot({
  session,
  mangaId,
  chapterNumber,
  activePage,
}: {
  session: Promise<MangaReaderSessionState>;
  mangaId: number;
  chapterNumber: number;
  activePage: number;
}) {
  const state = use(session);
  if (!shouldSyncReaderProgress(state)) return null;
  return (
    <ReaderCloudProgress
      mangaId={mangaId}
      chapterNumber={chapterNumber}
      activePage={activePage}
    />
  );
}

function ReaderCloudProgress({
  mangaId,
  chapterNumber,
  activePage,
}: {
  mangaId: number;
  chapterNumber: number;
  activePage: number;
}) {
  const latestPage = useRef(activePage);
  latestPage.current = activePage;

  const writeQueue = useMemo(
    () => createReaderProgressWriteQueue(async ({ pageIndex }) => {
      try {
        const response = await fetch(`/api/me/manga-progress/${mangaId}`, {
          method: 'PUT',
          credentials: 'same-origin',
          keepalive: true,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ chapterNumber, pageIndex }),
        });
        return response.ok;
      } catch {
        return false;
      }
    }),
    [chapterNumber, mangaId],
  );

  const sendProgress = useCallback(() => {
    writeQueue.enqueue(latestPage.current);
  }, [writeQueue]);

  useEffect(() => {
    const timer = window.setTimeout(sendProgress, 800);
    return () => window.clearTimeout(timer);
  }, [activePage, sendProgress]);

  useEffect(() => {
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') sendProgress();
    };
    const onPageHide = () => sendProgress();
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('pagehide', onPageHide);
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('pagehide', onPageHide);
      sendProgress();
    };
  }, [sendProgress]);

  return null;
}

const ReaderPageList = memo(function ReaderPageList({
  title,
  mangaId,
  prevChapterNumber,
  nextChapterNumber,
  pages,
  admittedPages,
  directImages,
  priorityPage,
  initialPriorityPage,
  nonCriticalReady,
  readerAds,
  registerPage,
  onPrioritySettled,
  onSettled,
  onRetry,
}: {
  title: string;
  mangaId: number;
  prevChapterNumber: number | null;
  nextChapterNumber: number | null;
  pages: ReaderPage[];
  admittedPages: ReadonlySet<number>;
  directImages: boolean;
  priorityPage: number;
  initialPriorityPage: number;
  nonCriticalReady: boolean;
  readerAds: Promise<MangaReaderAds>;
  registerPage: (index: number, element: HTMLElement | null) => void;
  onPrioritySettled: (index: number) => void;
  onSettled: (index: number, result: 'success' | 'error') => void;
  onRetry: (index: number) => void;
}) {
  return (
    <div className="reader-stage">
      <Suspense fallback={null}>
        <ReaderAdSlot
          state={readerAds}
          position="top"
          contentReady={nonCriticalReady}
        />
      </Suspense>
      {pages.map((page) => (
        <ReaderPageItem
          key={page.index}
          title={title}
          page={page}
          admitted={admittedPages.has(page.index)}
          directImages={directImages}
          priority={page.index === priorityPage}
          initialPriority={page.index === initialPriorityPage}
          registerPage={registerPage}
          onPrioritySettled={onPrioritySettled}
          onSettled={onSettled}
          onRetry={onRetry}
        />
      ))}
      <nav
        aria-label="章节导航"
        className="reader-chapter-nav mx-auto mt-6 flex w-[min(40rem,100%)] flex-wrap items-center justify-between gap-2.5 px-4 pt-5 border-t border-border/70"
      >
        {prevChapterNumber != null ? (
          <Link
            href={`/manga/${mangaId}/read/${prevChapterNumber}`}
            className="btn-ghost min-h-10 !px-4 !text-[13px]"
          >
            上一话
          </Link>
        ) : (
          <span
            aria-disabled="true"
            className="btn-ghost min-h-10 !px-4 !text-[13px] opacity-40 pointer-events-none select-none"
          >
            上一话
          </span>
        )}
        <HistoryBackLink
          href={`/manga/${mangaId}`}
          className="btn-ghost min-h-10 !px-4 !text-[13px]"
        >
          章节目录
        </HistoryBackLink>
        {nextChapterNumber != null ? (
          <Link
            href={`/manga/${mangaId}/read/${nextChapterNumber}`}
            className="btn-ink min-h-10 !px-4 !text-[13px]"
          >
            下一话
          </Link>
        ) : (
          <span
            aria-disabled="true"
            className="btn-ghost min-h-10 !px-4 !text-[13px] opacity-40 pointer-events-none select-none"
          >
            下一话
          </span>
        )}
      </nav>
      {nonCriticalReady ? (
        <Suspense fallback={null}>
          <ReaderAdSlot state={readerAds} position="bottom" contentReady />
        </Suspense>
      ) : null}
    </div>
  );
});

const ReaderPageItem = memo(function ReaderPageItem({
  title,
  page,
  admitted,
  directImages,
  priority,
  initialPriority,
  registerPage,
  onPrioritySettled,
  onSettled,
  onRetry,
}: {
  title: string;
  page: ReaderPage;
  admitted: boolean;
  directImages: boolean;
  priority: boolean;
  initialPriority: boolean;
  registerPage: (index: number, element: HTMLElement | null) => void;
  onPrioritySettled: (index: number) => void;
  onSettled: (index: number, result: 'success' | 'error') => void;
  onRetry: (index: number) => void;
}) {
  const elementRef = useRef<HTMLElement | null>(null);
  const readableImage = useRef<HTMLImageElement | null>(null);
  const readableFrame = useRef<number | null>(null);
  const requestPolicy = directImages ? READER_DIRECT_IMAGE_POLICY : getReaderImageRequestPolicy(priority);

  const setElement = useCallback((element: HTMLElement | null) => {
    elementRef.current = element;
    registerPage(page.index, element);
  }, [page.index, registerPage]);

  const markReadable = useCallback((image: HTMLImageElement) => {
    if (readableImage.current === image) return;
    readableImage.current = image;
    void Promise.resolve(image.decode?.())
      .catch(() => undefined)
      .then(() => {
        if (readableImage.current !== image || !image.isConnected) return;
        readableFrame.current = window.requestAnimationFrame(() => {
          readableFrame.current = window.requestAnimationFrame(() => {
            readableFrame.current = null;
            if (readableImage.current !== image || !image.isConnected) return;
            if (image.naturalWidth > 0) {
              performance.mark(`manga-reader-page-${page.index}-readable`);
            }
            if (initialPriority) onPrioritySettled(page.index);
          });
        });
      });
  }, [initialPriority, onPrioritySettled, page.index]);

  useEffect(() => {
    if (!admitted) return;
    if (!page.imageUrl) {
      onSettled(page.index, 'error');
      if (initialPriority) onPrioritySettled(page.index);
      return;
    }
    const image = elementRef.current?.querySelector<HTMLImageElement>('img.reader-image');
    if (!image?.complete) return;
    if (image.naturalWidth > 0) {
      onSettled(page.index, 'success');
      markReadable(image);
    } else {
      onSettled(page.index, 'error');
      if (initialPriority) onPrioritySettled(page.index);
    }
  }, [admitted, initialPriority, markReadable, onPrioritySettled, onSettled, page.imageUrl, page.index]);

  useEffect(() => () => {
    readableImage.current = null;
    if (readableFrame.current != null) window.cancelAnimationFrame(readableFrame.current);
  }, [page.imageUrl]);

  const onLoad = useCallback((event: SyntheticEvent<HTMLImageElement>) => {
    onSettled(page.index, 'success');
    markReadable(event.currentTarget);
  }, [markReadable, onSettled, page.index]);

  const onError = useCallback(() => {
    onSettled(page.index, 'error');
    if (initialPriority) onPrioritySettled(page.index);
  }, [initialPriority, onPrioritySettled, onSettled, page.index]);

  const retry = useCallback(() => onRetry(page.index), [onRetry, page.index]);

  return (
    <figure
      ref={setElement}
      data-page-index={page.index}
      className="reader-page"
    >
      {admitted ? (
        <MediaImage
          src={page.imageUrl}
          alt={`${title} P${page.index + 1}`}
          width={900}
          height={1280}
          className="reader-image"
          loading={requestPolicy.loading}
          fetchPriority={requestPolicy.fetchPriority}
          decoding="async"
          variant="page"
          fallbackLabel="本页加载失败"
          onLoad={onLoad}
          onError={onError}
          onRetry={retry}
        />
      ) : (
        <div
          className="reader-image reader-image-pending"
          aria-hidden="true"
          aria-busy="true"
        />
      )}
    </figure>
  );
});

/**
 * A self-positioning (悬浮) alliance unit docked to the screen bottom. The creative still runs in the
 * sandboxed ad document; the dock follows the height it covers and the reader reserves that height,
 * so the last page and the to-top button stay reachable. Closing the unit collapses the dock.
 */
function FloatingReaderAd({ html }: { html: string }) {
  const [height, setHeight] = useState(0);
  useEffect(() => {
    const root = document.documentElement;
    root.style.setProperty('--reader-floating-ad-height', `${height}px`);
    return () => {
      root.style.removeProperty('--reader-floating-ad-height');
    };
  }, [height]);
  return (
    <aside className="reader-ad-floating" aria-label="章节底部悬浮广告">
      <HtmlAd
        html={html}
        documentSrc={htmlAdDocumentPath({ kind: 'reader', id: 'bottom' })}
        floating
        onHeightChange={setHeight}
      />
    </aside>
  );
}

function ReaderAdSlot({
  state,
  position,
  contentReady,
}: {
  state: Promise<MangaReaderAds>;
  position: 'top' | 'bottom';
  contentReady: boolean;
}) {
  const ads = use(state);
  const html = (position === 'top' ? ads.topHtml : ads.bottomHtml).trim();
  const size = position === 'top' ? ads.topSize : ads.bottomSize;
  const dimensions = normalizeAdDimensions(size);
  const policy = getReaderAdRenderPolicy(html, contentReady);
  if (!policy.reserveSlot) return null;
  if (position === 'bottom' && ads.bottomFloating) {
    return policy.mountContent ? <FloatingReaderAd html={html} /> : null;
  }
  return (
    <aside
      className="reader-ad reader-ad-banner"
      aria-label={position === 'top' ? '章节顶部广告' : '章节底部广告'}
      aria-busy={!policy.mountContent}
    >
      {policy.mountContent ? (
        <HtmlAd
          html={html}
          documentSrc={htmlAdDocumentPath({ kind: 'reader', id: position })}
          width={size?.width}
          height={size?.height}
        />
      ) : (
        <div
          className="reader-ad-reserved"
          aria-hidden="true"
          style={dimensions.width ? {
            width: '100%', maxWidth: dimensions.width, height: 'auto',
            aspectRatio: `${dimensions.width} / ${dimensions.height}`, marginInline: 'auto',
          } : undefined}
        />
      )}
    </aside>
  );
}
