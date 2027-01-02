import { isActiveRow, normalizeListQuery } from '../domain/recommendation';
import { catalogPageForPrecedingCount } from '@/lib/catalog-page';
import { resolveSiblingTagIds } from '@/lib/tag-display';
import type {
  AnimeDetail,
  AnimeSeed,
  AnimeSimilarItem,
  CatalogListQuery,
  CatalogPage,
  SitemapData,
  TagSummary,
} from '../domain/models';
import type {
  CatalogReadRepository,
  PopularQuery,
  SharedTagsQuery,
  TitlePrefixQuery,
} from '../ports/catalog-read-repository';

type TagRecord = TagSummary & { description: string | null };

/** Mirrors the `user_lists` row shape that owns anime favourites. */
export type UserListRecord = Readonly<{
  id: number;
  listType: string;
  isSystem: number;
}>;

/** Mirrors a `user_list_items` row. */
export type UserListItemRecord = Readonly<{
  listId: number;
  animeId: number;
}>;

export class InMemoryCatalogRepository implements CatalogReadRepository {
  private readonly animes = new Map<number, AnimeSeed>();
  private readonly tags = new Map<number, TagRecord>();
  private readonly userLists = new Map<number, UserListRecord>();
  private readonly userListItems: UserListItemRecord[] = [];

  seedAnime(seed: AnimeSeed) {
    this.animes.set(seed.id, {
      videoUrl: 'https://example.com/video.mp4',
      ...seed,
    });
  }

  seedTag(tag: TagRecord) {
    this.tags.set(tag.id, tag);
  }

  seedUserList(list: UserListRecord) {
    this.userLists.set(list.id, list);
  }

  seedUserListItem(item: UserListItemRecord) {
    this.userListItems.push(item);
  }

  async list(input: CatalogListQuery): Promise<CatalogPage> {
    const { page, limit, sort, activeOnly, offset } = normalizeListQuery(input);
    let rows = [...this.animes.values()];

    if (activeOnly) {
      rows = rows.filter((row) => isActiveRow(row.isActive));
    }
    if (input.search) {
      const needle = input.search.toLowerCase();
      rows = rows.filter(
        (row) =>
          row.title.toLowerCase().includes(needle)
          || (row.titleJapanese ?? '').toLowerCase().includes(needle)
          || (row.titleEnglish ?? '').toLowerCase().includes(needle)
          || (row.description ?? '').toLowerCase().includes(needle),
      );
    }
    if (input.tagId !== undefined) {
      const siblingTagIds = new Set(
        resolveSiblingTagIds(input.tagId, [...this.tags.values()]),
      );
      rows = rows.filter((row) => (row.tagIds ?? []).some((id) => siblingTagIds.has(id)));
    }

    rows.sort((a, b) => {
      if (sort === 'popular') {
        return (b.viewCount ?? 0) - (a.viewCount ?? 0) || b.id - a.id;
      }
      const aTime = a.updatedAt ?? a.createdAt ?? '';
      const bTime = b.updatedAt ?? b.createdAt ?? '';
      return bTime.localeCompare(aTime) || b.id - a.id;
    });

    const total = rows.length;
    const pageRows = rows.slice(offset, offset + limit).map((row) => ({
      id: row.id,
      title: row.title,
      cover: row.cover ?? null,
      viewCount: row.viewCount ?? null,
      titleEnglish: row.titleEnglish ?? null,
    }));

    return {
      data: pageRows,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit)),
      },
    };
  }

  async getById(id: number): Promise<AnimeDetail | null> {
    const row = this.animes.get(id);
    if (!row) return null;
    const tags = (row.tagIds ?? [])
      .map((tagId) => this.tags.get(tagId))
      .filter((tag): tag is TagRecord => !!tag)
      .map((tag) => ({
        id: tag.id,
        name: tag.name,
        description: tag.description,
      }));

    return {
      id: row.id,
      title: row.title,
      titleEnglish: row.titleEnglish ?? null,
      titleJapanese: row.titleJapanese ?? null,
      description: row.description ?? null,
      cover: row.cover ?? null,
      fanart: row.fanart ?? null,
      videoUrl: row.videoUrl ?? 'https://example.com/video.mp4',
      releaseYear: row.releaseYear ?? null,
      releaseDate: row.releaseDate ?? null,
      viewCount: row.viewCount ?? null,
      // The stored column is dead; CatalogQueryService composes the real count.
      favoriteCount: null,
      isActive: row.isActive ?? null,
      categoryId: row.categoryId ?? null,
      createdAt: row.createdAt ?? null,
      updatedAt: row.updatedAt ?? null,
      tags,
    };
  }

  /** Only system favourites lists count; custom lists are ignored. */
  async countFavorites(animeId: number): Promise<number> {
    const systemFavoriteListIds = new Set(
      [...this.userLists.values()]
        .filter((list) => list.listType === 'favorites' && list.isSystem === 1)
        .map((list) => list.id),
    );
    return this.userListItems.filter(
      (item) => item.animeId === animeId && systemFavoriteListIds.has(item.listId),
    ).length;
  }

  async listTags(): Promise<ReadonlyArray<TagSummary>> {
    return [...this.tags.values()]
      .map(({ id, name }) => ({ id, name }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  async findCatalogPage(input: { animeId: number; pageSize: number }): Promise<number> {
    const size = Math.max(1, Math.trunc(input.pageSize));
    const ordered = [...this.animes.values()]
      .filter((row) => isActiveRow(row.isActive))
      .sort((a, b) => {
        const left = a.updatedAt ?? a.createdAt ?? '';
        const right = b.updatedAt ?? b.createdAt ?? '';
        return right.localeCompare(left) || b.id - a.id;
      });
    const index = ordered.findIndex((row) => row.id === input.animeId);
    return index < 0 ? 1 : catalogPageForPrecedingCount(index, size);
  }

  async getSitemapData(): Promise<SitemapData> {
    const activeRows = [...this.animes.values()].filter((row) => isActiveRow(row.isActive));
    const animes = activeRows.map((row) => ({
      id: row.id,
      createdAt: row.createdAt ?? null,
      updatedAt: row.updatedAt ?? null,
      cover: row.cover ?? null,
    }));
    const latestByTag = new Map<number, string>();
    for (const row of activeRows) {
      const stamp = row.updatedAt ?? row.createdAt ?? null;
      if (!stamp) continue;
      for (const tagId of row.tagIds ?? []) {
        const prev = latestByTag.get(tagId);
        if (!prev || stamp.localeCompare(prev) > 0) {
          latestByTag.set(tagId, stamp);
        }
      }
    }
    const tags = (await this.listTags()).map((tag) => ({
      ...tag,
      updatedAt: latestByTag.get(tag.id) ?? null,
    }));
    return { animes, tags };
  }

  async listByTitlePrefix(input: TitlePrefixQuery): Promise<ReadonlyArray<AnimeSimilarItem>> {
    const prefix = input.prefix.toLowerCase();
    return [...this.animes.values()]
      .filter((row) => isActiveRow(row.isActive))
      .filter((row) => !input.excludeIds.includes(row.id))
      .filter((row) => {
        const title = row.title.toLowerCase();
        const jp = (row.titleJapanese ?? '').toLowerCase();
        return title.startsWith(prefix) || jp.startsWith(prefix);
      })
      .sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? ''))
      .slice(0, input.limit)
      .map((row) => this.toSimilar(row));
  }

  async listBySharedTags(input: SharedTagsQuery): Promise<ReadonlyArray<AnimeSimilarItem>> {
    const wanted = new Set(input.tagIds);
    return [...this.animes.values()]
      .filter((row) => isActiveRow(row.isActive))
      .filter((row) => !input.excludeIds.includes(row.id))
      .map((row) => {
        const matches = (row.tagIds ?? []).filter((id) => wanted.has(id)).length;
        return { row, matches };
      })
      .filter((item) => item.matches > 0)
      .sort(
        (a, b) =>
          b.matches - a.matches
          || (b.row.viewCount ?? 0) - (a.row.viewCount ?? 0),
      )
      .slice(0, input.limit)
      .map(({ row, matches }) => ({ ...this.toSimilar(row), matches }));
  }

  async listPopular(input: PopularQuery): Promise<ReadonlyArray<AnimeSimilarItem>> {
    return [...this.animes.values()]
      .filter((row) => isActiveRow(row.isActive))
      .filter((row) => !input.excludeIds.includes(row.id))
      .sort((a, b) => (b.viewCount ?? 0) - (a.viewCount ?? 0))
      .slice(0, input.limit)
      .map((row) => this.toSimilar(row));
  }

  async listTagIdsForAnime(animeId: number): Promise<ReadonlyArray<number>> {
    return this.animes.get(animeId)?.tagIds ?? [];
  }

  private toSimilar(row: AnimeSeed): AnimeSimilarItem {
    return {
      id: row.id,
      title: row.title,
      cover: row.cover ?? null,
      fanart: row.fanart ?? null,
      viewCount: row.viewCount ?? null,
    };
  }
}
