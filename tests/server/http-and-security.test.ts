import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { NextRequest } from 'next/server';
import nextConfig from '../../next.config';
import { POST as loginPost } from '../../app/api/auth/login/route';
import { POST as logoutPost } from '../../app/api/auth/logout/route';
import {
  createMangaPublishHandler,
  parsePublishMangaPayload,
} from '@/app/api/manga/publish/handler';
import { POST as favoritesPost } from '../../app/api/me/favorites/route';
import {
  DELETE as mangaProgressDeleteAll,
  POST as mangaProgressMergePost,
} from '../../app/api/me/manga-progress/route';
import {
  DELETE as mangaProgressDeleteOne,
  PUT as mangaProgressPut,
} from '../../app/api/me/manga-progress/[mangaId]/route';
import {
  DELETE as watchProgressDeleteAll,
  POST as watchProgressMergePost,
} from '../../app/api/me/watch-progress/route';
import {
  DELETE as watchProgressDeleteOne,
  GET as watchProgressGetOne,
  PUT as watchProgressPut,
} from '../../app/api/me/watch-progress/[animeId]/route';
import { isTransientDbError, withDbRetry } from '../../lib/db';
import { publishMangaChapterInTransaction } from '../../lib/manga-service';
import { mangaChapters, mangaPages, mangas } from '../../lib/schema';
import {
  assertTrustedOrigin,
  isBrowserRequest,
  parsePositiveIntId,
} from '../../lib/server/http/request-guards';
import {
  AuthRateLimiter,
  IdentityService,
  setIdentityServiceForTests,
} from '../../lib/server/identity';
import type { UserRecord } from '../../lib/server/identity/ports/user-repository';
import {
  AesGcmSecretCipher,
  keyringViewFromRecord,
} from '../../lib/server/infrastructure/crypto/aes-gcm-secret-cipher';
import { AppError } from '../../lib/server/shared/errors';
import {
  setSystemSettingsServiceForTests,
  SystemSettingsService,
} from '../../lib/server/system';
import { defaultSystemSettings } from '../../lib/server/system/domain/settings';
import { verifyTurnstileToken } from '../../lib/server/system/application/turnstile';

test('next.config.ts disables image optimizer relay and sets HSTS + frame-ancestors CSP', async () => {
  assert.equal(nextConfig.images?.unoptimized, true);
  assert.equal(nextConfig.images?.remotePatterns, undefined);

  const headerGroups = await nextConfig.headers!();
  const globalGroup = headerGroups.find((g) => g.source === '/(.*)');
  assert.ok(globalGroup);
  const headerMap = new Map(globalGroup.headers.map((h) => [h.key, h.value]));
  assert.equal(
    headerMap.get('Strict-Transport-Security'),
    'max-age=31536000; includeSubDomains',
  );
  assert.equal(headerMap.get('Content-Security-Policy'), "frame-ancestors 'self'");
});

test('check-app-boundaries.mjs and seed-admin.ts enforce media-proxy ban and session_version column', () => {
  const boundariesSource = readFileSync('scripts/check-app-boundaries.mjs', 'utf8');
  assert.match(boundariesSource, /'app\/cdn-img'/);
  assert.match(boundariesSource, /'lib\/server\/image-proxy\.ts'/);
  assert.match(boundariesSource, /'lib\/server\/image-proxy-hosts\.ts'/);
  assert.match(boundariesSource, /\\\/cdn-img\\b/);

  const chapterHandlerSource = readFileSync(
    'app/api/mangas/[id]/chapters/[number]/handler.ts',
    'utf8',
  );
  assert.doesNotMatch(chapterHandlerSource, /proxied pipeline/i);

  const seedAdminSource = readFileSync('scripts/seed-admin.ts', 'utf8');
  assert.match(seedAdminSource, /session_version\s+INT\s+NOT\s+NULL\s+DEFAULT\s+1/i);
});

test('assertTrustedOrigin allows OkHttp & same-origin requests, and blocks cross-site/mismatched Origin', () => {
  // Native Android OkHttp: omits Origin & Sec-Fetch-Site
  const okHttpReq = new Request('https://www.ixacg.de/api/me/favorites', {
    method: 'POST',
  });
  assert.equal(isBrowserRequest(okHttpReq), false);
  assert.doesNotThrow(() => assertTrustedOrigin(okHttpReq, 'https://www.ixacg.de'));

  // Matching browser Origin
  const sameOriginReq = new Request('https://www.ixacg.de/api/me/favorites', {
    method: 'POST',
    headers: {
      origin: 'https://www.ixacg.de',
      'sec-fetch-site': 'same-origin',
    },
  });
  assert.equal(isBrowserRequest(sameOriginReq), true);
  assert.doesNotThrow(() => assertTrustedOrigin(sameOriginReq, 'https://www.ixacg.de'));

  // Fallback to request URL origin when SITE_URL is unset in tests
  const testLocalReq = new Request('http://localhost:3000/api/me/favorites', {
    method: 'POST',
    headers: { origin: 'http://localhost:3000' },
  });
  assert.doesNotThrow(() => assertTrustedOrigin(testLocalReq, undefined));

  // Reject sibling subdomain, foreign origin, null origin, and Sec-Fetch-Site: cross-site
  const badHeadersList: Array<Record<string, string>> = [
    { origin: 'https://evil.ixacg.de' },
    { origin: 'https://attacker.example' },
    { origin: 'null' },
    { 'sec-fetch-site': 'cross-site' },
    { 'sec-fetch-site': 'same-site' },
  ];
  for (const badHeaders of badHeadersList) {
    const badReq = new Request('https://www.ixacg.de/api/me/favorites', {
      method: 'POST',
      headers: badHeaders,
    });
    assert.throws(
      () => assertTrustedOrigin(badReq, 'https://www.ixacg.de'),
      (err: unknown) => err instanceof AppError && err.status === 403,
    );
  }
});

test('parsePositiveIntId enforces strict /^[1-9]\\d*$/ positive safe integers', () => {
  assert.equal(parsePositiveIntId(1), 1);
  assert.equal(parsePositiveIntId('42'), 42);
  for (const invalid of [
    0,
    -5,
    1.5,
    Number.NaN,
    Number.MAX_SAFE_INTEGER + 1,
    '0',
    '01',
    '-1',
    '12abc',
    '1.0',
    '',
    null,
    undefined,
    {},
  ]) {
    assert.throws(
      () => parsePositiveIntId(invalid),
      (err: unknown) => err instanceof AppError && err.status === 400,
    );
  }
});

test('verifyTurnstileToken passes AbortSignal timeout and maps timeout/network failure to 502 AppError', async () => {
  let receivedSignal: AbortSignal | null | undefined;
  const ok = await verifyTurnstileToken({
    secret: 'sec',
    token: 'tok',
    fetchImpl: async (_url, init) => {
      receivedSignal = init?.signal;
      return new Response(JSON.stringify({ success: true }), { status: 200 });
    },
  });
  assert.equal(ok.success, true);
  assert.ok(receivedSignal instanceof AbortSignal);

  await assert.rejects(
    () =>
      verifyTurnstileToken({
        secret: 'sec',
        token: 'tok',
        fetchImpl: async () => {
          throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
        },
      }),
    (err: unknown) => err instanceof AppError && err.status === 502 && err.retryable === true,
  );
});

test('POST /api/auth/login enforces Turnstile for browser requests, skips for OkHttp, and guards Origin + JSON', async () => {
  const prevSiteUrl = process.env.SITE_URL;
  process.env.SITE_URL = 'https://www.ixacg.de';

  const activeUser: UserRecord = {
    id: 5,
    username: 'member@example.com',
    passwordHash: 'h:password123',
    role: 'user',
    displayName: 'Member',
    isActive: 1,
    sessionVersion: 1,
  };

  let turnstileChecks = 0;
  const cipher = new AesGcmSecretCipher(
    keyringViewFromRecord('k1', { k1: randomBytes(32) }),
  );
  let stored = defaultSystemSettings();
  const identity = new IdentityService(
    {
      async findById(id) {
        return id === activeUser.id ? activeUser : null;
      },
      async findByUsername(u) {
        return u === activeUser.username ? activeUser : null;
      },
      async create() {
        return activeUser;
      },
      async update() {},
      async deleteRegularUser() {
        return false;
      },
      async list() {
        return [activeUser];
      },
    },
    {
      async get() {
        return { isLoggedIn: false };
      },
      async save() {},
      async destroy() {},
    },
    {
      async hash(p) {
        return `h:${p}`;
      },
      async verify(p, h) {
        return h === `h:${p}`;
      },
    },
  );
  const settingsService = new SystemSettingsService(
    {
      async get() {
        return stored;
      },
      async save(next) {
        stored = next;
      },
    },
    {
      async create() {},
      async findByTokenHash() {
        return null;
      },
      async hasPendingForUser() {
        return false;
      },
      async consumeAndActivate() {
        return false;
      },
      async deleteForUser() {},
    },
    cipher,
    identity,
    {
      siteUrl: 'https://www.ixacg.de',
      rateLimiter: new AuthRateLimiter({ maxAttempts: 20 }),
      fetchImpl: async () => {
        turnstileChecks += 1;
        return new Response(JSON.stringify({ success: true }), { status: 200 });
      },
    },
  );
  await settingsService.update({
    turnstile: { enabled: true, siteKey: 'site-k', secretKey: 'secret-k' },
    trust: { turnstileOnLogin: true, turnstileOnRegister: true },
  });

  setIdentityServiceForTests(identity);
  setSystemSettingsServiceForTests(settingsService);

  try {
    // 1) Cross-origin CSRF login rejected with 403
    const crossOrigin = await loginPost(
      new NextRequest('https://www.ixacg.de/api/auth/login', {
        method: 'POST',
        headers: {
          origin: 'https://evil.example',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ email: 'member@example.com', password: 'password123' }),
      }),
    );
    assert.equal(crossOrigin.status, 403);
    assert.equal(crossOrigin.headers.get('cache-control'), 'no-store');

    // 2) Null / malformed JSON returns 400 instead of 500
    for (const rawBody of ['{bad-json', 'null', '[]']) {
      const badJson = await loginPost(
        new NextRequest('https://www.ixacg.de/api/auth/login', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: rawBody,
        }),
      );
      assert.equal(badJson.status, 400);
      assert.equal(badJson.headers.get('cache-control'), 'no-store');
    }

    // 3) Native Android OkHttp (no Origin / Sec-Fetch-Site) skips Turnstile and succeeds
    const androidRes = await loginPost(
      new NextRequest('https://www.ixacg.de/api/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ emailOrUsername: 'member@example.com', password: 'password123' }),
      }),
    );
    assert.equal(androidRes.status, 200);
    assert.equal(turnstileChecks, 0);

    // 4) Browser request (Origin present) without turnstileToken fails Turnstile (400)
    const browserMissingToken = await loginPost(
      new NextRequest('https://www.ixacg.de/api/auth/login', {
        method: 'POST',
        headers: {
          origin: 'https://www.ixacg.de',
          'sec-fetch-site': 'same-origin',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ emailOrUsername: 'member@example.com', password: 'password123' }),
      }),
    );
    assert.equal(browserMissingToken.status, 400);

    // 5) Browser request with valid turnstileToken calls siteverify and succeeds
    const browserWithToken = await loginPost(
      new NextRequest('https://www.ixacg.de/api/auth/login', {
        method: 'POST',
        headers: {
          origin: 'https://www.ixacg.de',
          'sec-fetch-site': 'same-origin',
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          emailOrUsername: 'member@example.com',
          password: 'password123',
          turnstileToken: 'valid-token',
        }),
      }),
    );
    assert.equal(browserWithToken.status, 200);
    assert.equal(turnstileChecks, 1);
  } finally {
    setIdentityServiceForTests(undefined);
    setSystemSettingsServiceForTests(undefined);
    if (prevSiteUrl === undefined) delete process.env.SITE_URL;
    else process.env.SITE_URL = prevSiteUrl;
  }
});

test('CSRF Origin guard and strict JSON/ID validation protect logout and /api/me/** endpoints', async () => {
  const prevSiteUrl = process.env.SITE_URL;
  process.env.SITE_URL = 'https://www.ixacg.de';

  try {
    // Cross-site requests are blocked with 403 across all state-changing endpoints
    const crossSiteHeaders = {
      origin: 'https://evil.ixacg.de',
      'sec-fetch-site': 'cross-site',
      'content-type': 'application/json',
    };
    const crossSiteResponses = await Promise.all([
      logoutPost(new Request('https://www.ixacg.de/api/auth/logout', { method: 'POST', headers: crossSiteHeaders })),
      favoritesPost(new NextRequest('https://www.ixacg.de/api/me/favorites', { method: 'POST', headers: crossSiteHeaders, body: '{}' })),
      watchProgressMergePost(new NextRequest('https://www.ixacg.de/api/me/watch-progress', { method: 'POST', headers: crossSiteHeaders, body: '{}' })),
      watchProgressDeleteAll(new Request('https://www.ixacg.de/api/me/watch-progress', { method: 'DELETE', headers: crossSiteHeaders })),
      watchProgressPut(
        new NextRequest('https://www.ixacg.de/api/me/watch-progress/1', { method: 'PUT', headers: crossSiteHeaders, body: '{}' }),
        { params: Promise.resolve({ animeId: '1' }) },
      ),
      watchProgressDeleteOne(
        new NextRequest('https://www.ixacg.de/api/me/watch-progress/1', { method: 'DELETE', headers: crossSiteHeaders }),
        { params: Promise.resolve({ animeId: '1' }) },
      ),
      mangaProgressMergePost(new NextRequest('https://www.ixacg.de/api/me/manga-progress', { method: 'POST', headers: crossSiteHeaders, body: '{}' })),
      mangaProgressDeleteAll(new Request('https://www.ixacg.de/api/me/manga-progress', { method: 'DELETE', headers: crossSiteHeaders })),
      mangaProgressPut(
        new NextRequest('https://www.ixacg.de/api/me/manga-progress/1', { method: 'PUT', headers: crossSiteHeaders, body: '{}' }),
        { params: Promise.resolve({ mangaId: '1' }) },
      ),
      mangaProgressDeleteOne(
        new NextRequest('https://www.ixacg.de/api/me/manga-progress/1', { method: 'DELETE', headers: crossSiteHeaders }),
        { params: Promise.resolve({ mangaId: '1' }) },
      ),
    ]);
    for (const res of crossSiteResponses) {
      assert.equal(res.status, 403);
      assert.equal(res.headers.get('cache-control'), 'no-store');
    }

    // Malformed JSON, null bodies, trailing-garbage path IDs ("12abc"), and INT overflow return 400 (never 500)
    const badInputs = await Promise.all([
      favoritesPost(new NextRequest('https://www.ixacg.de/api/me/favorites', { method: 'POST', body: 'null' })),
      favoritesPost(
        new NextRequest('https://www.ixacg.de/api/me/favorites', {
          method: 'POST',
          body: JSON.stringify({ kind: 'anime', id: '12abc' }),
        }),
      ),
      watchProgressMergePost(
        new NextRequest('https://www.ixacg.de/api/me/watch-progress', {
          method: 'POST',
          body: JSON.stringify({ rows: 123 }),
        }),
      ),
      watchProgressMergePost(
        new NextRequest('https://www.ixacg.de/api/me/watch-progress', {
          method: 'POST',
          body: JSON.stringify({ rows: [null] }),
        }),
      ),
      watchProgressGetOne(
        new NextRequest('https://www.ixacg.de/api/me/watch-progress/12abc'),
        { params: Promise.resolve({ animeId: '12abc' }) },
      ),
      watchProgressPut(
        new NextRequest('https://www.ixacg.de/api/me/watch-progress/1', {
          method: 'PUT',
          body: 'not-json',
        }),
        { params: Promise.resolve({ animeId: '1' }) },
      ),
      mangaProgressMergePost(
        new NextRequest('https://www.ixacg.de/api/me/manga-progress', {
          method: 'POST',
          body: JSON.stringify({ rows: [{ mangaId: 1, chapterNumber: 9_999_999_999 }] }),
        }),
      ),
      mangaProgressPut(
        new NextRequest('https://www.ixacg.de/api/me/manga-progress/12abc', {
          method: 'PUT',
          body: JSON.stringify({ chapterNumber: 1, pageIndex: 0 }),
        }),
        { params: Promise.resolve({ mangaId: '12abc' }) },
      ),
      mangaProgressPut(
        new NextRequest('https://www.ixacg.de/api/me/manga-progress/1', {
          method: 'PUT',
          body: JSON.stringify({ chapterNumber: 2_147_483_648, pageIndex: 0 }),
        }),
        { params: Promise.resolve({ mangaId: '1' }) },
      ),
    ]);

    for (const res of badInputs) {
      assert.equal(res.status, 400);
      assert.equal(res.headers.get('cache-control'), 'no-store');
    }
  } finally {
    if (prevSiteUrl === undefined) delete process.env.SITE_URL;
    else process.env.SITE_URL = prevSiteUrl;
  }
});

test('withDbRetry only retries transient connection/deadlock failures, never Drizzle non-transient Failed query errors', async () => {
  const dupQueryError = new Error('Failed query: insert into `mangas` values (?)\nparams: slug', {
    cause: Object.assign(new Error("Duplicate entry 'slug'"), { code: 'ER_DUP_ENTRY' }),
  });
  assert.equal(isTransientDbError(dupQueryError), false);

  let nonTransientAttempts = 0;
  await assert.rejects(
    () =>
      withDbRetry(async () => {
        nonTransientAttempts += 1;
        throw dupQueryError;
      }, 2),
    (err: unknown) => err === dupQueryError,
  );
  assert.equal(nonTransientAttempts, 1, 'deterministic SQL error must fail on attempt 1 without retry');

  const deadlockQueryError = new Error('Failed query: update `mangas` set `page_count` = ?', {
    cause: Object.assign(new Error('Deadlock found when trying to get lock'), {
      code: 'ER_LOCK_DEADLOCK',
    }),
  });
  assert.equal(isTransientDbError(deadlockQueryError), true);

  let transientAttempts = 0;
  const recovered = await withDbRetry(async () => {
    transientAttempts += 1;
    if (transientAttempts === 1) throw deadlockQueryError;
    return 'ok';
  }, 2);
  assert.equal(recovered, 'ok');
  assert.equal(transientAttempts, 2);

  const dbSource = readFileSync('lib/db.ts', 'utf8');
  assert.match(dbSource, /queueLimit:\s*64/);
  assert.doesNotMatch(dbSource, /includes\(['"]Failed query['"]\)/);
});

test('/api/manga/publish enforces Zod bounds, constant-time key + IP failure rate limit, and lazy after() IndexNow', async () => {
  // 1) Payload validation bounds
  assert.throws(
    () =>
      parsePublishMangaPayload({
        title: 'Manga',
        sourceKey: 'src-1',
        imageUrls: ['javascript:alert(1)'],
      }),
    (err: unknown) => err instanceof AppError && err.status === 400,
  );
  assert.throws(
    () =>
      parsePublishMangaPayload({
        title: 'Manga',
        sourceKey: 'src-1',
        imageUrls: [123 as unknown as string],
      }),
    (err: unknown) => err instanceof AppError && err.status === 400,
  );
  assert.throws(
    () =>
      parsePublishMangaPayload({
        title: 'Manga',
        sourceKey: 'src-1',
        imageUrls: Array.from({ length: 501 }, (_, i) => `https://img.example/${i}.webp`),
      }),
    (err: unknown) => err instanceof AppError && err.status === 400,
  );

  const validPayload = parsePublishMangaPayload({
    title: '  Valid Manga  ',
    source_key: 'tg:1001',
    image_urls: ['https://img.example/1.webp', 'https://img.example/2.webp'],
    tag_names: ['纯爱'],
  });
  assert.equal(validPayload.title, 'Valid Manga');
  assert.equal(validPayload.sourceKey, 'tg:1001');
  assert.equal(validPayload.imageUrls.length, 2);

  // 2) Constant-time publish key check + IP failure rate limit
  const cipher = new AesGcmSecretCipher(
    keyringViewFromRecord('k1', { k1: randomBytes(32) }),
  );
  let stored = defaultSystemSettings();
  const limiter = new AuthRateLimiter({ maxAttempts: 3, windowMs: 60_000 });
  const settingsService = new SystemSettingsService(
    {
      async get() {
        return stored;
      },
      async save(next) {
        stored = next;
      },
    },
    {
      async create() {},
      async findByTokenHash() {
        return null;
      },
      async hasPendingForUser() {
        return false;
      },
      async consumeAndActivate() {
        return false;
      },
      async deleteForUser() {},
    },
    cipher,
    new IdentityService(
      {
        async findById() {
          return null;
        },
        async findByUsername() {
          return null;
        },
        async create() {
          throw new Error('unused');
        },
        async update() {},
        async deleteRegularUser() {
          return false;
        },
        async list() {
          return [];
        },
      },
      {
        async get() {
          return { isLoggedIn: false };
        },
        async save() {},
        async destroy() {},
      },
      {
        async hash(p) {
          return p;
        },
        async verify() {
          return false;
        },
      },
    ),
    { rateLimiter: limiter },
  );
  await settingsService.update({
    manga: { enabled: true, publishSecret: 'correct-horse-battery-staple' },
  });

  // Valid key succeeds any number of times without consuming failure quota
  for (let i = 0; i < 6; i += 1) {
    await settingsService.assertMangaPublishKey('correct-horse-battery-staple', '198.51.100.10');
  }

  // Invalid keys from an attacker IP fail with 401 up to maxAttempts, then block with 429
  for (let i = 0; i < 3; i += 1) {
    await assert.rejects(
      () => settingsService.assertMangaPublishKey('wrong-key', '198.51.100.99'),
      (err: unknown) => err instanceof AppError && err.status === 401,
    );
  }
  await assert.rejects(
    () => settingsService.assertMangaPublishKey('correct-horse-battery-staple', '198.51.100.99'),
    (err: unknown) =>
      err instanceof AppError && err.code === 'SOURCE_RATE_LIMITED' && err.status === 429,
  );

  // 3) Route handler schedules IndexNow lazily via callback and returns Cache-Control: no-store
  let indexNowCalls = 0;
  const scheduledCallbacks: Array<() => void | Promise<unknown>> = [];
  const handler = createMangaPublishHandler({
    assertPublishKey: (key, ip) => settingsService.assertMangaPublishKey(key, ip),
    publishChapter: async (input) => ({
      status: 'ok',
      mangaId: 88,
      chapterId: 101,
      slug: 'valid-manga',
      number: 1,
      pageCount: input.imageUrls.length,
    }),
    scheduleAfter: (cb) => {
      assert.equal(typeof cb, 'function', 'after() must receive a lazy callback');
      scheduledCallbacks.push(cb);
    },
    notifyIndexNowFn: async () => {
      indexNowCalls += 1;
    },
  });

  const nullJsonRes = await handler(
    new Request('https://www.ixacg.de/api/manga/publish', {
      method: 'POST',
      headers: {
        'x-manga-publish-key': 'correct-horse-battery-staple',
        'content-type': 'application/json',
      },
      body: 'null',
    }),
  );
  assert.equal(nullJsonRes.status, 400);
  assert.equal(nullJsonRes.headers.get('cache-control'), 'no-store');

  const okRes = await handler(
    new Request('https://www.ixacg.de/api/manga/publish', {
      method: 'POST',
      headers: {
        'x-manga-publish-key': 'correct-horse-battery-staple',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        title: 'Valid Manga',
        sourceKey: 'tg:1001',
        imageUrls: ['https://img.example/1.webp'],
      }),
    }),
  );
  assert.equal(okRes.status, 201);
  assert.equal(okRes.headers.get('cache-control'), 'no-store');
  assert.equal(indexNowCalls, 0, 'notifyIndexNow must not run eagerly before after() executes');
  assert.equal(scheduledCallbacks.length, 1);
  await scheduledCallbacks[0]!();
  assert.equal(indexNowCalls, 1);

  // 4) Placeholder titles and promo-only titles are rejected with 400 before publishChapter runs
  for (const badBody of [
    {
      title: 'wnacg:416937',
      sourceKey: 'wnacg:416937',
      imageUrls: ['https://img.example/1.webp'],
    },
    {
      title: 'wnacg：416937',
      sourceKey: 'wnacg:416937',
      imageUrls: ['https://img.example/1.webp'],
    },
    {
      title: 'custom-feed-key-77',
      sourceKey: 'CUSTOM-FEED-KEY-77',
      imageUrls: ['https://img.example/1.webp'],
    },
    {
      title: '绅士漫画源：https://www.wnacg.com/photos-index-aid-299908.html ♥️ 点击观看 ♠️',
      sourceKey: 'tg:299908',
      imageUrls: ['https://img.example/1.webp'],
    },
  ]) {
    const badRes = await handler(
      new Request('https://www.ixacg.de/api/manga/publish', {
        method: 'POST',
        headers: {
          'x-manga-publish-key': 'correct-horse-battery-staple',
          'content-type': 'application/json',
        },
        body: JSON.stringify(badBody),
      }),
    );
    assert.equal(badRes.status, 400);
    assert.equal(badRes.headers.get('cache-control'), 'no-store');
  }

  // Promo tails are stripped from payload title/chapterTitle, and placeholder chapterTitle is dropped
  const cleanedPayload = parsePublishMangaPayload({
    title:
      '家庭内NTR～僕以外、全員シてた～(2)「第二話なつこ(姉)」 除我以外的全家人都臣服于黑人留学生的大鸡巴（第二部）（姐篇） 绅士漫画源：https://www.wnacg.com/photos-index-aid-299908.html ♥️ 点击观看 ♠️',
    chapterTitle: 'wnacg:299908',
    sourceKey: 'wnacg:299908',
    imageUrls: ['https://img.example/1.webp'],
  });
  assert.equal(
    cleanedPayload.title,
    '家庭内NTR～僕以外、全員シてた～(2)「第二話なつこ(姉)」 除我以外的全家人都臣服于黑人留学生的大鸡巴（第二部）（姐篇）',
  );
  assert.equal(cleanedPayload.chapterTitle, null);
});

test('publishMangaChapterInTransaction rejects placeholder titles and auto-repairs existing placeholder rows on duplicate sourceKey', async () => {
  // 1) Direct transaction call rejects placeholder title with 400 AppError
  await assert.rejects(
    () =>
      publishMangaChapterInTransaction({} as never, {
        title: 'wnacg:416937',
        sourceKey: 'wnacg:416937',
        imageUrls: ['https://image.ixacg.de/file/1.jpg'],
      }),
    (err: unknown) => err instanceof AppError && err.status === 400 && err.code === 'RESULT_INVALID',
  );

  // 2) Duplicate sourceKey with real metadata repairs existing unpublished wnacg:416937 placeholder row
  const now = new Date('2026-12-23T02:50:41.000Z');
  let storedManga = {
    id: 3412,
    slug: 'wnacg416937',
    title: 'wnacg:416937',
    author: null as string | null,
    tags: '[]' as string | null,
    description: null as string | null,
    coverUrl: 'https://image.ixacg.de/file/1.jpg' as string | null,
    sourceChatId: 'wnacg' as string | null,
    sourceChatTitle: 'WNACG' as string | null,
    chapterCount: 1,
    pageCount: 2,
    isPublished: 0,
    createdAt: now,
    updatedAt: now,
  };
  let storedChapter = {
    id: 3903,
    mangaId: 3412,
    number: 1,
    title: 'wnacg:416937' as string | null,
    sourceKey: 'wnacg:416937',
    pageCount: 2,
    isPublished: 1,
    createdAt: now,
    updatedAt: now,
  };
  const storedPages = [
    { id: 1, chapterId: 3903, index: 0, imageUrl: 'https://image.ixacg.de/file/1.jpg', createdAt: now },
    { id: 2, chapterId: 3903, index: 1, imageUrl: 'https://image.ixacg.de/file/2.jpg', createdAt: now },
  ];
  const collidingSlugs = new Set(['曖昧僕-彼女']);
  const mangaUpdates: Array<Record<string, unknown>> = [];
  const chapterUpdates: Array<Record<string, unknown>> = [];
  let slugLookupCount = 0;

  const mockTx = {
    select(projection?: Record<string, unknown>) {
      return {
        from(table: unknown) {
          return {
            where() {
              if (table === mangaPages) {
                return {
                  async orderBy() {
                    return storedPages;
                  },
                };
              }
              return {
                limit() {
                  if (table === mangas && projection && 'id' in projection) {
                    slugLookupCount += 1;
                    const hitsCollision = slugLookupCount === 1 && collidingSlugs.size > 0;
                    return Promise.resolve(hitsCollision ? [{ id: 3410 }] : []);
                  }
                  return {
                    async for() {
                      if (table === mangaChapters) return [storedChapter];
                      if (table === mangas) return [storedManga];
                      return [];
                    },
                  };
                },
              };
            },
          };
        },
      };
    },
    update(table: unknown) {
      return {
        set(patch: Record<string, unknown>) {
          return {
            async where() {
              if (table === mangas) {
                mangaUpdates.push(patch);
                storedManga = { ...storedManga, ...patch } as typeof storedManga;
              } else if (table === mangaChapters) {
                chapterUpdates.push(patch);
                storedChapter = { ...storedChapter, ...patch } as typeof storedChapter;
              }
            },
          };
        },
      };
    },
    insert() {
      throw new Error('duplicate sourceKey repair must not insert new rows');
    },
    delete() {
      throw new Error('unused');
    },
    execute() {
      throw new Error('unused');
    },
  };

  const repairResult = await publishMangaChapterInTransaction(mockTx as never, {
    title: '曖昧な僕ら 彼女はたぶん、これからめちゃくちゃセックスする 绅士漫画源：https://www.wnacg.com/photos-index-aid-416937.html ♥️ 点击观看 ♠️',
    author: 'ツクヨミ',
    tags: ['劇情', '長篇', '第1話 [ツクヨミ] 章节预览'],
    chapterTitle: 'wnacg:416937',
    sourceKey: 'wnacg:416937',
    sourceChatId: 'wnacg',
    sourceChatTitle: 'WNACG',
    imageUrls: [
      'https://image.ixacg.de/file/reupload-1.jpg',
      'https://image.ixacg.de/file/reupload-2.jpg',
    ],
  });

  assert.deepEqual(repairResult, {
    status: 'duplicate',
    sourceKey: 'wnacg:416937',
    mangaId: 3412,
    chapterId: 3903,
    slug: '曖昧僕-彼女-2',
  });
  assert.equal(mangaUpdates.length, 1);
  assert.equal(
    storedManga.title,
    '曖昧な僕ら 彼女はたぶん、これからめちゃくちゃセックスする',
  );
  assert.equal(storedManga.slug, '曖昧僕-彼女-2');
  assert.equal(storedManga.author, 'ツクヨミ');
  assert.equal(storedManga.tags, JSON.stringify(['劇情', '長篇']));
  assert.equal(storedManga.isPublished, 1, 'repaired placeholder work must be restored to published');
  assert.equal(chapterUpdates.length, 1);
  assert.equal(
    storedChapter.title,
    '曖昧な僕ら 彼女はたぶん、これからめちゃくちゃセックスする',
  );

  // 3) Re-pushing the same already-repaired duplicate performs zero UPDATE writes
  mangaUpdates.length = 0;
  chapterUpdates.length = 0;
  const noopDuplicate = await publishMangaChapterInTransaction(mockTx as never, {
    title: '曖昧な僕ら 彼女はたぶん、これからめちゃくちゃセックスする',
    author: 'ツクヨミ',
    tags: ['劇情', '長篇'],
    sourceKey: 'wnacg:416937',
    sourceChatId: 'wnacg',
    sourceChatTitle: 'WNACG',
    imageUrls: [
      'https://image.ixacg.de/file/reupload-1.jpg',
      'https://image.ixacg.de/file/reupload-2.jpg',
    ],
  });
  assert.equal(noopDuplicate.status, 'duplicate');
  assert.equal(noopDuplicate.slug, '曖昧僕-彼女-2');
  assert.equal(mangaUpdates.length, 0);
  assert.equal(chapterUpdates.length, 0);

  // 4) Migration 0023 cleans promo tails and unpublishes remaining placeholder rows
  const migration0023 = readFileSync(
    'drizzle/migrations/0023-clean-placeholder-manga-titles.sql',
    'utf8',
  );
  assert.match(migration0023, /绅士漫画源/);
  assert.match(migration0023, /SET[\s\S]*?is_published`\s*=\s*0/);
});
