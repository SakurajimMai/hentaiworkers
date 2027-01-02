/**
 * Manga tags live on the manga row (JSON / legacy delimited text).
 * They are not the 里番 `tags` / `anime_tags` dictionary.
 */

export const MAX_MANGA_TAG_LENGTH = 40;
export const MAX_MANGA_TAGS = 30;

const TRAILING_META =
  /(?:\s*(?:原作|角色|艺术家|藝術家|其他|混合|汉化|漢化|译者|譯者)\s*[:：][^\n]*)+$/u;

const TRAILING_SOURCE_PROMO =
  /\s*(?:绅士漫画源|紳士漫畫源|漫画源|漫畫源|图源|圖源|来源|來源)\s*[:：]\s*https?:\/\/\S+.*$/iu;

const TRAILING_WATCH_CTA =
  /(?:\s+(?:(?:[♥❤♠♣♦⭐✨]\uFE0F?|👉|🔗)\s*)*|(?:(?:[♥❤♠♣♦⭐✨]\uFE0F?|👉|🔗)\s*)+)点击观看(?:\s*(?:[♥❤♠♣♦⭐✨]\uFE0F?|👉|🔗))*$/u;

const PLACEHOLDER_SOURCE_TITLE_RE =
  /^(?:wnacg|jm|18comic|ehentai|exhentai|nhentai|hitomi|pixiv|tg|telegram)\s*[:：]\s*[A-Za-z0-9_:-]+$/iu;

/** Strip channel template tails like「原作： Order」,「绅士漫画源：https://...」, or「♥️ 点击观看 ♠️」. */
export function cleanMangaDisplayTitle(value: string | null | undefined): string {
  let title = String(value ?? '').replace(/\s+/g, ' ').replace(/^[-_| ]+|[-_| ]+$/g, '');
  if (!title) return '';
  let prev = '';
  while (prev !== title) {
    prev = title;
    title = title
      .replace(TRAILING_SOURCE_PROMO, '')
      .replace(TRAILING_WATCH_CTA, '')
      .replace(TRAILING_META, '')
      .replace(/^[-_| ]+|[-_| ]+$/g, '');
  }
  return title;
}

/** Detect raw scraper source-key placeholders such as `wnacg:416937` or titles identical to `sourceKey`. */
export function isPlaceholderMangaTitle(
  title: string | null | undefined,
  sourceKey?: string | null,
): boolean {
  const raw = String(title ?? '').trim();
  if (!raw) return false;
  const cleaned = cleanMangaDisplayTitle(raw) || raw;
  const normalizedTitle = cleaned.normalize('NFKC').trim();
  if (
    PLACEHOLDER_SOURCE_TITLE_RE.test(cleaned) ||
    PLACEHOLDER_SOURCE_TITLE_RE.test(normalizedTitle)
  ) {
    return true;
  }
  const normalizedKey = sourceKey?.normalize('NFKC').trim();
  if (normalizedKey && normalizedTitle.toLowerCase() === normalizedKey.toLowerCase()) {
    return true;
  }
  return false;
}

function cleanTag(value: string): string {
  return value.normalize('NFKC').trim();
}

export function normalizeMangaTagQuery(value: string | null | undefined): string {
  const tag = cleanTag(value ?? '');
  if (!tag) return '';
  return tag.slice(0, MAX_MANGA_TAG_LENGTH);
}

type MangaSource = {
  sourceChatId?: string | null;
  sourceChatTitle?: string | null;
  sourceKey?: string | null;
};

export function isWnacgSource(source?: MangaSource): boolean {
  return [source?.sourceChatId, source?.sourceChatTitle].some(
    (value) => value?.trim().toLowerCase() === 'wnacg',
  ) || /^wnacg:/i.test(source?.sourceKey?.trim() ?? '');
}

export function isChapterPreview(tag: string): boolean {
  return /^第\s*\d+\s*[話话](?:\s+|&nbsp;)+\S/iu.test(tag);
}

export function parseMangaTags(value: string | null | undefined, source?: MangaSource): string[] {
  if (!value?.trim()) return [];
  try {
    const parsed = JSON.parse(value) as unknown;
    if (Array.isArray(parsed)) {
      return normalizeMangaTags(parsed.map((item) => String(item)), source);
    }
  } catch {
    // Older manual records may use comma-separated tags.
  }
  return normalizeMangaTags(value.split(/[\n,，、|]+/), source);
}

export function normalizeMangaTags(values: string[] | null | undefined, source?: MangaSource): string[] {
  // Older WNACG imports included the "tagshow" links from the chapter preview.
  const wnacg = isWnacgSource(source);
  return [...new Set(
    (values ?? [])
      .map(cleanTag)
      .filter((tag) => tag && !(wnacg && isChapterPreview(tag)))
      .map((tag) => tag.slice(0, MAX_MANGA_TAG_LENGTH)),
  )].slice(0, MAX_MANGA_TAGS);
}

export function mangaChapterLabel(number: number, title: string | null): string {
  const name = (title ?? '').replace(/(?:&nbsp;|\s)+/gi, ' ').trim();
  const prefix = `第${number}話`;
  if (!name || /^第\s*\d+\s*[話话]$/u.test(name)) return prefix;
  return `${prefix} ${name.replace(/^第\s*\d+\s*[話话]\s+/u, '')}`;
}

export function mangaRecordHasTag(raw: string | null | undefined, tag: string, source?: MangaSource): boolean {
  const needle = normalizeMangaTagQuery(tag);
  if (!needle) return false;
  return parseMangaTags(raw, source).includes(needle);
}

export function mangaTagHref(tag: string): string {
  const needle = normalizeMangaTagQuery(tag);
  if (!needle) return '/manga';
  return `/manga?tag=${encodeURIComponent(needle)}`;
}
