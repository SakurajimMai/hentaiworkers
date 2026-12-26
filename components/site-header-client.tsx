'use client';

import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import {
  Suspense,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { BrandMark } from '@/components/brand-mark';
import { IconClock, IconMenu, IconSearch, IconX } from '@/components/icons';
import { ThemeMenu } from '@/components/theme-menu';
import {
  clearSearchHistory,
  pushSearchHistory,
  readSearchHistory,
} from '@/lib/client/search-history';

function HeaderSearchQuerySync({
  pathname,
  onSync,
}: {
  pathname: string;
  onSync: (query: string) => void;
}) {
  const searchParams = useSearchParams();
  const searchKey = searchParams.toString();

  useEffect(() => {
    const params = new URLSearchParams(searchKey);
    const nextQuery = params.get('q') ?? params.get('search') ?? '';
    onSync(nextQuery);
  }, [onSync, pathname, searchKey]);

  return null;
}

export function SiteHeaderClient({
  siteTitle = 'AnimeStream',
  accountSlot,
  mobileAccountSlot,
}: {
  siteTitle?: string;
  accountSlot: ReactNode;
  mobileAccountSlot?: ReactNode;
}) {
  const [q, setQ] = useState('');
  const [focused, setFocused] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [history, setHistory] = useState<string[]>([]);
  const [portalReady, setPortalReady] = useState(false);
  const searchFormRef = useRef<HTMLFormElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const menuTriggerRef = useRef<HTMLButtonElement | null>(null);
  const mobileDialogRef = useRef<HTMLElement | null>(null);
  const mobileCloseRef = useRef<HTMLButtonElement | null>(null);
  const mobileMenuTitleId = useId();
  const router = useRouter();
  const pathname = usePathname();

  const closeMenuAndRestoreFocus = useCallback(() => {
    setMenuOpen(false);
    window.requestAnimationFrame(() => {
      menuTriggerRef.current?.focus({ preventScroll: true });
    });
  }, []);

  useEffect(() => {
    const handleGlobalSlash = (e: KeyboardEvent) => {
      if (
        e.key === '/' &&
        !focused &&
        !['INPUT', 'TEXTAREA', 'SELECT'].includes((e.target as HTMLElement)?.tagName)
      ) {
        e.preventDefault();
        inputRef.current?.focus();
      }
    };
    window.addEventListener('keydown', handleGlobalSlash);
    return () => window.removeEventListener('keydown', handleGlobalSlash);
  }, [focused]);

  useEffect(() => {
    setPortalReady(true);
  }, []);

  useEffect(() => {
    setHistory(readSearchHistory());
  }, []);

  useEffect(() => {
    setMenuOpen(false);
  }, [pathname]);

  useEffect(() => {
    if (!focused) return;
    const onPointerDown = (event: PointerEvent) => {
      if (searchFormRef.current && !searchFormRef.current.contains(event.target as Node)) {
        setFocused(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setFocused(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [focused]);

  useEffect(() => {
    if (!menuOpen || !portalReady) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    mobileCloseRef.current?.focus({ preventScroll: true });

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeMenuAndRestoreFocus();
        return;
      }
      if (event.key !== 'Tab' || !mobileDialogRef.current) return;
      const controls = Array.from(
        mobileDialogRef.current.querySelectorAll<HTMLElement>(
          'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
        ),
      ).filter(
        (element) =>
          !element.matches(':disabled') && element.getClientRects().length > 0,
      );
      const first = controls[0];
      const last = controls[controls.length - 1];
      const active = document.activeElement as HTMLElement | null;
      if (!first) {
        event.preventDefault();
        return;
      }
      if (event.shiftKey && (active === first || !controls.includes(active!))) {
        event.preventDefault();
        last?.focus();
      } else if (!event.shiftKey && (active === last || !controls.includes(active!))) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.body.style.overflow = previousOverflow;
    };
  }, [closeMenuAndRestoreFocus, menuOpen, portalReady]);

  const onSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const query = q.trim();
    if (!query) return;
    pushSearchHistory(query);
    setHistory(readSearchHistory());
    router.push(`/search?q=${encodeURIComponent(query)}`);
    setFocused(false);
  };

  if (/\/manga\/[^/]+\/read(?:\/|$)/.test(pathname)) {
    return null;
  }

  const linkClass = (active: boolean) =>
    `rounded-full px-2.5 py-1 text-[13px] transition-colors duration-200 ${
      active
        ? 'bg-card text-ink font-medium shadow-[0_1px_0_hsla(30,12%,18%,0.04)]'
        : 'text-soft hover:text-ink hover:bg-card'
    }`;

  return (
    <header className="sticky top-0 z-50 w-full border-b border-border/90 bg-background/90 backdrop-blur-md">
      <Suspense fallback={null}>
        <HeaderSearchQuerySync pathname={pathname} onSync={setQ} />
      </Suspense>
      <div className="page-shell flex min-h-14 items-center gap-2.5 sm:gap-4 !max-w-6xl">
        <Link
          href="/"
          aria-label={`${siteTitle} 首页`}
          className="flex items-center gap-2.5 shrink-0 group"
        >
          <span className="flex h-8 w-8 items-center justify-center overflow-hidden rounded-[8px] bg-[#121318] transition group-hover:scale-[1.03]">
            <BrandMark className="h-8 w-8" />
          </span>
          <span className="hidden sm:inline font-ui text-[14px] font-semibold tracking-tight text-ink">
            {siteTitle}
          </span>
        </Link>

        <nav className="hidden md:flex items-center gap-0.5 font-ui" aria-label="主导航">
          <Link href="/" className={linkClass(pathname === '/')}>
            首页
          </Link>
          <Link href="/browse" className={linkClass(pathname.startsWith('/browse'))}>
            里番
          </Link>
          <Link href="/manga" className={linkClass(pathname.startsWith('/manga'))}>
            漫画
          </Link>
          <Link href="/history" className={linkClass(pathname.startsWith('/history'))}>
            历史
          </Link>
          <Link href="/favorites" className={linkClass(pathname.startsWith('/favorites'))}>
            收藏
          </Link>
        </nav>

        <form
          ref={searchFormRef}
          onSubmit={onSubmit}
          onBlurCapture={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
              setFocused(false);
            }
          }}
          className="relative ml-auto w-[min(38vw,11rem)] flex-1 sm:max-w-sm focus-within:sm:max-w-md transition-all"
        >
          <div className="relative flex items-center">
            <IconSearch
              size={15}
              className={`absolute left-3 transition-colors ${focused ? 'text-primary' : 'text-muted-foreground'}`}
            />
            <input
              ref={inputRef}
              type="search"
              aria-label="搜索里番和漫画"
              placeholder="搜索里番和漫画"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              onFocus={() => {
                setFocused(true);
                setHistory(readSearchHistory());
              }}
              className={`h-9 w-full rounded-full border bg-card pl-9 pr-8 font-ui text-[13px] text-foreground outline-none transition-all ${
                focused
                  ? 'border-primary/40 shadow-[0_0_0_3px_hsla(var(--primary)/0.12)]'
                  : 'border-border hover:border-muted-foreground'
              }`}
            />
            {!q && !focused && (
              <span className="pointer-events-none absolute right-3 hidden sm:inline-flex items-center justify-center rounded-[5px] border border-border/80 bg-secondary/60 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground select-none">
                /
              </span>
            )}
            {q && (
              <button
                type="button"
                className="absolute right-2 grid h-6 w-6 place-items-center rounded-full text-soft hover:bg-secondary hover:text-ink transition-colors cursor-pointer"
                aria-label="清空输入"
                onClick={() => {
                  setQ('');
                  inputRef.current?.focus();
                }}
              >
                <IconX size={12} />
              </button>
            )}
          </div>
          {focused && history.length > 0 && (
            <div className="absolute left-0 right-0 top-[calc(100%+6px)] z-50 overflow-hidden rounded-2xl border border-border bg-card shadow-ink animate-in fade-in duration-150">
              <div className="flex items-center justify-between px-3.5 py-2.5 border-b border-border bg-surface-2/40">
                <span className="font-meta text-[11px] text-soft">最近搜索</span>
                <button
                  type="button"
                  className="font-ui text-[11px] text-muted-foreground hover:text-foreground transition-colors"
                  onClick={() => {
                    clearSearchHistory();
                    setHistory([]);
                    inputRef.current?.focus();
                  }}
                >
                  清除
                </button>
              </div>
              <ul className="max-h-56 overflow-auto py-1">
                {history.map((item) => (
                  <li key={item}>
                    <button
                      type="button"
                      className="flex w-full items-center gap-2 px-3.5 py-2 font-ui text-[13px] text-foreground hover:bg-secondary transition-colors"
                      onClick={() => {
                        setQ(item);
                        pushSearchHistory(item);
                        router.push(`/search?q=${encodeURIComponent(item)}`);
                        setFocused(false);
                      }}
                    >
                      <IconClock size={13} className="text-soft shrink-0" />
                      <span className="truncate">{item}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </form>

        <div className="flex shrink-0 items-center gap-2">
          <ThemeMenu compact />
          <div className="hidden md:flex">{accountSlot}</div>
        </div>

        <button
          ref={menuTriggerRef}
          type="button"
          className="grid h-9 w-9 shrink-0 place-items-center rounded-full border border-border bg-card text-ink transition hover:bg-secondary active:scale-[0.97] md:hidden"
          aria-label={menuOpen ? '关闭菜单' : '打开菜单'}
          aria-expanded={menuOpen}
          aria-haspopup="dialog"
          onClick={() => {
            if (menuOpen) closeMenuAndRestoreFocus();
            else setMenuOpen(true);
          }}
        >
          {menuOpen ? <IconX size={17} /> : <IconMenu size={17} />}
        </button>
      </div>

      {portalReady && menuOpen
        ? createPortal(
            <div className="md:hidden">
              <div
                aria-hidden="true"
                className="fixed inset-0 z-[80] bg-scrim/40 backdrop-blur-sm transition-opacity"
                onClick={closeMenuAndRestoreFocus}
              />
              <aside
                ref={mobileDialogRef}
                role="dialog"
                aria-modal="true"
                aria-labelledby={mobileMenuTitleId}
                className="fixed right-3 top-[max(0.75rem,env(safe-area-inset-top))] z-[90] flex max-h-[min(28rem,calc(100dvh-1.5rem))] w-[min(16rem,84vw)] flex-col overflow-y-auto rounded-2xl border border-border bg-card/95 px-3.5 py-3.5 shadow-2xl backdrop-blur-md"
              >
                <div className="mb-2 flex items-center justify-between px-1">
                  <p id={mobileMenuTitleId} className="font-ui text-[13px] font-semibold text-ink">
                    菜单
                  </p>
                  <button
                    ref={mobileCloseRef}
                    type="button"
                    className="grid h-8 w-8 place-items-center rounded-full border border-border bg-card text-ink"
                    aria-label="关闭菜单"
                    onClick={closeMenuAndRestoreFocus}
                  >
                    <IconX size={16} />
                  </button>
                </div>
                <nav className="grid gap-0.5 font-ui" aria-label="移动端主导航">
                  {[
                    ['首页', '/'],
                    ['里番', '/browse'],
                    ['漫画', '/manga'],
                    ['历史', '/history'],
                    ['收藏', '/favorites'],
                  ].map(([label, href]) => (
                    <Link
                      key={href}
                      href={href}
                      className={`rounded-lg px-3 py-2 text-[13px] transition-colors ${
                        pathname === href || (href !== '/' && pathname.startsWith(href))
                          ? 'bg-card font-medium text-ink'
                          : 'text-soft hover:bg-card hover:text-ink'
                      }`}
                    >
                      {label}
                    </Link>
                  ))}
                </nav>
                <div className="mt-2 border-t border-border pt-2">
                  {mobileAccountSlot ?? accountSlot}
                </div>
              </aside>
            </div>,
            document.body,
          )
        : null}
    </header>
  );
}
