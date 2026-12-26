'use client';

import { useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import {
  mergeGuestMangaProgressIfNeeded,
  mergeGuestWatchProgressIfNeeded,
} from '@/lib/client/watch-progress-storage';

/** Runs once on authenticated site shells to absorb guest localStorage history. */
export function WatchProgressMergeOnLogin({ enabled }: { enabled: boolean }) {
  const router = useRouter();
  const ran = useRef(false);

  useEffect(() => {
    if (!enabled) {
      ran.current = false;
      return;
    }
    if (ran.current) return;
    ran.current = true;
    void Promise.all([
      mergeGuestWatchProgressIfNeeded(),
      mergeGuestMangaProgressIfNeeded(),
    ]).then(([mergedWatch, mergedManga]) => {
      if (mergedWatch + mergedManga > 0) router.refresh();
    });
  }, [enabled, router]);
  return null;
}
