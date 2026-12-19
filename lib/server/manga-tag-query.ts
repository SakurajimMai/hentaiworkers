import { and, sql, type SQL } from 'drizzle-orm';
import { isChapterPreview, normalizeMangaTagQuery } from '@/lib/manga-tags';
import { mangas } from '@/lib/schema';

export function mangaTagSql(tag: string): SQL | undefined {
  const needle = normalizeMangaTagQuery(tag);
  if (!needle) return undefined;
  const match = sql`CASE WHEN JSON_VALID(${mangas.tags})
    THEN JSON_CONTAINS(${mangas.tags}, JSON_QUOTE(${needle}))
    ELSE FIND_IN_SET(${needle}, ${mangas.tags}) > 0 END`;
  if (!isChapterPreview(needle)) return match;
  return and(
    match,
    sql`LOWER(TRIM(COALESCE(${mangas.sourceChatId}, ''))) <> 'wnacg'`,
    sql`LOWER(TRIM(COALESCE(${mangas.sourceChatTitle}, ''))) <> 'wnacg'`,
  );
}
