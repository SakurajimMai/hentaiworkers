/**
 * Local manga catalog (MySQL). Ingest via POST /api/manga/publish with admin key.
 */
import { and, desc, eq, gt, gte, like, ne, or, sql } from 'drizzle-orm';
import { date, int, mysqlTable } from 'drizzle-orm/mysql-core';
import { mangaTagSql } from '@/lib/server/manga-tag-query';
import { catalogPageForPrecedingCount } from '@/lib/catalog-page';
import { db, withDbRetry } from '@/lib/db';
import { escapeLike } from '@/lib/server/catalog/domain/recommendation';
import { AppError } from '@/lib/server/shared/errors';
import { createPublicReadCache } from '@/lib/server/shared/stale-read-cache';
import {
  cleanMangaDisplayTitle,
  isPlaceholderMangaTitle,
  normalizeMangaTagQuery,
  normalizeMangaTags,
  parseMangaTags,
} from '@/lib/manga-tags';
import { ensureMangaViewsReady, mangaRankSince, type MangaRank } from '@/lib/manga-views';
import { mangaChapters, mangaPages, mangas } from '@/lib/schema';

export type { MangaRank } from '@/lib/manga-views';

export type MangaSummary = {
  id: number;
  slug: string;
  title: string;
  author: string | null;
  tags: string[];
  description: string | null;
  coverUrl: string | null;
  chapterCount: number;
  pageCount: number;
  sourceChatTitle: string | null;
  updatedAt: Date | null;
};

export type ChapterSummary = {
  id: number;
  number: number;
  title: string | null;
  pageCount: number;
  createdAt: Date | null;
};

export type MangaDetail = MangaSummary & {
  chapters: ChapterSummary[];
};

export type MangaPage = {
  index: number;
  imageUrl: string;
};

export type ChapterDetail = ChapterSummary & {
  pages: MangaPage[];
};

export type MangaReaderData = {
  manga: MangaDetail;
  chapter: ChapterDetail;
};

export type MangaReaderDataSource = {
  resolvePublishedManga: (identifier: string) => Promise<MangaSummary | null>;
  listPublishedChapters: (mangaId: number) => Promise<ChapterSummary[]>;
  listChapterPages: (chapterId: number) => Promise<MangaPage[]>;
};

export type MangaListResult = {
  data: MangaSummary[];
  page: number;
  limit: number;
  total: number;
  totalPages: number;
};

function normalizeSlug(value: string): string {
  let normalized = value.trim();
  // Proxies and framework adapters can leave one or more URL-encoding layers
  // on a dynamic path segment. Generated slugs never contain percent escapes,
  // so decoding here is safe and keeps detail/read routes consistent.
  for (let i = 0; i < 2 && normalized.includes('%'); i += 1) {
    try {
      const decoded = decodeURIComponent(normalized);
      if (decoded === normalized) break;
      normalized = decoded;
    } catch {
      break;
    }
  }
  return normalized.normalize('NFKC');
}

export type MangaIdentifier = {
  slug: string;
  numericId: number | null;
};

export function parseMangaIdentifier(value: string): MangaIdentifier {
  const slug = normalizeSlug(value);
  if (!/^\d+$/.test(slug)) return { slug, numericId: null };
  const numericId = Number(slug);
  return {
    slug,
    numericId: Number.isSafeInteger(numericId) ? numericId : null,
  };
}

export function selectMangaIdentifierMatch<
  T extends { id: number; slugMatches: number | boolean },
>(
  identifier: MangaIdentifier,
  candidates: readonly T[],
): T | null {
  const slugMatch = candidates.find(
    (candidate) => candidate.slugMatches === true || candidate.slugMatches === 1,
  );
  if (slugMatch) return slugMatch;
  if (identifier.numericId === null) return null;
  return candidates.find((candidate) => candidate.id === identifier.numericId) ?? null;
}

function slugify(value: string, maxLength = 80): string {
  const normalized = value
    .normalize('NFKC')
    .trim()
    .toLowerCase()
    .replace(/[\s_/\\|]+/g, '-')
    .replace(/[^\w\u4e00-\u9fff-]+/g, '')
    .replace(/-{2,}/g, '-')
    .replace(/^-|-$/g, '');
  const base = normalized || 'manga';
  return base.slice(0, maxLength);
}

type MangaSummaryRow = Pick<
  typeof mangas.$inferSelect,
  | 'id'
  | 'slug'
  | 'title'
  | 'author'
  | 'tags'
  | 'description'
  | 'coverUrl'
  | 'chapterCount'
  | 'pageCount'
  | 'sourceChatId'
  | 'sourceChatTitle'
  | 'updatedAt'
>;

function mapManga(row: MangaSummaryRow): MangaSummary {
  return {
    id: row.id,
    slug: row.slug,
    title: row.title,
    author: row.author,
    tags: parseMangaTags(row.tags, row),
    description: row.description,
    coverUrl: row.coverUrl,
    chapterCount: row.chapterCount ?? 0,
    pageCount: row.pageCount ?? 0,
    sourceChatTitle: row.sourceChatTitle,
    updatedAt: row.updatedAt ?? null,
  };
}

async function resolvePublishedManga(identifierValue: string): Promise<MangaSummary | null> {
  const identifier = parseMangaIdentifier(identifierValue);
  const slugMatches = sql<number>`CASE WHEN ${mangas.slug} = ${identifier.slug} THEN 1 ELSE 0 END`;
  const identifierCondition = identifier.numericId === null
    ? eq(mangas.slug, identifier.slug)
    : or(eq(mangas.slug, identifier.slug), eq(mangas.id, identifier.numericId));
  const candidates = await db
    .select({
      id: mangas.id,
      slug: mangas.slug,
      title: mangas.title,
      author: mangas.author,
      tags: mangas.tags,
      description: mangas.description,
      coverUrl: mangas.coverUrl,
      chapterCount: mangas.chapterCount,
      pageCount: mangas.pageCount,
      sourceChatId: mangas.sourceChatId,
      sourceChatTitle: mangas.sourceChatTitle,
      updatedAt: mangas.updatedAt,
      slugMatches,
    })
    .from(mangas)
    .where(and(eq(mangas.isPublished, 1), identifierCondition))
    .limit(identifier.numericId === null ? 1 : 2);
  const row = selectMangaIdentifierMatch(identifier, candidates);
  return row ? mapManga(row) : null;
}

async function listPublishedChapters(mangaId: number): Promise<ChapterSummary[]> {
  const rows = await db
    .select({
      id: mangaChapters.id,
      number: mangaChapters.number,
      title: mangaChapters.title,
      pageCount: mangaChapters.pageCount,
      createdAt: mangaChapters.createdAt,
    })
    .from(mangaChapters)
    .where(and(eq(mangaChapters.mangaId, mangaId), eq(mangaChapters.isPublished, 1)))
    .orderBy(mangaChapters.number);
  return rows.map((chapter) => ({
    id: chapter.id,
    number: chapter.number,
    title: chapter.title,
    pageCount: chapter.pageCount ?? 0,
    createdAt: chapter.createdAt ?? null,
  }));
}

async function listChapterPages(chapterId: number): Promise<MangaPage[]> {
  return db
    .select({ index: mangaPages.index, imageUrl: mangaPages.imageUrl })
    .from(mangaPages)
    .where(eq(mangaPages.chapterId, chapterId))
    .orderBy(mangaPages.index);
}

export function createMangaReaderDataLoader(source: MangaReaderDataSource) {
  return async function loadMangaReaderData(
    identifier: string,
    chapterNumber: number,
  ): Promise<MangaReaderData | null> {
    const manga = await source.resolvePublishedManga(identifier);
    if (!manga) return null;

    const chapters = [...await source.listPublishedChapters(manga.id)]
      .sort((left, right) => left.number - right.number);
    const chapter = chapters.find((candidate) => candidate.number === chapterNumber);
    if (!chapter) return null;

    const pages = [...await source.listChapterPages(chapter.id)]
      .sort((left, right) => left.index - right.index);
    return {
      manga: { ...manga, chapters },
      chapter: { ...chapter, pages },
    };
  };
}

const loadMangaReaderData = createMangaReaderDataLoader({
  resolvePublishedManga,
  listPublishedChapters,
  listChapterPages,
});

export function getMangaReaderData(
  identifier: string,
  chapterNumber: number,
): Promise<MangaReaderData | null> {
  return loadMangaReaderData(identifier, chapterNumber);
}

const mangaViewDays = mysqlTable('manga_view_days', {
  mangaId: int('manga_id').notNull(),
  day: date('day', { mode: 'string' }).notNull(),
  viewCount: int('view_count').notNull(),
});

export async function listMangas(params?: {
  page?: number;
  limit?: number;
  q?: string;
  tag?: string;
  rank?: MangaRank;
}): Promise<MangaListResult> {
  const page = Math.max(1, params?.page ?? 1);
  const limit = Math.min(100, Math.max(1, params?.limit ?? 24));
  const q = params?.q?.trim().slice(0, 100);
  const tag = normalizeMangaTagQuery(params?.tag);
  const rank = params?.rank;

  const conditions = [eq(mangas.isPublished, 1)];
  if (q) {
    const pattern = `%${escapeLike(q)}%`;
    const textMatch = [
      like(mangas.title, pattern),
      like(mangas.author, pattern),
      mangaTagSql(q),
    ].filter((item): item is NonNullable<typeof item> => Boolean(item));
    conditions.push(or(...textMatch)!);
  }
  if (tag) {
    const tagMatch = mangaTagSql(tag);
    if (tagMatch) conditions.push(tagMatch);
  }
  const where = and(...conditions);

  const [countRow] = await db
    .select({ count: sql<number>`count(*)` })
    .from(mangas)
    .where(where);
  const total = Number(countRow?.count ?? 0);

  if (rank) {
    await ensureMangaViewsReady();
    const since = mangaRankSince(rank);
    const rankScores = db
      .select({
        mangaId: mangaViewDays.mangaId,
        score: sql<number>`COALESCE(SUM(${mangaViewDays.viewCount}), 0)`.as('score'),
      })
      .from(mangaViewDays)
      .where(since ? gte(mangaViewDays.day, since) : undefined)
      .groupBy(mangaViewDays.mangaId)
      .as('manga_rank_scores');

    const score = sql<number>`COALESCE(\`manga_rank_scores\`.\`score\`, 0)`;
    const rankedRows = await db
      .select({ manga: mangas })
      .from(mangas)
      .leftJoin(rankScores, eq(mangas.id, rankScores.mangaId))
      .where(where)
      .orderBy(desc(score), desc(mangas.updatedAt), desc(mangas.id))
      .limit(limit)
      .offset((page - 1) * limit);

    return {
      data: rankedRows.map((row) => mapManga(row.manga)),
      page,
      limit,
      total,
      totalPages: total ? Math.ceil(total / limit) : 0,
    };
  }

  const rows = await db
    .select()
    .from(mangas)
    .where(where)
    .orderBy(desc(mangas.updatedAt), desc(mangas.id))
    .limit(limit)
    .offset((page - 1) * limit);

  return {
    data: rows.map(mapManga),
    page,
    limit,
    total,
    totalPages: total ? Math.ceil(total / limit) : 0,
  };
}

/** Page size of the public /manga listing; the catalog page lookup has to match it. */
export const MANGA_CATALOG_PAGE_SIZE = 30;

/**
 * Which page of the default /manga listing this work sits on.
 *
 * Detail pages link back to the catalog, and sending a reader to page 1 loses their place. The
 * comparison mirrors listMangas' ordering exactly (updatedAt desc, id desc), so the answer is the
 * page the work is really on rather than an estimate.
 */
export async function findMangaCatalogPage(
  mangaId: number,
  pageSize: number = MANGA_CATALOG_PAGE_SIZE,
): Promise<number> {
  if (!Number.isInteger(mangaId) || mangaId <= 0) return 1;
  const size = Math.max(1, Math.trunc(pageSize));
  const [current] = await db
    .select({ id: mangas.id, updatedAt: mangas.updatedAt })
    .from(mangas)
    .where(and(eq(mangas.id, mangaId), eq(mangas.isPublished, 1)))
    .limit(1);
  if (!current) return 1;

  const [countRow] = await db
    .select({ count: sql<number>`count(*)` })
    .from(mangas)
    .where(
      and(
        eq(mangas.isPublished, 1),
        or(
          gt(mangas.updatedAt, current.updatedAt),
          and(eq(mangas.updatedAt, current.updatedAt), gt(mangas.id, current.id)),
        ),
      ),
    );
  return catalogPageForPrecedingCount(Number(countRow?.count ?? 0), size);
}

const topMangaTagsCache = createPublicReadCache<readonly string[]>(1, (error) => {
  console.error('[manga-service] top manga tags background refresh failed', error);
});

async function loadRankedTopMangaTags(): Promise<readonly string[]> {
  const rows = await db
    .select({
      tags: mangas.tags,
      sourceChatId: mangas.sourceChatId,
      sourceChatTitle: mangas.sourceChatTitle,
    })
    .from(mangas)
    .where(eq(mangas.isPublished, 1));
  const counts = new Map<string, number>();
  for (const row of rows) {
    for (const tag of parseMangaTags(row.tags, row)) {
      counts.set(tag, (counts.get(tag) ?? 0) + 1);
    }
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh-Hans-CN'))
    .map(([tag]) => tag);
}

export function clearTopMangaTagsCache(): void {
  topMangaTagsCache.clear();
}

/** Top used tags across published mangas, most-used first. */
export async function listTopMangaTags(limit = 24): Promise<string[]> {
  const ranked = await topMangaTagsCache.get('top-manga-tags', loadRankedTopMangaTags);
  return ranked.slice(0, Math.max(1, limit));
}

export async function listPublishedMangaSitemapData(): Promise<
  Array<{ id: number; slug: string; updatedAt: Date | null; coverUrl: string | null }>
> {
  const rows = await db
    .select({ id: mangas.id, slug: mangas.slug, updatedAt: mangas.updatedAt, coverUrl: mangas.coverUrl })
    .from(mangas)
    .where(eq(mangas.isPublished, 1))
    .orderBy(desc(mangas.updatedAt));
  return rows;
}

export async function getMangaBySlug(slug: string): Promise<MangaDetail | null> {
  const manga = await resolvePublishedManga(slug);
  return manga ? attachChapters(manga) : null;
}

async function attachChapters(manga: MangaSummary): Promise<MangaDetail> {
  const chapters = await listPublishedChapters(manga.id);
  return {
    ...manga,
    chapters,
  };
}

export async function getChapter(
  slug: string,
  number: number,
): Promise<ChapterDetail | null> {
  return (await getMangaReaderData(slug, number))?.chapter ?? null;
}

export type PublishMangaInput = {
  title: string;
  author?: string | null;
  tags?: string[] | null;
  chapterTitle?: string | null;
  sourceKey: string;
  sourceChatId?: string | null;
  sourceChatTitle?: string | null;
  imageUrls: string[];
  coverUrl?: string | null;
  description?: string | null;
};

export type PublishMangaResult =
  | { status: 'ok'; mangaId: number; chapterId: number; slug: string; number: number; pageCount: number }
  | { status: 'duplicate'; sourceKey: string; mangaId?: number; chapterId?: number; slug?: string };

type MangaExecutor = Pick<typeof db, 'select' | 'insert' | 'update' | 'delete' | 'execute'>;

const MAX_MANGA_PUBLISH_PAGES = 500;
const MAX_MANGA_URL_LENGTH = 1000;
const PAGE_INSERT_CHUNK_SIZE = 100;

export function isHttpMangaMediaUrl(value: string): boolean {
  if (!/^https?:\/\//i.test(value) || value.length > MAX_MANGA_URL_LENGTH) return false;
  try {
    const parsed = new URL(value);
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && Boolean(parsed.hostname);
  } catch {
    return false;
  }
}

async function resolveInsertId(
  executor: MangaExecutor,
  insertResult: unknown,
): Promise<number> {
  const header = Array.isArray(insertResult) ? insertResult[0] : insertResult;
  const insertId = Number((header as { insertId?: number } | undefined)?.insertId ?? 0);
  if (insertId > 0) return insertId;

  const fallbackResult = await executor.execute(sql`SELECT LAST_INSERT_ID() AS id`);
  const rows = Array.isArray(fallbackResult) ? fallbackResult[0] : fallbackResult;
  const firstRow = Array.isArray(rows) ? rows[0] : undefined;
  const id = Number((firstRow as { id?: number } | undefined)?.id ?? 0);
  if (!id) throw new Error('Failed to resolve insert id');
  return id;
}

async function insertChapterPagesChunked(
  executor: MangaExecutor,
  rows: ReadonlyArray<{ chapterId: number; index: number; imageUrl: string }>,
): Promise<void> {
  for (let offset = 0; offset < rows.length; offset += PAGE_INSERT_CHUNK_SIZE) {
    await executor.insert(mangaPages).values(rows.slice(offset, offset + PAGE_INSERT_CHUNK_SIZE));
  }
}

async function uniqueSlug(
  executor: MangaExecutor,
  base: string,
  excludeMangaId?: number,
): Promise<string> {
  let candidate = base;
  let n = 2;
  for (;;) {
    const condition =
      excludeMangaId !== undefined
        ? and(eq(mangas.slug, candidate), ne(mangas.id, excludeMangaId))
        : eq(mangas.slug, candidate);
    const [existing] = await executor
      .select({ id: mangas.id })
      .from(mangas)
      .where(condition)
      .limit(1);
    if (!existing) return candidate;
    candidate = `${base}-${n}`;
    n += 1;
  }
}

async function refreshMangaAggregates(
  executor: MangaExecutor,
  mangaId: number,
  extras: {
    title?: string | null;
    chapterTitle?: string | null;
    chapterId?: number | null;
    author?: string | null;
    tags?: string[];
    coverUrl?: string | null;
    sourceChatTitle?: string | null;
    sourceKey?: string | null;
  } = {},
): Promise<string | undefined> {
  const [mangaRow] = await executor.select().from(mangas).where(eq(mangas.id, mangaId)).limit(1);
  if (!mangaRow) return undefined;
  const [chapterCountRow] = await executor
    .select({ count: sql<number>`count(*)` })
    .from(mangaChapters)
    .where(eq(mangaChapters.mangaId, mangaId));
  const [pageCountRow] = await executor
    .select({ count: sql<number>`count(*)` })
    .from(mangaPages)
    .innerJoin(mangaChapters, eq(mangaPages.chapterId, mangaChapters.id))
    .where(eq(mangaChapters.mangaId, mangaId));
  const cleanedNextTitle = cleanMangaDisplayTitle(extras.title);
  const validNextTitle =
    cleanedNextTitle && !isPlaceholderMangaTitle(cleanedNextTitle, extras.sourceKey)
      ? cleanedNextTitle.slice(0, 500)
      : undefined;
  const currentWasPlaceholder = isPlaceholderMangaTitle(mangaRow.title, extras.sourceKey);
  const cleanedCurrentTitle = cleanMangaDisplayTitle(mangaRow.title);
  const resolvedTitle =
    validNextTitle ||
    (!currentWasPlaceholder && cleanedCurrentTitle ? cleanedCurrentTitle : mangaRow.title);
  const resolvedSlug =
    currentWasPlaceholder && validNextTitle && resolvedTitle !== mangaRow.title
      ? await uniqueSlug(executor, slugify(resolvedTitle), mangaRow.id)
      : mangaRow.slug;
  const resolvedIsPublished =
    currentWasPlaceholder && validNextTitle && mangaRow.isPublished === 0
      ? 1
      : mangaRow.isPublished;
  const tagSource = { ...mangaRow, sourceKey: extras.sourceKey };
  await executor
    .update(mangas)
    .set({
      title: resolvedTitle,
      slug: resolvedSlug,
      isPublished: resolvedIsPublished,
      chapterCount: Number(chapterCountRow?.count ?? 0),
      pageCount: Number(pageCountRow?.count ?? 0),
      author: mangaRow.author || extras.author || null,
      tags: JSON.stringify(
        normalizeMangaTags(
          [...parseMangaTags(mangaRow.tags, tagSource), ...(extras.tags || [])],
          tagSource,
        ),
      ),
      coverUrl: mangaRow.coverUrl || extras.coverUrl || null,
      sourceChatTitle: extras.sourceChatTitle ?? mangaRow.sourceChatTitle,
      updatedAt: new Date(),
    })
    .where(eq(mangas.id, mangaId));
  const cleanedChapterTitle = cleanMangaDisplayTitle(extras.chapterTitle);
  const nextChapterTitle =
    cleanedChapterTitle && !isPlaceholderMangaTitle(cleanedChapterTitle, extras.sourceKey)
      ? cleanedChapterTitle.slice(0, 500)
      : undefined;
  if (nextChapterTitle && extras.chapterId) {
    await executor
      .update(mangaChapters)
      .set({ title: nextChapterTitle, updatedAt: new Date() })
      .where(eq(mangaChapters.id, extras.chapterId));
  }
  return resolvedSlug;
}

async function repairExistingMangaMetadata(
  executor: MangaExecutor,
  mangaRow: typeof mangas.$inferSelect,
  chapter: typeof mangaChapters.$inferSelect,
  input: {
    title?: string | null;
    chapterTitle?: string | null;
    author: string | null;
    tags: string[];
    imageUrls: string[];
    coverUrl: string | null;
    description: string | null;
    sourceChatTitle: string | null;
    sourceKey: string;
  },
): Promise<string> {
  const cleanedIncomingTitle = cleanMangaDisplayTitle(input.title);
  const hasValidIncomingTitle = Boolean(
    cleanedIncomingTitle && !isPlaceholderMangaTitle(cleanedIncomingTitle, input.sourceKey),
  );
  const mangaTitleWasPlaceholder = isPlaceholderMangaTitle(mangaRow.title, input.sourceKey);
  const cleanedExistingTitle = cleanMangaDisplayTitle(mangaRow.title);
  const mangaTitleHadDirtyTail = Boolean(
    cleanedExistingTitle && cleanedExistingTitle !== mangaRow.title,
  );

  let nextTitle = mangaRow.title;
  if (mangaTitleWasPlaceholder && hasValidIncomingTitle) {
    nextTitle = cleanedIncomingTitle.slice(0, 500);
  } else if (mangaTitleHadDirtyTail) {
    nextTitle = cleanedExistingTitle.slice(0, 500);
  }

  const nextSlug =
    mangaTitleWasPlaceholder && hasValidIncomingTitle && nextTitle !== mangaRow.title
      ? await uniqueSlug(executor, slugify(nextTitle), mangaRow.id)
      : mangaRow.slug;
  const nextIsPublished =
    mangaTitleWasPlaceholder && hasValidIncomingTitle && mangaRow.isPublished === 0
      ? 1
      : mangaRow.isPublished;
  const nextAuthor = mangaRow.author?.trim() ? mangaRow.author : input.author || null;

  const tagSource = { ...mangaRow, sourceKey: input.sourceKey };
  const existingTags = parseMangaTags(mangaRow.tags, tagSource);
  const mergedTags = normalizeMangaTags([...existingTags, ...input.tags], tagSource);
  const tagsChanged =
    mergedTags.length !== existingTags.length ||
    mergedTags.some((tag, index) => tag !== existingTags[index]);
  const nextTags = tagsChanged
    ? mergedTags.length
      ? JSON.stringify(mergedTags)
      : mangaRow.tags
    : mangaRow.tags;

  const nextCoverUrl = mangaRow.coverUrl?.trim()
    ? mangaRow.coverUrl
    : input.coverUrl || input.imageUrls[0] || null;
  const nextDescription = mangaRow.description?.trim()
    ? mangaRow.description
    : input.description || null;
  const nextSourceChatTitle = mangaRow.sourceChatTitle?.trim()
    ? mangaRow.sourceChatTitle
    : input.sourceChatTitle || null;

  const mangaChanged =
    nextTitle !== mangaRow.title ||
    nextSlug !== mangaRow.slug ||
    nextIsPublished !== mangaRow.isPublished ||
    nextAuthor !== mangaRow.author ||
    nextTags !== mangaRow.tags ||
    nextCoverUrl !== mangaRow.coverUrl ||
    nextDescription !== mangaRow.description ||
    nextSourceChatTitle !== mangaRow.sourceChatTitle;

  if (mangaChanged) {
    await executor
      .update(mangas)
      .set({
        title: nextTitle,
        slug: nextSlug,
        isPublished: nextIsPublished,
        author: nextAuthor,
        tags: nextTags,
        coverUrl: nextCoverUrl,
        description: nextDescription,
        sourceChatTitle: nextSourceChatTitle,
        updatedAt: new Date(),
      })
      .where(eq(mangas.id, mangaRow.id));
    if (tagsChanged || nextIsPublished !== mangaRow.isPublished) {
      clearTopMangaTagsCache();
    }
  }

  const chapterTitleWasPlaceholder =
    !chapter.title?.trim() || isPlaceholderMangaTitle(chapter.title, input.sourceKey);
  const cleanedExistingChapterTitle = cleanMangaDisplayTitle(chapter.title);
  const chapterTitleHadDirtyTail = Boolean(
    chapter.title && cleanedExistingChapterTitle && cleanedExistingChapterTitle !== chapter.title,
  );
  const cleanedIncomingChapterTitle = cleanMangaDisplayTitle(input.chapterTitle);
  const validIncomingChapterTitle =
    cleanedIncomingChapterTitle &&
    !isPlaceholderMangaTitle(cleanedIncomingChapterTitle, input.sourceKey)
      ? cleanedIncomingChapterTitle
      : '';

  let nextChapterTitle = chapter.title;
  if (chapterTitleWasPlaceholder) {
    const fallbackTitle = validIncomingChapterTitle || (hasValidIncomingTitle ? cleanedIncomingTitle : '');
    if (fallbackTitle) {
      nextChapterTitle = fallbackTitle.slice(0, 500);
    }
  } else if (chapterTitleHadDirtyTail) {
    nextChapterTitle = cleanedExistingChapterTitle.slice(0, 500);
  }

  if (nextChapterTitle !== chapter.title) {
    await executor
      .update(mangaChapters)
      .set({
        title: nextChapterTitle,
        updatedAt: new Date(),
      })
      .where(eq(mangaChapters.id, chapter.id));
  }

  return nextSlug;
}

async function appendMangaChapterPages(
  executor: MangaExecutor,
  chapter: typeof mangaChapters.$inferSelect,
  input: {
    title?: string | null;
    chapterTitle?: string | null;
    author: string | null;
    tags: string[];
    imageUrls: string[];
    coverUrl: string | null;
    description: string | null;
    sourceChatTitle: string | null;
    sourceKey: string;
  },
): Promise<PublishMangaResult> {
  const [mangaRow] = await executor
    .select()
    .from(mangas)
    .where(eq(mangas.id, chapter.mangaId))
    .limit(1)
    .for('update');
  const existingPages = await executor
    .select()
    .from(mangaPages)
    .where(eq(mangaPages.chapterId, chapter.id))
    .orderBy(mangaPages.index);
  const seen = new Set(existingPages.map((page) => page.imageUrl));
  const toAdd = input.imageUrls.filter((url) => url && !seen.has(url));

  // 同源再采：图片可能被重新传到图床变成新 URL。页数没有增加时一律视为重复，
  // 不追加页面；若旧记录为 wnacg:xxxx 等占位符或缺省作者/标签，则顺便回填真实元数据。
  if (toAdd.length === 0 || existingPages.length >= input.imageUrls.length) {
    const slug = mangaRow
      ? await repairExistingMangaMetadata(executor, mangaRow, chapter, input)
      : undefined;
    return {
      status: 'duplicate',
      sourceKey: input.sourceKey,
      mangaId: chapter.mangaId,
      chapterId: chapter.id,
      slug,
    };
  }

  if (existingPages.length + toAdd.length > MAX_MANGA_PUBLISH_PAGES) {
    throw new AppError('RESULT_INVALID', `单章页数不能超过 ${MAX_MANGA_PUBLISH_PAGES}`, 400);
  }

  const nextIndex =
    existingPages.length === 0
      ? 0
      : Math.max(...existingPages.map((page) => Number(page.index) || 0)) + 1;
  await insertChapterPagesChunked(
    executor,
    toAdd.map((url, offset) => ({
      chapterId: chapter.id,
      index: nextIndex + offset,
      imageUrl: url,
    })),
  );
  const pageCount = existingPages.length + toAdd.length;
  await executor
    .update(mangaChapters)
    .set({
      pageCount,
      updatedAt: new Date(),
    })
    .where(eq(mangaChapters.id, chapter.id));
  const resolvedSlug = await refreshMangaAggregates(executor, chapter.mangaId, {
    title: input.title,
    chapterTitle: input.chapterTitle,
    chapterId: chapter.id,
    author: input.author,
    tags: input.tags,
    coverUrl: input.coverUrl,
    sourceChatTitle: input.sourceChatTitle,
    sourceKey: input.sourceKey,
  });
  return {
    status: 'ok',
    mangaId: chapter.mangaId,
    chapterId: chapter.id,
    slug: resolvedSlug || mangaRow?.slug || '',
    number: chapter.number,
    pageCount,
  };
}

export async function publishMangaChapterInTransaction(
  tx: MangaExecutor,
  input: PublishMangaInput,
): Promise<PublishMangaResult> {
  const cleanedTitle = cleanMangaDisplayTitle(input.title);
  const author = input.author?.trim() ? input.author.trim().slice(0, 255) : null;
  const tags = normalizeMangaTags(input.tags, input);
  const imageUrls = input.imageUrls.map((u) => u.trim()).filter(Boolean);
  const sourceKey = input.sourceKey.trim();
  const sourceChatId = input.sourceChatId?.trim() ? input.sourceChatId.trim().slice(0, 64) : null;
  const sourceChatTitle = input.sourceChatTitle?.trim()
    ? input.sourceChatTitle.trim().slice(0, 255)
    : null;
  const coverUrl = input.coverUrl?.trim() || null;
  const description = input.description?.trim() ? input.description.trim().slice(0, 20_000) : null;
  const cleanedChapterTitle = cleanMangaDisplayTitle(input.chapterTitle);
  const rawChapterTitle =
    cleanedChapterTitle && !isPlaceholderMangaTitle(cleanedChapterTitle, sourceKey)
      ? cleanedChapterTitle
      : '';

  if (!cleanedTitle || !sourceKey || imageUrls.length === 0) {
    throw new AppError('RESULT_INVALID', 'title, sourceKey and imageUrls are required', 400);
  }
  if (isPlaceholderMangaTitle(cleanedTitle, sourceKey)) {
    throw new AppError('RESULT_INVALID', 'title cannot be a sourceKey placeholder', 400);
  }
  const title = cleanedTitle.slice(0, 500);
  if (sourceKey.length > 255) {
    throw new AppError('RESULT_INVALID', 'sourceKey exceeds 255 characters', 400);
  }
  if (imageUrls.length > MAX_MANGA_PUBLISH_PAGES) {
    throw new AppError(
      'RESULT_INVALID',
      `imageUrls cannot exceed ${MAX_MANGA_PUBLISH_PAGES} pages`,
      400,
    );
  }
  if (imageUrls.some((url) => !isHttpMangaMediaUrl(url))) {
    throw new AppError(
      'RESULT_INVALID',
      `Every imageUrl must be an HTTP(S) URL up to ${MAX_MANGA_URL_LENGTH} characters`,
      400,
    );
  }
  if (coverUrl && !isHttpMangaMediaUrl(coverUrl)) {
    throw new AppError(
      'RESULT_INVALID',
      `coverUrl must be an HTTP(S) URL up to ${MAX_MANGA_URL_LENGTH} characters`,
      400,
    );
  }

  const [dup] = await tx
    .select()
    .from(mangaChapters)
    .where(eq(mangaChapters.sourceKey, sourceKey))
    .limit(1)
    .for('update');
  if (dup) {
    return appendMangaChapterPages(tx, dup, {
      title,
      chapterTitle: (rawChapterTitle || title).slice(0, 500),
      author,
      tags,
      imageUrls,
      coverUrl,
      description,
      sourceChatTitle,
      sourceKey,
    });
  }

  // Find or create manga by title + optional source chat, locking the parent row FOR UPDATE
  // so concurrent chapter publishes serialize chapter numbering cleanly.
  let mangaRow: typeof mangas.$inferSelect | undefined;
  {
    const conditions = [eq(mangas.title, title)];
    if (sourceChatId) {
      conditions.push(eq(mangas.sourceChatId, sourceChatId));
    }
    const [found] = await tx
      .select()
      .from(mangas)
      .where(and(...conditions))
      .limit(1)
      .for('update');
    mangaRow = found;
  }

  if (!mangaRow) {
    const slug = await uniqueSlug(tx, slugify(title));
    const cover = coverUrl || imageUrls[0] || null;
    const insertResult = await tx.insert(mangas).values({
      slug,
      title,
      author,
      tags: tags.length ? JSON.stringify(tags) : null,
      description,
      coverUrl: cover,
      sourceChatId,
      sourceChatTitle,
      chapterCount: 0,
      pageCount: 0,
      isPublished: 1,
    });
    const insertId = await resolveInsertId(tx, insertResult);
    const [created] = await tx
      .select()
      .from(mangas)
      .where(eq(mangas.id, insertId))
      .limit(1)
      .for('update');
    mangaRow = created;
  }

  if (!mangaRow) {
    throw new Error('Failed to create manga');
  }

  const [maxRow] = await tx
    .select({ max: sql<number>`coalesce(max(${mangaChapters.number}), 0)` })
    .from(mangaChapters)
    .where(eq(mangaChapters.mangaId, mangaRow.id));
  const number = Number(maxRow?.max ?? 0) + 1;

  const chapterInsert = await tx.insert(mangaChapters).values({
    mangaId: mangaRow.id,
    number,
    title: (rawChapterTitle || `第 ${number} 话`).slice(0, 500),
    sourceKey,
    pageCount: imageUrls.length,
    isPublished: 1,
  });
  const chapterId = await resolveInsertId(tx, chapterInsert);

  await insertChapterPagesChunked(
    tx,
    imageUrls.map((url, index) => ({
      chapterId,
      index,
      imageUrl: url,
    })),
  );

  await refreshMangaAggregates(tx, mangaRow.id, {
    author,
    tags,
    coverUrl: coverUrl || imageUrls[0] || null,
    sourceChatTitle,
  });

  return {
    status: 'ok',
    mangaId: mangaRow.id,
    chapterId,
    slug: mangaRow.slug,
    number,
    pageCount: imageUrls.length,
  };
}

export async function publishMangaChapter(
  input: PublishMangaInput,
): Promise<PublishMangaResult> {
  const result = await withDbRetry(() =>
    db.transaction((tx) => publishMangaChapterInTransaction(tx, input)),
  );
  if (result.status === 'ok') {
    clearTopMangaTagsCache();
  }
  return result;
}
