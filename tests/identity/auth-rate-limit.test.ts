import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import {
  AuthRateLimiter,
  authRateLimitSubject,
  DEFAULT_AUTH_RATE_LIMIT_MAX_ENTRIES,
} from '../../lib/server/identity/application/auth-rate-limit';
import { IdentityService } from '../../lib/server/identity/application/identity-service';
import type { PasswordHasher } from '../../lib/server/identity/ports/password-hasher';
import type { SessionPort } from '../../lib/server/identity/ports/session';
import type {
  CreateUserInput,
  UpdateUserInput,
  UserRecord,
  UserRepository,
} from '../../lib/server/identity/ports/user-repository';
import {
  AesGcmSecretCipher,
  keyringViewFromRecord,
} from '../../lib/server/infrastructure/crypto/aes-gcm-secret-cipher';
import { AppError } from '../../lib/server/shared/errors';
import { SystemSettingsService } from '../../lib/server/system/application/system-settings-service';
import { defaultSystemSettings } from '../../lib/server/system/domain/settings';

test('auth rate limiter allows up to max then blocks', () => {
  let now = 1_000_000;
  const limiter = new AuthRateLimiter({
    maxAttempts: 3,
    windowMs: 60_000,
    now: () => now,
  });
  assert.equal(limiter.consume('login', 'ip|a').allowed, true);
  assert.equal(limiter.consume('login', 'ip|a').allowed, true);
  assert.equal(limiter.consume('login', 'ip|a').allowed, true);
  const blocked = limiter.consume('login', 'ip|a');
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.retryAfterSeconds >= 1);
  assert.equal(limiter.isRateLimited('login', 'ip|a').allowed, false);

  // Different subject is independent.
  assert.equal(limiter.consume('login', 'ip|b').allowed, true);

  // Window rollover clears bucket.
  now += 61_000;
  assert.equal(limiter.isRateLimited('login', 'ip|a').allowed, true);
  assert.equal(limiter.consume('login', 'ip|a').allowed, true);
});

test('authRateLimitSubject normalizes email and ip and caps key segments', () => {
  assert.equal(authRateLimitSubject(' 1.2.3.4 ', ' Alice@Ex.com '), '1.2.3.4|alice@ex.com');
  assert.equal(authRateLimitSubject(null, null), 'unknown|anon');
  const huge = authRateLimitSubject('9'.repeat(500), 'a'.repeat(500));
  assert.ok(huge.length <= 200);
});

test('auth rate limiter sweeps expired entries and evicts oldest LRU within maxEntries', () => {
  assert.equal(DEFAULT_AUTH_RATE_LIMIT_MAX_ENTRIES, 10_000);
  let now = 10_000;
  const limiter = new AuthRateLimiter({
    maxAttempts: 2,
    windowMs: 5_000,
    maxEntries: 4,
    now: () => now,
  });

  for (const id of ['a', 'b', 'c', 'd']) {
    limiter.consume('login', id);
  }
  assert.equal(limiter.size, 4);

  // Touch 'a' so 'b' becomes the oldest LRU entry.
  limiter.consume('login', 'a');
  limiter.consume('login', 'e');
  assert.equal(limiter.size, 4);
  // 'a' retained its count of 2 (so next attempt blocks), while 'b' was evicted.
  assert.equal(limiter.consume('login', 'a').allowed, false);
  assert.equal(limiter.consume('login', 'b').allowed, true);

  // Advance past expiry; inserting a new entry sweeps all expired entries first.
  now += 6_000;
  limiter.consume('login', 'fresh');
  assert.equal(limiter.size, 1);
});

test('loginPublic and requestPasswordReset enforce both per-IP and per-account rate limits', async () => {
  const usersMap = new Map<string, UserRecord>();
  const users: UserRepository = {
    async findById(id) {
      return [...usersMap.values()].find((u) => u.id === id) ?? null;
    },
    async findByUsername(username) {
      return usersMap.get(username) ?? null;
    },
    async create(input: CreateUserInput) {
      const rec: UserRecord = {
        id: usersMap.size + 1,
        username: input.username,
        passwordHash: input.passwordHash,
        role: input.role,
        displayName: input.displayName ?? null,
        isActive: input.isActive ?? 1,
        sessionVersion: 1,
      };
      usersMap.set(rec.username, rec);
      return rec;
    },
    async update(_id: number, _input: UpdateUserInput) {},
    async deleteRegularUser() {
      return false;
    },
    async list() {
      return [...usersMap.values()];
    },
  };
  const sessions: SessionPort = {
    async get() {
      return { isLoggedIn: false };
    },
    async save() {},
    async destroy() {},
  };
  const passwords: PasswordHasher = {
    async hash(p) {
      return `h:${p}`;
    },
    async verify(p, h) {
      return h === `h:${p}`;
    },
  };

  const limiter = new AuthRateLimiter({ maxAttempts: 3, windowMs: 60_000 });
  const cipher = new AesGcmSecretCipher(
    keyringViewFromRecord('k1', { k1: randomBytes(32) }),
  );
  let stored = defaultSystemSettings();
  const service = new SystemSettingsService(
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
    new IdentityService(users, sessions, passwords),
    {
      rateLimiter: limiter,
      passwordResets: {
        async create() {},
        async findByTokenHash() {
          return null;
        },
        async markUsed() {},
        async consumeValidToken() {
          return null;
        },
        async deleteForUser() {},
      },
    },
  );

  // 1) Single-IP password spraying across distinct accounts hits the IP bucket after 3 attempts.
  for (let i = 1; i <= 3; i += 1) {
    assert.equal(
      await service.loginPublic({
        emailOrUsername: `user${i}@example.com`,
        password: 'wrong-password',
        remoteIp: '203.0.113.5',
      }),
      null,
    );
  }
  await assert.rejects(
    () =>
      service.loginPublic({
        emailOrUsername: 'user4@example.com',
        password: 'wrong-password',
        remoteIp: '203.0.113.5',
      }),
    (err: unknown) => err instanceof AppError && err.code === 'SOURCE_RATE_LIMITED',
  );

  // 2) Distributed IPs targeting one victim account hit the account bucket after 3 attempts.
  for (let i = 1; i <= 3; i += 1) {
    assert.equal(
      await service.loginPublic({
        emailOrUsername: 'admin@example.com',
        password: 'wrong-password',
        remoteIp: `198.51.100.${i}`,
      }),
      null,
    );
  }
  await assert.rejects(
    () =>
      service.loginPublic({
        emailOrUsername: 'admin@example.com',
        password: 'wrong-password',
        remoteIp: '198.51.100.99',
      }),
    (err: unknown) => err instanceof AppError && err.code === 'SOURCE_RATE_LIMITED',
  );

  // 3) Password reset also blocks both single-IP spraying and single-account flooding.
  for (let i = 1; i <= 3; i += 1) {
    await service.requestPasswordReset(`spray${i}@example.com`, '203.0.113.77');
  }
  await assert.rejects(
    () => service.requestPasswordReset('spray4@example.com', '203.0.113.77'),
    (err: unknown) => err instanceof AppError && err.code === 'SOURCE_RATE_LIMITED',
  );

  for (let i = 1; i <= 3; i += 1) {
    await service.requestPasswordReset('victim@example.com', `192.0.2.${i}`);
  }
  await assert.rejects(
    () => service.requestPasswordReset('victim@example.com', '192.0.2.99'),
    (err: unknown) => err instanceof AppError && err.code === 'SOURCE_RATE_LIMITED',
  );
});
