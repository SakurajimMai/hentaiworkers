import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import test from 'node:test';
import { build } from 'esbuild';
import { verifyAdminOrNotFound } from '../../app/admin/auth';
import type { UserRecord } from '../../lib/server/identity/ports/user-repository';
import { AppError } from '../../lib/server/shared/errors';

function collectAdminPages(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = resolve(dir, entry.name);
    if (entry.isDirectory()) return collectAdminPages(full);
    return entry.isFile() && entry.name === 'page.tsx' ? [full] : [];
  });
}

test('verifyAdminOrNotFound translates AUTH_REQUIRED into stealth notFound() and rethrows DB errors', async () => {
  const admin: UserRecord = {
    id: 1,
    username: 'admin@example.com',
    passwordHash: 'hash',
    role: 'admin',
    displayName: 'Admin',
    isActive: 1,
    sessionVersion: 3,
  };

  let notFoundCalls = 0;
  const triggerNotFound = (): never => {
    notFoundCalls += 1;
    const err = new Error('NEXT_HTTP_ERROR_FALLBACK;404');
    throw err;
  };

  const resolved = await verifyAdminOrNotFound(async () => admin, triggerNotFound);
  assert.deepEqual(resolved, admin);
  assert.equal(notFoundCalls, 0);

  await assert.rejects(
    () =>
      verifyAdminOrNotFound(
        async () => {
          throw new AppError('AUTH_REQUIRED', '未授权', 401);
        },
        triggerNotFound,
      ),
    /NEXT_HTTP_ERROR_FALLBACK;404/,
  );
  assert.equal(notFoundCalls, 1);

  await assert.rejects(
    () =>
      verifyAdminOrNotFound(
        async () => {
          throw new Error('database offline');
        },
        triggerNotFound,
      ),
    /database offline/,
  );
  assert.equal(notFoundCalls, 1);
});

test('app/admin/layout.tsx and every app/admin/**/page.tsx enforce requireAdminOrNotFound()', () => {
  const layoutSource = readFileSync('app/admin/layout.tsx', 'utf8');
  assert.match(layoutSource, /requireAdminOrNotFound\(\)/);
  assert.doesNotMatch(layoutSource, /\bgetSession\b/);

  const pages = collectAdminPages(resolve('app/admin'));
  assert.ok(pages.length >= 10, `expected at least 10 admin pages, found ${pages.length}`);
  for (const pagePath of pages) {
    const source = readFileSync(pagePath, 'utf8');
    assert.match(
      source,
      /await\s+requireAdminOrNotFound\(\)/,
      `${pagePath} must await requireAdminOrNotFound()`,
    );
  }
});

test('MariaDbUserRepository.update bumps session_version on role, isActive, and bumpSessionVersion', async () => {
  const bundle = await build({
    entryPoints: ['lib/server/infrastructure/database/mariadb-user-repository.ts'],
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
              'export const pool = {}; export const db = fixture.db; export const withDbRetry = fn => fn();',
          }));
        },
      },
    ],
  });

  for (const scenario of [
    { input: { role: 'user' as const }, expectBump: true, expectTokenDelete: true },
    { input: { isActive: 0 }, expectBump: true, expectTokenDelete: true },
    { input: { bumpSessionVersion: true }, expectBump: true, expectTokenDelete: false },
    { input: { displayName: 'New Name' }, expectBump: false, expectTokenDelete: false },
  ]) {
    const sets: Array<Record<string, unknown>> = [];
    let executedDeletes = 0;
    const tx = {
      update() {
        return {
          set(values: Record<string, unknown>) {
            sets.push(values);
            return {
              async where() {},
            };
          },
        };
      },
      async execute() {
        executedDeletes += 1;
      },
    };
    const dbMock = {
      async transaction(fn: (t: typeof tx) => Promise<void>) {
        await fn(tx);
      },
    };

    const bundledModule = {
      exports: {} as {
        MariaDbUserRepository: new () => {
          update(id: number, input: Record<string, unknown>): Promise<void>;
        };
      },
    };
    new Function('module', 'exports', 'require', 'fixture', bundle.outputFiles[0].text)(
      bundledModule,
      bundledModule.exports,
      createRequire(import.meta.url),
      { db: dbMock },
    );

    const repo = new bundledModule.exports.MariaDbUserRepository();
    await repo.update(7, scenario.input);

    assert.equal(sets.length, 1);
    assert.equal('sessionVersion' in sets[0]!, scenario.expectBump);
    assert.equal(executedDeletes, scenario.expectTokenDelete ? 1 : 0);
  }
});

test('admin tags delete uses ConfirmSubmitButton, SMTP hint matches storage behavior, and SEO save revalidates /opengraph-image', () => {
  const tagsSource = readFileSync('app/admin/tags/page.tsx', 'utf8');
  assert.match(tagsSource, /ConfirmSubmitButton/);
  assert.match(tagsSource, /action=\{actionDeleteTag\}[\s\S]*?<ConfirmSubmitButton/);

  const settingsSource = readFileSync('app/admin/settings/page.tsx', 'utf8');
  assert.doesNotMatch(settingsSource, /会自动补上发件人域名/);
  assert.match(settingsSource, /不会自动补全发件人域名/);

  const actionsSource = readFileSync('app/admin/actions.ts', 'utf8');
  assert.match(actionsSource, /revalidatePath\('\/opengraph-image'\)/);
});
