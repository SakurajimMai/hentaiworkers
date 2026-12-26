import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { AppError } from '../../lib/server/shared/errors';
import {
  getMangaProgressForCurrentUser,
  MAX_MANGA_CHAPTER_NUMBER,
  MAX_MANGA_PAGE_INDEX,
  normalizeMangaProgressInput,
} from '../../lib/server/manga-progress';

test('manga progress input bounds chapterNumber to 1..100000 and clamps pageIndex to 0..100000', () => {
  assert.throws(
    () => normalizeMangaProgressInput({ chapterNumber: 0 }),
    (error: unknown) => error instanceof AppError && error.code === 'RESULT_INVALID',
  );
  assert.throws(
    () => normalizeMangaProgressInput({ chapterNumber: 'nope' }),
    AppError,
  );
  assert.throws(
    () => normalizeMangaProgressInput({ chapterNumber: MAX_MANGA_CHAPTER_NUMBER + 1 }),
    (error: unknown) => error instanceof AppError && error.code === 'RESULT_INVALID',
  );
  assert.throws(
    () => normalizeMangaProgressInput({ chapterNumber: 3_000_000_000 }),
    (error: unknown) => error instanceof AppError && error.code === 'RESULT_INVALID',
  );
  assert.deepEqual(normalizeMangaProgressInput({ chapterNumber: 3, pageIndex: -2 }), {
    chapterNumber: 3,
    pageIndex: 0,
  });
  assert.deepEqual(normalizeMangaProgressInput({ chapterNumber: '12', pageIndex: '4' }), {
    chapterNumber: 12,
    pageIndex: 4,
  });
  assert.deepEqual(
    normalizeMangaProgressInput({
      chapterNumber: MAX_MANGA_CHAPTER_NUMBER,
      pageIndex: 9_999_999_999,
    }),
    {
      chapterNumber: MAX_MANGA_CHAPTER_NUMBER,
      pageIndex: MAX_MANGA_PAGE_INDEX,
    },
  );
});

test('ensureMangaProgressSchema keeps composite pagination index aligned with migration 0019', () => {
  const source = readFileSync(
    new URL('../../lib/server/manga-progress.ts', import.meta.url),
    'utf8',
  );
  assert.match(
    source,
    /KEY manga_reading_progress_user_last_id_idx \(user_id, last_read_at, id\)/,
  );
});

test('getMangaProgressForCurrentUser returns saved position for authenticated users and null on guest or error', async () => {
  let schemaCalls = 0;
  let queryCalls = 0;

  assert.equal(
    await getMangaProgressForCurrentUser(0, {
      getCurrentUser: async () => ({ id: 7 }),
      ensureSchema: async () => {
        schemaCalls += 1;
      },
      queryPosition: async () => {
        queryCalls += 1;
        return { chapter_number: 1, page_index: 0 };
      },
    }),
    null,
  );
  assert.equal(schemaCalls, 0);
  assert.equal(queryCalls, 0);

  assert.equal(
    await getMangaProgressForCurrentUser(42, {
      getCurrentUser: async () => null,
      ensureSchema: async () => {
        schemaCalls += 1;
      },
      queryPosition: async () => {
        queryCalls += 1;
        return { chapter_number: 1, page_index: 0 };
      },
    }),
    null,
  );
  assert.equal(schemaCalls, 0);
  assert.equal(queryCalls, 0);

  assert.deepEqual(
    await getMangaProgressForCurrentUser(42, {
      getCurrentUser: async () => ({ id: 7 }),
      ensureSchema: async () => {
        schemaCalls += 1;
      },
      queryPosition: async (userId, mangaId) => {
        queryCalls += 1;
        assert.equal(userId, 7);
        assert.equal(mangaId, 42);
        return { chapter_number: 5, page_index: 18 };
      },
    }),
    { chapterNumber: 5, pageIndex: 18 },
  );
  assert.equal(schemaCalls, 1);
  assert.equal(queryCalls, 1);

  assert.equal(
    await getMangaProgressForCurrentUser(42, {
      getCurrentUser: async () => ({ id: 7 }),
      ensureSchema: async () => undefined,
      queryPosition: async () => {
        throw new Error('transient db outage');
      },
    }),
    null,
  );
});
