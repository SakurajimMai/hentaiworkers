'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useId, useRef, useState } from 'react';
import {
  IconBookmark,
  IconChevronDown,
  IconHistory,
  IconLogout,
  IconShield,
  IconUser,
} from '@/components/icons';
import { actionPublicLogout } from '@/app/(site)/auth/actions';

type UserMenuProps = {
  name: string;
  isAdmin: boolean;
  variant?: 'dropdown' | 'list';
};

const MENU_LINKS = [
  { href: '/account', label: '用户中心', icon: IconUser },
  { href: '/favorites', label: '我的收藏', icon: IconBookmark },
  { href: '/history', label: '观看历史', icon: IconHistory },
] as const;

export function UserMenu({ name, isAdmin, variant = 'dropdown' }: UserMenuProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const panelId = useId();
  const pathname = usePathname();

  useEffect(() => {
    setOpen(false);
  }, [pathname]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setOpen(false);
        triggerRef.current?.focus({ preventScroll: true });
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const links = [
    ...MENU_LINKS,
    ...(isAdmin ? [{ href: '/admin', label: '管理中心', icon: IconShield } as const] : []),
  ];

  if (variant === 'list') {
    return (
      <div className="grid gap-0.5 font-ui" aria-label="账号菜单">
        <p className="truncate px-3 pb-1 font-meta text-[11px] normal-case tracking-normal">
          {name}
        </p>
        {links.map((item) => (
          <Link
            key={item.href}
            href={item.href}
            className="flex items-center gap-2 rounded-lg px-3 py-2 text-[13px] text-soft transition-colors hover:bg-card hover:text-ink"
          >
            <item.icon size={14} />
            {item.label}
          </Link>
        ))}
        <form action={actionPublicLogout}>
          <button
            type="submit"
            className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-[13px] text-soft transition-colors hover:bg-card hover:text-ink"
          >
            <IconLogout size={15} />
            退出登录
          </button>
        </form>
      </div>
    );
  }

  return (
    <div
      ref={rootRef}
      className="relative shrink-0"
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          setOpen(false);
        }
      }}
    >
      <button
        ref={triggerRef}
        type="button"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={() => setOpen((value) => !value)}
        className="flex min-h-9 items-center gap-1.5 rounded-full border border-border bg-card pl-2.5 pr-2 font-ui text-[13px] text-foreground transition hover:bg-secondary active:scale-[0.98]"
      >
        <IconUser size={15} />
        <span className="max-w-[7.5rem] truncate">{name}</span>
        <IconChevronDown
          size={13}
          className={`text-muted-foreground transition-transform ${open ? 'rotate-180' : ''}`}
        />
      </button>
      {open && (
        <div
          id={panelId}
          aria-label="账号菜单"
          className="absolute right-0 top-[calc(100%+0.5rem)] z-[70] min-w-44 overflow-hidden rounded-xl border border-border bg-card p-1 shadow-ink animate-in fade-in zoom-in-95 duration-150"
        >
          <div className="border-b border-border px-3 py-2">
            <p className="font-meta text-[10px] text-soft">当前登录</p>
            <p className="truncate font-ui text-[13px] font-medium text-ink">{name}</p>
          </div>
          <nav className="py-1" aria-label="账号导航">
            {links.map((item) => {
              const isAdm = item.href === '/admin';
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  className={`flex min-h-9 items-center gap-2.5 rounded-lg px-2.5 font-ui text-[13px] transition ${
                    isAdm
                      ? 'text-accent font-medium hover:bg-accent-soft'
                      : 'text-foreground hover:bg-secondary'
                  }`}
                >
                  <item.icon size={14} className={isAdm ? 'text-accent' : 'text-muted-foreground'} />
                  {item.label}
                </Link>
              );
            })}
          </nav>
          <form action={actionPublicLogout} className="border-t border-border pt-1">
            <button
              type="submit"
              className="flex min-h-9 w-full items-center gap-2.5 rounded-lg px-2.5 text-left font-ui text-[13px] text-foreground transition hover:bg-secondary"
            >
              <IconLogout size={14} className="text-muted-foreground" />
              退出登录
            </button>
          </form>
        </div>
      )}
    </div>
  );
}
