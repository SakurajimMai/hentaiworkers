import type { Metadata, Viewport } from 'next';
import { Suspense } from 'react';
import { CatalogScrollRestoration } from '@/components/catalog-scroll-restoration';
import { buildSiteMetadata } from '@/lib/site-seo';
import { getGlobalMetaTags, getSiteSeo } from '@/lib/server/site-metadata';
import { resolveSiteUrl } from '@/lib/site-url';
import './globals.css';

export async function generateMetadata(): Promise<Metadata> {
  let siteUrl = 'http://localhost:3000';
  try {
    siteUrl = resolveSiteUrl(process.env.SITE_URL);
  } catch {
    // Fall back to localhost during static prerendering when SITE_URL is unset
  }
  return {
    ...buildSiteMetadata(await getSiteSeo()),
    metadataBase: new URL(siteUrl),
  };
}

export const viewport: Viewport = {
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#f6f4ef' },
    { media: '(prefers-color-scheme: dark)', color: '#121318' },
  ],
  width: 'device-width',
  initialScale: 1,
  colorScheme: 'light dark',
};

const THEME_BOOT_SCRIPT = `(function(){try{var k='animestream.theme.v1';var s=localStorage.getItem(k);var m=(s==='light'||s==='dark')?s:(matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light');var r=document.documentElement;r.setAttribute('data-theme',m);r.style.colorScheme=m;var c=m==='dark'?'#121318':'#f6f4ef';var metas=document.querySelectorAll('meta[name="theme-color"]');for(var i=0;i<metas.length;i++){metas[i].setAttribute('content',c);}}catch(e){}})();`;

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const metaTags = await getGlobalMetaTags();
  return (
    <html lang="zh-CN" suppressHydrationWarning>
      <head>
        <link rel="alternate" type="text/plain" href="/llms.txt" title="LLMs.txt" />
        <link rel="alternate" type="text/plain" href="/llms-full.txt" title="LLMs Full Catalog" />
        {metaTags.map((tag, index) => (
          <meta
            key={`site-meta-${index}`}
            name={tag.attribute === 'name' ? tag.key : undefined}
            property={tag.attribute === 'property' ? tag.key : undefined}
            content={tag.content}
          />
        ))}
        <script dangerouslySetInnerHTML={{ __html: THEME_BOOT_SCRIPT }} />
      </head>
      <body>
        <Suspense fallback={null}>
          <CatalogScrollRestoration />
        </Suspense>
        {children}
      </body>
    </html>
  );
}
