'use client';

import { useEffect } from 'react';
import { usePathname } from 'next/navigation';
import {
  injectGlobalAdHtml,
  shouldLoadGlobalAdScripts,
  syncGlobalAdHostsVisibility,
} from '@/lib/client/global-ad-scripts';

export function GlobalAdScripts({
  socialBar,
  popunder,
}: {
  socialBar: string;
  popunder: string;
}) {
  const pathname = usePathname();

  useEffect(() => {
    const allowed = shouldLoadGlobalAdScripts(pathname);
    syncGlobalAdHostsVisibility(allowed);
    if (!allowed) return;
    if (socialBar.trim()) injectGlobalAdHtml('social-bar', socialBar);
    if (popunder.trim()) injectGlobalAdHtml('popunder', popunder);
  }, [pathname, socialBar, popunder]);

  return null;
}
