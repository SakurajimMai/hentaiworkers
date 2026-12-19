# Adsterra supplied creatives

The supplied snippets are normalized in `scripts/ads/adsterra-preset.ts`. The first
creative is **300×250**, not 320×250; the nested mobile snippet has been separated
from the desktop snippet.

The preset replaces only:

- First feed slot: 300×250; preserve its interval and all subsequent slots.
- Watch-page banner: 728×90 desktop, 320×50 mobile, using the existing 768px breakpoint.
- Reader bottom: 300×250 in normal document flow, not floating.

Other banners, reader top, player overlays, global scripts and Smartlink remain unchanged.
Feed creatives use the existing poster-cell contain layout and may be scaled down on
phones. This preset does not change the feed into full-width advertising rows.

## Apply

From the repository root, with dependencies installed:

```bash
# Preview without connecting to a database
npx tsx scripts/configure-adsterra.ts

# With the application's database and encryption environment configured
npx tsx scripts/configure-adsterra.ts --apply
```

The preview shows a default first-slot interval; application preserves the stored
interval. Before applying, retain the previous three slot configurations from the
admin settings if rollback is needed. Avoid concurrent admin settings edits while
running the script. Restart the running App after applying to clear cached settings.
The script requires the source checkout and development dependencies, not just the
production App image. Alternatively copy the normalized snippets into the matching
fields under **Admin → Settings → Ads**, set the dimensions, and save.

Verify phone and desktop watch pages, a feed and a chapter end. Confirm that only
one watch banner variant loads. Actual ad fill depends on the provider and browser;
local preview does not contact the ad network. Shared `/api/ads` settings also reach
supported Android clients, whose WebView rendering needs device verification.

Rollback by restoring those slots in Admin → Settings → Ads and saving.
