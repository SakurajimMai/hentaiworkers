export function buildMangaListHref(
  page: number,
  q?: string,
  tag?: string,
  rank?: string,
): string {
  // encodeURIComponent, not URLSearchParams: the sitemap and every tag chip encode a space as
  // %20, and `+` here would make the canonical disagree with the URL that was submitted.
  // Parameter order (`q`, `tag`, `rank`, `page`) matches `buildListingPaginationHref` so every
  // pagination anchor points directly at the page's canonical URL.
  const parts: string[] = [];
  if (q) parts.push(`q=${encodeURIComponent(q)}`);
  if (tag) parts.push(`tag=${encodeURIComponent(tag)}`);
  if (rank) parts.push(`rank=${encodeURIComponent(rank)}`);
  if (page > 1) parts.push(`page=${encodeURIComponent(String(page))}`);
  return parts.length ? `/manga?${parts.join('&')}` : '/manga';
}
