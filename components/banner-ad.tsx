'use client';

import { useEffect, useState } from 'react';
import { HtmlAd } from '@/components/html-ad';
import {
  htmlAdSlotPaddingBottom,
  resolveAdDimensions,
} from '@/lib/ad-dimensions';
import {
  bannerAdDocumentId,
  htmlAdDocumentPath,
  type BannerAdPlacement,
  type BannerAdVariant,
} from '@/lib/html-ad-document';
import type { PublicBannerAd } from '@/lib/public-api-types';

const DEFAULT_DESKTOP_BANNER_HEIGHT = 90;
const DEFAULT_MOBILE_BANNER_HEIGHT = 50;

export type ResolvedBannerVariantSpec = Readonly<{
  html: string;
  width: number;
  height: number;
  minHeight: number;
}>;

export function resolveBannerAdVariantDimensions(
  input: Pick<PublicBannerAd, 'desktopHtml' | 'mobileHtml'>
    & Partial<Pick<PublicBannerAd, 'desktopWidth' | 'desktopHeight' | 'mobileWidth' | 'mobileHeight'>>,
): {
  desktop: ResolvedBannerVariantSpec;
  mobile: ResolvedBannerVariantSpec;
  hasCreative: boolean;
} {
  const rawDesktop = input.desktopHtml.trim();
  const rawMobile = input.mobileHtml.trim();
  const desktopHtml = rawDesktop || rawMobile;
  const mobileHtml = rawMobile || rawDesktop;

  const desktopSize = desktopHtml
    ? resolveAdDimensions({
        width: rawDesktop ? input.desktopWidth : input.mobileWidth,
        height: rawDesktop ? input.desktopHeight : input.mobileHeight,
        html: desktopHtml,
      })
    : { width: 0, height: 0 };

  const mobileSize = mobileHtml
    ? resolveAdDimensions({
        width: rawMobile ? input.mobileWidth : input.desktopWidth,
        height: rawMobile ? input.mobileHeight : input.desktopHeight,
        html: mobileHtml,
      })
    : { width: 0, height: 0 };

  return {
    hasCreative: Boolean(desktopHtml || mobileHtml),
    desktop: {
      html: desktopHtml,
      width: desktopSize.width,
      height: desktopSize.height,
      minHeight: desktopSize.height > 0 ? desktopSize.height : DEFAULT_DESKTOP_BANNER_HEIGHT,
    },
    mobile: {
      html: mobileHtml,
      width: mobileSize.width,
      height: mobileSize.height,
      minHeight: mobileSize.height > 0 ? mobileSize.height : DEFAULT_MOBILE_BANNER_HEIGHT,
    },
  };
}

function ReservedBannerBox({
  spec,
  responsiveClassName,
}: {
  spec: ResolvedBannerVariantSpec;
  responsiveClassName: string;
}) {
  if (spec.width > 0 && spec.height > 0) {
    return (
      <div
        className={responsiveClassName}
        style={{
          width: '100%',
          maxWidth: spec.width,
          marginInline: 'auto',
        }}
        aria-hidden="true"
      >
        <div
          style={{
            position: 'relative',
            width: '100%',
            height: 0,
            paddingBottom: htmlAdSlotPaddingBottom(spec.width, spec.height),
            overflow: 'hidden',
          }}
        />
      </div>
    );
  }
  return (
    <div
      className={`site-banner-ad-reserved ${responsiveClassName}`}
      style={{ height: spec.minHeight }}
      aria-hidden="true"
    />
  );
}

export function BannerAd({
  placement,
  desktopHtml,
  mobileHtml,
  desktopWidth,
  desktopHeight,
  mobileWidth,
  mobileHeight,
  className = '',
}: {
  placement: BannerAdPlacement;
  desktopHtml: string;
  mobileHtml: string;
  desktopWidth?: number;
  desktopHeight?: number;
  mobileWidth?: number;
  mobileHeight?: number;
  className?: string;
}) {
  const { desktop, mobile, hasCreative } = resolveBannerAdVariantDimensions({
    desktopHtml,
    mobileHtml,
    desktopWidth,
    desktopHeight,
    mobileWidth,
    mobileHeight,
  });

  const [variant, setVariant] = useState<BannerAdVariant | null>(null);

  useEffect(() => {
    if (!hasCreative) return;
    const mq = window.matchMedia('(min-width: 768px)');
    const update = () => setVariant(mq.matches ? 'desktop' : 'mobile');
    update();
    mq.addEventListener('change', update);
    return () => mq.removeEventListener('change', update);
  }, [hasCreative]);

  if (!hasCreative) return null;

  if (!variant) {
    return (
      <aside
        className={`site-banner-ad${className ? ` ${className}` : ''}`}
        aria-label="广告"
        aria-busy="true"
      >
        <ReservedBannerBox spec={mobile} responsiveClassName="md:hidden" />
        <ReservedBannerBox spec={desktop} responsiveClassName="hidden md:block" />
      </aside>
    );
  }

  const active = variant === 'desktop' ? desktop : mobile;
  if (!active.html) return null;

  return (
    <aside
      className={`site-banner-ad${className ? ` ${className}` : ''}`}
      aria-label="广告"
    >
      <HtmlAd
        key={variant}
        html={active.html}
        width={active.width}
        height={active.height}
        minHeight={active.minHeight}
        documentSrc={htmlAdDocumentPath({
          kind: 'banner',
          id: bannerAdDocumentId(placement, variant),
        })}
      />
    </aside>
  );
}
