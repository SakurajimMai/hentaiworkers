import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { build } from 'esbuild';

test('MariaDbFavoritesRepository fast-paths ensureFavoritesListId when system favorites list already exists', async () => {
  const bundle = await build({
    entryPoints: ['lib/server/infrastructure/database/mariadb-favorites-repository.ts'],
    bundle: true,
    write: false,
    platform: 'node',
    format: 'cjs',
    plugins: [
      {
        name: 'database-fixture',
        setup(api) {
          api.onResolve({ filter: /^@\/lib\/db$/ }, () => ({ path: 'db', namespace: 'fixture' }));
          api.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({
            contents:
              'export const pool = fixture.pool; export const withConsistentRead = fn => fn(fixture.pool); export const withDbRetry = fn => fn();',
          }));
        },
      },
    ],
  });

  // Case A: system list already exists -> zero INSERT or user_favorites backfill queries
  const fastQueries: string[] = [];
  const fastPool = {
    async query(sql: string) {
      fastQueries.push(sql);
      if (sql.includes('FROM user_lists')) return [[{ id: 77 }]];
      if (sql.includes('FROM user_list_items')) return [[{ id: 501 }]];
      return [[]];
    },
  };
  const modFast = {
    exports: {} as {
      MariaDbFavoritesRepository: new () => {
        isFavorite(userId: number, animeId: number): Promise<boolean>;
      };
    },
  };
  new Function('module', 'exports', 'require', 'fixture', bundle.outputFiles[0].text)(
    modFast,
    modFast.exports,
    createRequire(import.meta.url),
    { pool: fastPool },
  );
  const repoFast = new modFast.exports.MariaDbFavoritesRepository();
  assert.equal(await repoFast.isFavorite(9, 42), true);
  assert.equal(fastQueries.length, 2);
  assert.ok(!fastQueries.some((q) => q.includes('INSERT INTO')));
  assert.ok(!fastQueries.some((q) => q.includes('user_favorites')));

  // Case B: system list missing on first visit -> provisions list + runs one-way backfill
  const coldQueries: string[] = [];
  let listCreated = false;
  const coldPool = {
    async query(sql: string) {
      coldQueries.push(sql);
      if (sql.includes('SELECT id FROM user_lists')) {
        return [listCreated ? [{ id: 88 }] : []];
      }
      if (sql.includes('INSERT INTO user_lists')) {
        listCreated = true;
        return [{}];
      }
      return [[]];
    },
  };
  const modCold = {
    exports: {} as {
      MariaDbFavoritesRepository: new () => {
        isFavorite(userId: number, animeId: number): Promise<boolean>;
      };
    },
  };
  new Function('module', 'exports', 'require', 'fixture', bundle.outputFiles[0].text)(
    modCold,
    modCold.exports,
    createRequire(import.meta.url),
    { pool: coldPool },
  );
  const repoCold = new modCold.exports.MariaDbFavoritesRepository();
  assert.equal(await repoCold.isFavorite(10, 42), false);
  assert.ok(coldQueries.some((q) => q.includes('INSERT INTO user_lists')));
  assert.ok(coldQueries.some((q) => q.includes('FROM user_favorites')));
});

test('insertAnimeReturningId executes LAST_INSERT_ID() on tx executor and deleteAnimeAndDependents cleans view tables', async () => {
  const executedSql: string[] = [];
  const deletedTables = new Set<unknown>();
  const mockExecutor = {
    insert() {
      return {
        async values() {
          // Simulate driver omitting insertId on ResultSetHeader
          return [{ insertId: 0 }];
        },
      };
    },
    delete(table: unknown) {
      deletedTables.add(table);
      return {
        async where() {},
      };
    },
    async execute(query: { queryChunks?: unknown[] }) {
      const text = JSON.stringify(query);
      executedSql.push(text);
      if (text.includes('LAST_INSERT_ID')) {
        return [[{ id: 321 }]];
      }
      return [[]];
    },
  };

  const {
    deleteAnimeAndDependents,
    insertAnimeReturningId,
  } = await import('../../lib/server/infrastructure/database/mariadb-admin-catalog-repository');

  const resolvedId = await insertAnimeReturningId(mockExecutor as never, {
    title: 'Test',
    videoUrl: 'https://cdn.example/v.mp4',
  });
  assert.equal(resolvedId, 321);
  assert.ok(executedSql.some((s) => s.includes('LAST_INSERT_ID')));

  executedSql.length = 0;
  await deleteAnimeAndDependents(mockExecutor as never, 321);
  assert.ok(executedSql.some((s) => s.includes('user_list_items')));
  assert.ok(executedSql.some((s) => s.includes('anime_view_days')));
  assert.ok(executedSql.some((s) => s.includes('anime_view_dedup')));
  assert.equal(deletedTables.size, 6);
});

test('manga-service & manga-admin use StaleReadCache, LEFT JOIN ranking, LIKE escaping, transactions, and dependent cleanup', () => {
  const mangaServiceSource = readFileSync('lib/manga-service.ts', 'utf8');
  assert.match(mangaServiceSource, /createPublicReadCache/);
  assert.match(mangaServiceSource, /\.leftJoin\(rankScores/);
  assert.doesNotMatch(
    mangaServiceSource,
    /SELECT SUM\(view_count\) FROM manga_view_days[\s\S]*?WHERE manga_id = \$\{mangas\.id\}/,
  );
  assert.match(mangaServiceSource, /escapeLike\(q\)/);
  assert.match(mangaServiceSource, /db\.transaction\(\(tx\)\s*=>\s*publishMangaChapterInTransaction\(tx,\s*input\)\)/);
  assert.match(mangaServiceSource, /\.for\('update'\)/);

  const mangaAdminSource = readFileSync('lib/server/manga-admin.ts', 'utf8');
  assert.match(mangaAdminSource, /escapeLike\(q\)/);
  for (const table of [
    'manga_favorites',
    'manga_reading_progress',
    'manga_view_days',
    'manga_view_dedup',
  ]) {
    assert.match(
      mangaAdminSource,
      new RegExp(`DELETE FROM ${table} WHERE manga_id =`),
      `deleteAdminManga must clean ${table}`,
    );
  }
});
