import { desc, eq, inArray, like, or, sql } from 'drizzle-orm';
import { db, withDbRetry } from '@/lib/db';
import {
  animeTags,
  animes,
  mediaSources,
  tags,
  userEvents,
  userFavorites,
  userWatchProgress,
} from '@/lib/schema';
import { nowIso } from '@/lib/utils';
import { normalizeAnimeTags, stripTagParentheses } from '@/lib/tag-display';
import { AppError } from '../../shared/errors';
import { escapeLike } from '../../catalog/domain/recommendation';
import type {
  AdminAnimeListItem,
  AdminAnimeSaveInput,
  AdminCatalogRepository,
  AdminTagSaveInput,
} from '../../catalog/application/admin-catalog-service';

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

async function executeOptionalTableCleanup(
  executor: typeof db | Tx,
  statement: ReturnType<typeof sql>,
): Promise<void> {
  try {
    await executor.execute(statement);
  } catch (error) {
    const cause =
      error && typeof error === 'object' && 'cause' in error
        ? (error as { cause?: { code?: string; errno?: number } }).cause
        : undefined;
    const code = (error as { code?: string })?.code ?? cause?.code;
    const errno = (error as { errno?: number })?.errno ?? cause?.errno;
    if (code === 'ER_NO_SUCH_TABLE' || errno === 1146) return;
    throw error;
  }
}

/**
 * Hard-delete one anime and every dependent row that references it.
 * `user_list_items`, `anime_view_days`, and `anime_view_dedup` are outside drizzle schema.
 * Order: dependents first, then `animes` (anime_tags has FK to animes without CASCADE).
 */
export async function deleteAnimeAndDependents(
  executor: typeof db | Tx,
  id: number,
): Promise<void> {
  await executor.delete(animeTags).where(eq(animeTags.animeId, id));
  await executor.delete(mediaSources).where(eq(mediaSources.animeId, id));
  await executor.delete(userWatchProgress).where(eq(userWatchProgress.animeId, id));
  await executor.delete(userFavorites).where(eq(userFavorites.animeId, id));
  await executor.delete(userEvents).where(eq(userEvents.animeId, id));
  // user_list_items and view tables live outside drizzle schema; keep the same transaction.
  await executor.execute(sql`DELETE FROM user_list_items WHERE anime_id = ${id}`);
  await executeOptionalTableCleanup(executor, sql`DELETE FROM anime_view_days WHERE anime_id = ${id}`);
  await executeOptionalTableCleanup(executor, sql`DELETE FROM anime_view_dedup WHERE anime_id = ${id}`);
  await executor.delete(animes).where(eq(animes.id, id));
}

export async function insertAnimeReturningId(
  executor: typeof db | Tx,
  values: typeof animes.$inferInsert,
): Promise<number> {
  const result = await executor.insert(animes).values(values);
  const header = Array.isArray(result) ? result[0] : result;
  const insertId = Number((header as { insertId?: number })?.insertId ?? 0);
  if (insertId > 0) return insertId;

  // Fallback for drivers that omit insertId on the drizzle wrapper: run on the same executor (`tx`).
  const fallbackResult = await executor.execute(sql`SELECT LAST_INSERT_ID() AS id`);
  const rows = Array.isArray(fallbackResult) ? fallbackResult[0] : fallbackResult;
  const firstRow = Array.isArray(rows) ? rows[0] : undefined;
  const id = Number((firstRow as { id?: number } | undefined)?.id ?? 0);
  if (!id) throw new Error('Failed to resolve insert id');
  return id;
}

function isDuplicateEntryError(error: unknown): boolean {
  const cause =
    error && typeof error === 'object' && 'cause' in error
      ? (error as { cause?: { code?: string; errno?: number } }).cause
      : undefined;
  const code = (error as { code?: string })?.code ?? cause?.code;
  const errno = (error as { errno?: number })?.errno ?? cause?.errno;
  return code === 'ER_DUP_ENTRY' || errno === 1062;
}

export async function upsertCleanTagRow(
  executor: typeof db | Tx,
  input: AdminTagSaveInput,
): Promise<number> {
  const cleanName = stripTagParentheses(input.name);
  if (!cleanName || cleanName.length > 100) {
    throw new AppError('RESULT_INVALID', '名称必填', 400);
  }

  const directMatches = await executor
    .select({
      id: tags.id,
      name: tags.name,
      description: tags.description,
    })
    .from(tags)
    .where(eq(tags.name, cleanName))
    .limit(1);
  let existing: (typeof directMatches)[number] | undefined = directMatches[0];

  if (!existing) {
    const allRows = await executor
      .select({
        id: tags.id,
        name: tags.name,
        description: tags.description,
      })
      .from(tags);
    const normalizedMatch = normalizeAnimeTags(allRows).find(
      (row) => row.name.toLowerCase() === cleanName.toLowerCase(),
    );
    if (normalizedMatch) {
      existing = allRows.find((row) => row.id === normalizedMatch.id);
    }
  }

  const targetId = input.id && Number.isFinite(input.id) ? Number(input.id) : null;
  if (targetId) {
    if (existing && existing.id !== targetId) {
      const sourceLinks = await executor
        .select({ animeId: animeTags.animeId })
        .from(animeTags)
        .where(eq(animeTags.tagId, targetId));
      if (sourceLinks.length > 0) {
        const existingLinks = await executor
          .select({ animeId: animeTags.animeId })
          .from(animeTags)
          .where(eq(animeTags.tagId, existing.id));
        const linkedAnimeIds = new Set(existingLinks.map((row) => row.animeId));
        const missingAnimeIds = [
          ...new Set(sourceLinks.map((row) => row.animeId)),
        ].filter((animeId) => !linkedAnimeIds.has(animeId));
        if (missingAnimeIds.length > 0) {
          await executor.insert(animeTags).values(
            missingAnimeIds.map((animeId) => ({
              animeId,
              tagId: existing.id,
              createdAt: nowIso(),
              updatedAt: nowIso(),
            })),
          );
        }
        await executor.delete(animeTags).where(eq(animeTags.tagId, targetId));
      }
      await executor.delete(tags).where(eq(tags.id, targetId));
      await executor
        .update(tags)
        .set({
          name: cleanName,
          description: input.description ?? existing.description ?? null,
          updatedAt: nowIso(),
        })
        .where(eq(tags.id, existing.id));
      return existing.id;
    }

    await executor
      .update(tags)
      .set({
        name: cleanName,
        description: input.description ?? null,
        updatedAt: nowIso(),
      })
      .where(eq(tags.id, targetId));
    return targetId;
  }

  if (existing) {
    const nextDescription = existing.description ?? input.description ?? null;
    if (existing.name !== cleanName || nextDescription !== existing.description) {
      await executor
        .update(tags)
        .set({
          name: cleanName,
          description: nextDescription,
          updatedAt: nowIso(),
        })
        .where(eq(tags.id, existing.id));
    }
    return existing.id;
  }

  try {
    const result = await executor.insert(tags).values({
      name: cleanName,
      description: input.description ?? null,
      createdAt: nowIso(),
      updatedAt: nowIso(),
    });
    const header = Array.isArray(result) ? result[0] : result;
    const insertId = Number((header as { insertId?: number })?.insertId ?? 0);
    if (insertId > 0) return insertId;
  } catch (error) {
    if (!isDuplicateEntryError(error)) throw error;
  }

  const [row] = await executor
    .select({ id: tags.id })
    .from(tags)
    .where(eq(tags.name, cleanName))
    .limit(1);
  if (!row) throw new Error('Failed to create tag');
  return row.id;
}

export async function resolveCanonicalWriteTagIds(
  executor: typeof db | Tx,
  input: { tagIds?: readonly number[]; tagNames?: readonly string[] },
): Promise<number[]> {
  const rawTagIds = [
    ...new Set((input.tagIds ?? []).filter((id) => Number.isInteger(id) && id > 0)),
  ];
  const seenKeys = new Set<string>();
  const resolvedIds: number[] = [];

  if (rawTagIds.length > 0) {
    const rows = await executor
      .select({ id: tags.id, name: tags.name })
      .from(tags)
      .where(inArray(tags.id, rawTagIds));
    const byId = new Map(rows.map((row) => [row.id, row]));

    for (const rawId of rawTagIds) {
      const row = byId.get(rawId);
      if (!row) continue;
      const cleanName = stripTagParentheses(row.name);
      if (!cleanName || cleanName.length > 100) continue;
      const key = cleanName.toLowerCase();
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);

      if (row.name === cleanName) {
        resolvedIds.push(row.id);
      } else {
        const [cleanRow] = await executor
          .select({ id: tags.id })
          .from(tags)
          .where(eq(tags.name, cleanName))
          .limit(1);
        resolvedIds.push(cleanRow ? cleanRow.id : row.id);
      }
    }
  }

  if (input.tagNames?.length) {
    for (const rawName of input.tagNames) {
      const cleanName = stripTagParentheses(rawName);
      if (!cleanName || cleanName.length > 100) continue;
      const key = cleanName.toLowerCase();
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      const id = await upsertCleanTagRow(executor, { name: cleanName });
      resolvedIds.push(id);
    }
  }

  return [...new Set(resolvedIds)];
}

export async function replaceAnimeTags(
  executor: typeof db | Tx,
  animeId: number,
  tagIds: readonly number[],
) {
  const uniqueTagIds = [
    ...new Set(tagIds.filter((id) => Number.isInteger(id) && id > 0)),
  ];
  await executor.delete(animeTags).where(eq(animeTags.animeId, animeId));
  if (!uniqueTagIds.length) return;
  await executor.insert(animeTags).values(
    uniqueTagIds.map((tagId) => ({
      animeId,
      tagId,
      createdAt: nowIso(),
      updatedAt: nowIso(),
    })),
  );
}

export class MariaDbAdminCatalogRepository implements AdminCatalogRepository {
  saveAnimeTransactional(input: AdminAnimeSaveInput): Promise<number> {
    return withDbRetry(async () => {
      const payload = {
        title: input.title,
        titleEnglish: input.titleEnglish ?? null,
        titleJapanese: input.titleJapanese ?? null,
        description: input.description ?? null,
        cover: input.cover ?? null,
        fanart: input.fanart ?? null,
        videoUrl: input.videoUrl,
        isActive: input.isActive ?? 1,
        updatedAt: nowIso(),
      };

      return db.transaction(async (tx) => {
        let animeId = input.id && Number.isFinite(input.id) ? Number(input.id) : null;
        if (animeId) {
          await tx.update(animes).set(payload).where(eq(animes.id, animeId));
        } else {
          animeId = await insertAnimeReturningId(tx, {
            ...payload,
            viewCount: 0,
            // Column default only; favourite counts are never read from here.
            favoriteCount: 0,
            createdAt: nowIso(),
          });
        }
        const canonicalTagIds = await resolveCanonicalWriteTagIds(tx, {
          tagIds: input.tagIds,
          tagNames: input.tagNames,
        });
        await replaceAnimeTags(tx, animeId, canonicalTagIds);
        return animeId;
      });
    });
  }

  deleteAnimeTransactional(id: number): Promise<void> {
    return withDbRetry(async () => {
      await db.transaction(async (tx) => {
        await deleteAnimeAndDependents(tx, id);
      });
    });
  }

  setAnimeActive(id: number, isActive: number): Promise<void> {
    return withDbRetry(async () => {
      await db
        .update(animes)
        .set({ isActive, updatedAt: nowIso() })
        .where(eq(animes.id, id));
    });
  }

  saveTag(input: AdminTagSaveInput): Promise<number> {
    return withDbRetry(async () =>
      db.transaction(async (tx) => upsertCleanTagRow(tx, input)),
    );
  }

  deleteTagIfUnlinked(id: number): Promise<void> {
    return withDbRetry(async () => {
      await db.delete(tags).where(eq(tags.id, id));
    });
  }

  countTagLinks(tagId: number): Promise<number> {
    return withDbRetry(async () => {
      const [row] = await db
        .select({ count: sql<number>`count(*)` })
        .from(animeTags)
        .where(eq(animeTags.tagId, tagId));
      return Number(row?.count ?? 0);
    });
  }

  searchAnimes(q: string, page: number): Promise<{ data: AdminAnimeListItem[]; total: number }> {
    return withDbRetry(async () => {
      const limit = 30;
      const offset = (Math.max(1, page) - 1) * limit;
      const needle = q.trim().slice(0, 100);
      const pattern = needle ? `%${escapeLike(needle)}%` : '';
      const where = needle
        ? or(like(animes.title, pattern), like(animes.titleJapanese, pattern))
        : undefined;
      const data = await db
        .select({
          id: animes.id,
          title: animes.title,
          cover: animes.cover,
          isActive: animes.isActive,
          viewCount: animes.viewCount,
          videoUrl: animes.videoUrl,
        })
        .from(animes)
        .where(where)
        .orderBy(desc(animes.id))
        .limit(limit)
        .offset(offset);
      const [countRow] = await db
        .select({ count: sql<number>`count(*)` })
        .from(animes)
        .where(where);
      return { data, total: Number(countRow.count) };
    });
  }
}

let defaultAdminRepo: MariaDbAdminCatalogRepository | undefined;

export function getMariaDbAdminCatalogRepository(): MariaDbAdminCatalogRepository {
  defaultAdminRepo ??= new MariaDbAdminCatalogRepository();
  return defaultAdminRepo;
}
