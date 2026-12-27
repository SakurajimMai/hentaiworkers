# Site Metadata And Ads

- Global verification tags live in `site.metaTags` as validated `name`/`property`, key, and content
  records (keys allow leading ASCII letters or digits, `/^[a-zA-Z0-9][a-zA-Z0-9:._-]*$/`, so
  hex-prefixed network verification tags such as `6a97888e-site-verification` are accepted). Use
  React attributes in the root server layout so tags are present before JavaScript runs.
- The meta importer uses the browser HTML parser in an inert document and accepts only meta tags.
  Never inject a verification snippet as raw head HTML. Keep viewport/theme attributes app-owned.
- Settings forms distinguish an absent meta field (preserve stored tags) from an explicit empty list
  (remove tags). Invalidate both the metadata cache tag and root layout after saving settings.
- HTML ad creatives run in dedicated documents so script and document.write semantics work. Web
  production frames load same-origin `/ads/html/{feed|reader|player|banner}/…` without a
  `sandbox` attribute so `location.protocol` is `http:`/`https:`, browsers send the site `Referer`
  header to external ad networks, storage/cookie access works, and Chromium emits zero
  `allow-scripts + allow-same-origin` console warnings; inline `srcDoc` fallback frames keep
  `HTML_AD_SANDBOX` without `allow-same-origin`. Resize messages must match both the frame window
  and per-frame identity. Redirect `document.body.appendChild` into `#hw-ad-content` so alliance
  iframes are not aborted by later reparenting; still measure height from `#hw-ad-content`, not the
  iframe viewport.
- Feed slots are poster cards only; no placement field, homepage strip or spanning layout.
  Legacy placement is stripped by schema parsing while creatives and dimensions are preserved.
  Sized cards use contain inside one 2:3 cell; unsized cards use fluid documents.
- Dimension inference (`inferAdDimensionsFromHtml`) reads `atOptions`, then `<iframe>`, `<img>`,
  `<video>` width/height attributes or `style` pixels. Percentages and `data-*` sizes stay automatic.
  The public `/api/ads` already carries resolved sizes, so Android never parses HTML.
- A feed position carries one ad, drawn at random from the enabled slots whose interval lands on
  it, so configured creatives rotate instead of stacking a card each. The draw skips the slot shown
  at the previous position while another candidate exists. Keep `interleaveFeedAds` and
  `AdsRepository.interleave` on the same rule, and take the random draw through the injected `pick`
  so tests stay deterministic. Preserve the public enabled-slot index used by `/ads/html/feed/{id}`.
- A creative that is a single `<img>` (optionally wrapped in a link) is not markup the app needs a
  browser for: Android renders it through its own image loader (`FeedAdCreative.imageUrl` →
  `RemoteImage`), which brings cache and redirects, and letterboxes it
  without stored pixel dimensions. Anything that runs code stays in the WebView.
- Size feed cards like catalog posters (`poster-frame` + `aspect-[2/3]` + Radix `AspectRatio`).
  Give fill iframes explicit pixel width/height from ResizeObserver; mobile WebKit treats
  `iframe { height:100% }` as 0 inside an absolute box. Fluid/fill documents must not apply
  `transform: scale(...)` — a 0 `innerWidth` before layout becomes `scale(0)` and the creative
  never recovers. Scale fixed creatives with ResizeObserver, not `100cqw`.
- Floating (悬浮) units pin themselves to the viewport (`position:fixed; bottom:0`) and add no
  height to the content box, so an in-flow slot measures 1px and a `transform` on `#hw-ad-content`
  re-anchors them to that 0-height box (the creative ends up above the frame). The reader bottom slot's
  `floating` flag runs the document with `config.floating`: no transform, height = the area covered by
  visible descendants (0 once the unit closes), and the host docks the frame to the screen bottom,
  reserving that height (`--reader-floating-ad-height` on web, list content padding on Android).
- Creative dimensions are optional additions to the public API. Existing settings use automatic
  layout. When stored width/height are 0, infer CSS pixels from `atOptions` or `<iframe width height>`
  so Adsterra-style 300×250 units still expose that viewport. Fixed-size frames keep the creative's
  CSS pixel viewport and scale the iframe with ResizeObserver; do not shrink `window.innerWidth`
  inside the ad document. GitHub Actions publishing an image is not a production deploy — the live
  host must run the new App image before mobile will show the ads.
- Measure automatic ad height from content, not the root iframe viewport. Cap automatic height and
  support shrinking after a creative changes; stale documents cannot resize their replacements.
- Player HTML frames remain inactive until the pre-roll or pause surface is visible. Clear their
  documents on skip, resume, close, or disposal so hidden scripts and media stop. Preserve configured
  click destinations for HTML content using user-gesture HTTP(S) navigation in the ad document.
- Responsive page banners (`home`, `watch`, `manga`) serve documents at
  `/ads/html/banner/{home|watch|manga}-{desktop|mobile}` and mount only one variant matching the
  `768px` breakpoint (`desktop` when `>= 768px`, `mobile` when `< 768px`), falling back to the
  other variant's HTML when only one is configured.
- Global ad scripts (`socialBar`, `popunder`) inject into the top-level document body once per slot
  via `createContextualFragment`, skipping routes under `GLOBAL_AD_EXCLUDED_PREFIXES` in
  `lib/client/global-ad-scripts.ts` (`/admin`, `/login`, `/register`, `/forgot-password`,
  `/reset-password`, `/verify-email`). Scripts already injected before a client-side transition to
  an excluded route cannot be unexecuted.
- Global ad scripts (`scripts`) remain web-only. `banners` (including server-resolved
  `desktopWidth`/`desktopHeight`/`mobileWidth`/`mobileHeight`) and `smartlinkUrl` are served to
  Android via `/api/ads`; server-side `toPublicApiAdsConfig` applies Smartlink fallback to empty
  `feedSlots` placeholders and empty player `clickUrl` fields, keeping `lib/public-api-types.ts`
  and `docs/api/openapi.yaml` aligned. Adsterra Publisher API keys are stored encrypted under AAD
  `system:ads:adsterra_api_key`.
- Run `npm run test:ads:browser` and `npm run test:meta:browser` when changing these contracts.
  Inspect screenshots and verify mobile/desktop field geometry as well as HTML assertions.

# Search Engine Indexing & AI / GEO Readiness

- `middleware.ts` runs `resolveCanonicalOriginRedirect` (`lib/server/seo/canonical-origin.ts`)
  before route handling: when `SITE_URL` is an HTTPS public domain, requests arriving on the
  apex/`www` sibling host or with an explicit `CF-Visitor: {"scheme":"http"}` /
  `X-Forwarded-Proto: http` header redirect (`301` for `GET`/`HEAD`, `308` otherwise) to
  `SITE_URL`. Missing proxy scheme headers never trigger protocol redirects (preventing plain-HTTP
  upstream proxy loops), and health probes (`/api/live`, `/api/ready`, `/api/health`) plus local
  or unrelated hosts bypass redirection.
- `/sitemap.xml` is an index; sections are chunked under `/sitemaps/{pages,animes-N,mangas-N,tags-N,
  manga-tags-N}.xml` at most 10,000 URLs each with cover `<image:image>` entries. Keep builders in
  `lib/sitemap.ts` pure and covered by `tests/sitemap.test.ts`; the routes only load the cached
  source and render. `check:legacy` requires both route files.
- `buildTagSitemap` excludes scraper button tokens (`add`, `remove`) and numbered scraper collision
  duplicates (`/\s+\(\d+\)$/u`, e.g. `1080p (1)`, `JK (3)`), and emits `<lastmod>` derived from the
  latest active work timestamp in each tag (`MAX(COALESCE(updated_at, created_at))`, parsed as UTC).
  On `/browse?tag=ID`, numbered collision tags remain viewable for users with `noindex, follow` and
  canonicalise onto the clean base tag (`/browse?tag=BASE_ID`) when one exists.
- Only curated manga tags (`manga.curatedTags`) are indexable `/manga?tag=` pages and sitemap entries;
  other manga tag pages, search pages and reader pages stay `noindex, follow`. Paginated listings
  canonicalise to themselves; `/browse?tag=ID` resolves the tag name server-side and unknown ids are
  `noindex`. Pagination must render real anchors whose parameter order (`search, q, tag, sort, rank`
  followed by `page`) and `%20` `encodeURIComponent` encoding match `buildBrowseHref` and
  `buildMangaListHref` byte-for-byte.
- Detail pages trim raw DB titles/authors, use `pageSocialMetadata` (matching Open Graph + Twitter
  cards with RFC 3986 media URLs and fallback `/opengraph-image`), synthesize factual entity-rich
  descriptions (`buildAnimeSeoDescription`, `buildMangaSeoDescription`) whenever DB synopses are
  absent or thin, and connect Schema.org JSON-LD into one site entity graph (`Organization`
  `/#organization` + `WebSite` `/#website` on `/`, `CollectionPage` + `ItemList` + `BreadcrumbList`
  on `/browse` and `/manga`, `VideoObject` + `BreadcrumbList` on `/watch/{id}`, `Book` /
  `GraphicNovel` + `Chapter` + `BreadcrumbList` on `/manga/{id}`, `WebPage` + `BreadcrumbList` on
  `/privacy` and `/terms`). The root layout sets `rating: adult`, `max-image-preview: large`, and
  `<link rel="alternate" type="text/plain">` links for `/llms.txt` and `/llms-full.txt`.
- AI search / GEO: `app/robots.ts` welcomes major AI search and citation crawlers
  (`AI_CRAWLER_USER_AGENTS`, keeping `disallow` strictly synced with `ROBOTS_DISALLOW_PATHS`).
  `/llms.txt` and `/llms-full.txt` (`lib/server/seo/llms-content.ts`) serve bilingual Chinese +
  English guidance and `StaleReadCache`-backed catalog highlights without opening DB pools under
  `node --test`.
- IndexNow: key lives in `site.indexNowKey`, served at `/indexnow/{key}.txt`; content mutations call
  `notifyIndexNow` inside `after()` and never throw. Keep `buildIndexNowPayload` same-origin only.

# Configurable Site SEO

- `site.seo` owns title, subtitle, description and comma-separated keywords, validated by
  `siteSeoSchema`. Missing fields retain defaults; partial admin updates preserve stored fields.
- `getSiteSeo` shares the metadata invalidation tag. Root metadata uses title + subtitle for
  homepage, title as child suffix, and matching OG/Twitter defaults. Detail and listing OG uses
  configured site name. Homepage H1 and WebSite use the same settings.
- Legacy custom tags conflicting with SEO, social tags or index rules are filtered on output.
  Verification tags are preserved. Admin copy explains precedence; never inject raw head HTML.
