import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { generateMetadata as generateBrowseMetadata } from '../../app/(site)/browse/page';
import { generateMetadata as generateWatchMetadata } from '../../app/(site)/watch/[id]/page';
import { extractScraperCollisionBaseTagName, isScraperCollisionTagName } from '../../lib/sitemap';
import {
  hasTagParentheses,
  normalizeAnimeTagDisplayName,
  normalizeAnimeTags,
  resolveBrowseTagFromList,
  resolveSiblingTagIds,
  resolveWatchDisplayTags,
  stripTagParentheses,
} from '../../lib/tag-display';
import { setCatalogQueryServiceForTests } from '../../lib/server/catalog';
import {
  AdminCatalogService,
  type AdminAnimeSaveInput,
  type AdminCatalogRepository,
  type AdminTagSaveInput,
} from '../../lib/server/catalog/application/admin-catalog-service';
import { CatalogQueryService } from '../../lib/server/catalog/application/catalog-query-service';
import { InMemoryCatalogRepository } from '../../lib/server/catalog/testing/in-memory-catalog-repository';
import { AppError } from '../../lib/server/shared/errors';

async function withMutedConsoleError<T>(run: () => Promise<T>): Promise<T> {
  const original = console.error;
  console.error = () => {};
  try {
    return await run();
  } finally {
    console.error = original;
  }
}

test('stripTagParentheses removes half-width, full-width, nested and stray parens and drops junk tokens', () => {
  assert.equal(stripTagParentheses('口交 (2)'), '口交');
  assert.equal(stripTagParentheses('JK（1）'), 'JK');
  assert.equal(stripTagParentheses('丸子頭 (1)'), '丸子頭');
  assert.equal(stripTagParentheses('# 雷火劍'), '# 雷火劍');
  assert.equal(stripTagParentheses('科幻 & 冒险'), '科幻 & 冒险');
  assert.equal(stripTagParentheses('A (outer (inner)) B'), 'A B');
  assert.equal(stripTagParentheses('A（全角 (半角 2)）'), 'A');
  assert.equal(stripTagParentheses('混用括号 (1）'), '混用括号');
  assert.equal(stripTagParentheses('残缺左括号 (2'), '残缺左括号 2');
  assert.equal(stripTagParentheses('口交 ('), '口交');
  assert.equal(stripTagParentheses('add'), '');
  assert.equal(stripTagParentheses(' REMOVE '), '');
  assert.equal(stripTagParentheses('Add (1)'), '');
  assert.equal(stripTagParentheses('(1)'), '');
  assert.equal(stripTagParentheses('（2）'), '');
  assert.equal(stripTagParentheses('()'), '');
  assert.equal(stripTagParentheses('   '), '');
  assert.equal(stripTagParentheses(null), '');
  assert.equal(stripTagParentheses(undefined), '');
  assert.equal(normalizeAnimeTagDisplayName('處女 (1)'), '處女');
  assert.equal(hasTagParentheses('JK (1)'), true);
  assert.equal(hasTagParentheses('JK（1）'), true);
  assert.equal(hasTagParentheses('JK'), false);
  assert.equal(extractScraperCollisionBaseTagName('JK（1）'), 'JK');
  assert.equal(isScraperCollisionTagName('JK（1）'), true);
});

test('normalizeAnimeTags and CatalogQueryService.getById/listTags clean and deduplicate tags seamlessly', async () => {
  const repo = new InMemoryCatalogRepository();
  repo.seedTag({ id: 5, name: 'JK (1)', description: 'duplicate-lower-id' });
  repo.seedTag({ id: 13, name: 'JK', description: '女高中生' });
  repo.seedTag({ id: 894, name: '口交 (2)', description: null });
  repo.seedTag({ id: 926, name: '處女（1）', description: null });
  repo.seedTag({ id: 1150, name: '哭泣 (1)', description: null });
  repo.seedTag({ id: 1054, name: '哭泣 (2)', description: 'older-row' });
  repo.seedTag({ id: 913, name: 'add', description: null });
  repo.seedTag({ id: 914, name: ' REMOVE ', description: null });

  repo.seedAnime({
    id: 2859,
    title: '姐妹調教飼育者 6',
    isActive: 1,
    tagIds: [5, 13, 894, 926, 1150, 1054, 913, 914],
  });

  const service = new CatalogQueryService(repo);
  const detail = await service.getById(2859);
  assert.ok(detail);
  assert.deepEqual(detail.tags, [
    { id: 13, name: 'JK', description: '女高中生' },
    { id: 894, name: '口交', description: null },
    { id: 926, name: '處女', description: null },
    { id: 1054, name: '哭泣', description: 'older-row' },
  ]);
  for (const tag of detail.tags) {
    assert.deepEqual(Object.keys(tag).sort(), ['description', 'id', 'name']);
    assert.doesNotMatch(tag.name, /[()（）]/);
  }

  const allTags = await service.listTags();
  assert.deepEqual(allTags, [
    { id: 13, name: 'JK' },
    { id: 894, name: '口交' },
    { id: 1054, name: '哭泣' },
    { id: 926, name: '處女' },
  ]);
});

test('resolveWatchDisplayTags and WatchPage generateMetadata omit parentheses and link canonical base tag IDs', async () => {
  const animeTags = [
    { id: 966, name: 'JK (1)', description: null },
    { id: 894, name: '口交 (2)', description: null },
    { id: 1160, name: '丸子頭 (1)', description: null },
    { id: 913, name: 'add', description: null },
  ];
  const catalogTags = [
    { id: 13, name: 'JK' },
    { id: 69, name: '口交' },
    { id: 966, name: 'JK (1)' },
    { id: 1160, name: '丸子頭 (1)' },
  ];

  assert.deepEqual(resolveWatchDisplayTags(animeTags, catalogTags), [
    { id: 13, name: 'JK', description: null },
    { id: 69, name: '口交', description: null },
    { id: 1160, name: '丸子頭', description: null },
  ]);

  const repo = new InMemoryCatalogRepository();
  repo.seedTag({ id: 13, name: 'JK', description: null });
  repo.seedTag({ id: 966, name: 'JK (1)', description: null });
  repo.seedTag({ id: 894, name: '口交 (2)', description: null });
  repo.seedTag({ id: 1160, name: '丸子頭（1）', description: null });
  repo.seedTag({ id: 913, name: 'add', description: null });
  repo.seedAnime({
    id: 2859,
    title: '姐妹調教飼育者 6',
    description: '',
    isActive: 1,
    tagIds: [966, 894, 1160, 913],
  });

  setCatalogQueryServiceForTests(new CatalogQueryService(repo));
  try {
    const meta = await withMutedConsoleError(() =>
      generateWatchMetadata({ params: Promise.resolve({ id: '2859' }) }),
    );
    assert.deepEqual(meta.keywords, ['JK', '口交', '丸子頭']);
    assert.match(String(meta.description ?? ''), /JK、口交、丸子頭/);
    assert.doesNotMatch(String(meta.description ?? ''), /\(\d+\)|（\d+）/);
  } finally {
    setCatalogQueryServiceForTests(undefined);
  }
});

test('list({ tagId }) matches sibling numbered/parenthesized tag IDs without duplicating multi-tagged works', async () => {
  const repo = new InMemoryCatalogRepository();
  repo.seedTag({ id: 13, name: 'JK', description: null });
  repo.seedTag({ id: 966, name: 'JK (1)', description: null });
  repo.seedTag({ id: 986, name: 'jk（2）', description: null });
  repo.seedTag({ id: 1160, name: '丸子頭 (1)', description: null });
  repo.seedTag({ id: 913, name: 'add', description: null });
  repo.seedTag({ id: 914, name: 'remove', description: null });

  assert.deepEqual(
    resolveSiblingTagIds(13, await repo.listTags()).sort((a, b) => a - b),
    [13, 966, 986],
  );
  assert.deepEqual(resolveSiblingTagIds(913, await repo.listTags()), [913]);

  repo.seedAnime({ id: 101, title: 'Base JK Work', isActive: 1, createdAt: '2026-01-01', tagIds: [13] });
  repo.seedAnime({ id: 2859, title: 'Numbered JK Work', isActive: 1, createdAt: '2026-01-02', tagIds: [966] });
  repo.seedAnime({ id: 3001, title: 'Multi-Sibling JK Work', isActive: 1, createdAt: '2026-01-03', tagIds: [13, 966, 986] });
  repo.seedAnime({ id: 4001, title: 'Other Tag Work', isActive: 1, createdAt: '2026-01-04', tagIds: [1160] });

  const service = new CatalogQueryService(repo);
  const byBaseTag = await service.list({ tagId: 13, sort: 'latest' });
  assert.equal(byBaseTag.pagination.total, 3);
  assert.deepEqual(byBaseTag.data.map((item) => item.id), [3001, 2859, 101]);

  const bySiblingTag = await service.list({ tagId: 966, sort: 'latest' });
  assert.equal(bySiblingTag.pagination.total, 3);
  assert.deepEqual(bySiblingTag.data.map((item) => item.id), [3001, 2859, 101]);

  const adapterSource = readFileSync(
    'lib/server/infrastructure/database/mariadb-catalog-repository.ts',
    'utf8',
  );
  assert.match(adapterSource, /resolveSiblingTagIds\(input\.tagId,\s*allTagRows\)/);
  assert.match(adapterSource, /EXISTS\s*\(\s*SELECT 1\s*FROM \$\{animeTags\}/);
});

test('/browse?tag= strips parentheses in visible title/description while preserving SEO collision canonicalization', async () => {
  const rawTags = [
    { id: 13, name: 'JK' },
    { id: 966, name: 'JK (1)' },
    { id: 1160, name: '丸子頭 (1)' },
    { id: 913, name: 'add' },
  ];

  assert.deepEqual(resolveBrowseTagFromList(13, rawTags), {
    name: 'JK',
    isJunk: false,
    isCollision: false,
    canonicalTagId: 13,
  });
  assert.deepEqual(resolveBrowseTagFromList(966, rawTags), {
    name: 'JK',
    isJunk: false,
    isCollision: true,
    canonicalTagId: 13,
  });
  assert.deepEqual(resolveBrowseTagFromList(1160, rawTags), {
    name: '丸子頭',
    isJunk: false,
    isCollision: true,
    canonicalTagId: undefined,
  });
  assert.deepEqual(resolveBrowseTagFromList(913, rawTags), {
    name: '',
    isJunk: true,
    isCollision: false,
  });

  const repo = new InMemoryCatalogRepository();
  for (const tag of rawTags) {
    repo.seedTag({ ...tag, description: null });
  }
  repo.seedAnime({ id: 2859, title: '姐妹調教飼育者 6', isActive: 1, tagIds: [966, 1160] });

  setCatalogQueryServiceForTests(new CatalogQueryService(repo));
  try {
    const canonicalMeta = await withMutedConsoleError(() =>
      generateBrowseMetadata({ searchParams: Promise.resolve({ tag: '13' }) }),
    );
    assert.equal(canonicalMeta.title, 'JK · 里番');
    assert.equal(canonicalMeta.alternates?.canonical, '/browse?tag=13');
    assert.equal((canonicalMeta.robots as { index?: boolean })?.index, true);

    const collisionMeta = await withMutedConsoleError(() =>
      generateBrowseMetadata({ searchParams: Promise.resolve({ tag: '966' }) }),
    );
    assert.equal(collisionMeta.title, 'JK · 里番');
    assert.doesNotMatch(String(collisionMeta.description ?? ''), /\(1\)/);
    assert.equal(collisionMeta.alternates?.canonical, '/browse?tag=13');
    assert.deepEqual(collisionMeta.robots, { index: false, follow: true });

    const orphanNumberedMeta = await withMutedConsoleError(() =>
      generateBrowseMetadata({ searchParams: Promise.resolve({ tag: '1160' }) }),
    );
    assert.equal(orphanNumberedMeta.title, '丸子頭 · 里番');
    assert.doesNotMatch(String(orphanNumberedMeta.description ?? ''), /\(1\)/);
    assert.equal(orphanNumberedMeta.alternates?.canonical, '/browse');
    assert.deepEqual(orphanNumberedMeta.robots, { index: false, follow: true });
  } finally {
    setCatalogQueryServiceForTests(undefined);
  }
});

test('write paths normalize tag names, reject junk tokens, and migration 0022 + schema enforce unique tag indexes', async () => {
  const savedTags: AdminTagSaveInput[] = [];
  const savedAnimes: AdminAnimeSaveInput[] = [];
  const fakeAdminRepo: AdminCatalogRepository = {
    async saveAnimeTransactional(input) {
      savedAnimes.push(input);
      return 1;
    },
    async deleteAnimeTransactional() {},
    async setAnimeActive() {},
    async saveTag(input) {
      savedTags.push(input);
      return 42;
    },
    async deleteTagIfUnlinked() {},
    async searchAnimes() {
      return { data: [], total: 0 };
    },
    async countTagLinks() {
      return 0;
    },
  };

  const adminService = new AdminCatalogService(fakeAdminRepo);
  await adminService.saveTag({ name: '口交 (2)' });
  await adminService.saveTag({ name: ' JK（1） ' });
  assert.deepEqual(
    savedTags.map((item) => item.name),
    ['口交', 'JK'],
  );

  for (const invalid of ['', '   ', 'add', ' REMOVE ', '(1)', '（2）', 'add (1)']) {
    await assert.rejects(
      () => adminService.saveTag({ name: invalid }),
      (err: unknown) => err instanceof AppError && err.code === 'RESULT_INVALID',
      `expected saveTag to reject "${invalid}"`,
    );
  }

  await adminService.saveAnime({
    title: '测试作品',
    videoUrl: 'https://example.com/v.mp4',
    tagIds: [13, 13, 69],
    tagNames: ['JK (1)', 'jk（2）', '丸子頭 (1)', 'add', 'remove'],
  });
  assert.deepEqual(savedAnimes[0]?.tagIds, [13, 69]);
  assert.deepEqual(savedAnimes[0]?.tagNames, ['JK', '丸子頭']);

  const schemaSource = readFileSync('lib/schema.ts', 'utf8');
  assert.match(schemaSource, /uniqueIndex\('tags_name_uidx'\)\.on\(t\.name\)/);
  assert.match(
    schemaSource,
    /uniqueIndex\('anime_tags_anime_tag_uidx'\)\.on\(t\.animeId,\s*t\.tagId\)/,
  );

  const migrationSql = readFileSync('drizzle/migrations/0022-dedupe-anime-tags.sql', 'utf8');
  assert.match(migrationSql, /IN \('add', 'remove'\)/i);
  assert.match(migrationSql, /ADD UNIQUE INDEX IF NOT EXISTS `tags_name_uidx` \(`name`\)/i);
  assert.match(
    migrationSql,
    /ADD UNIQUE INDEX IF NOT EXISTS `anime_tags_anime_tag_uidx` \(`anime_id`, `tag_id`\)/i,
  );
});
