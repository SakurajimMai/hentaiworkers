import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { sealData } from 'iron-session';
import {
  IdentityService,
  MAX_PASSWORD_LENGTH,
} from '../../lib/server/identity/application/identity-service';
import {
  IronSessionAdapter,
  type SessionCookieStore,
} from '../../lib/server/infrastructure/auth/iron-session-adapter';
import type { PasswordHasher } from '../../lib/server/identity/ports/password-hasher';
import type { SessionPort } from '../../lib/server/identity/ports/session';
import type {
  CreateUserInput,
  UpdateUserInput,
  UserRecord,
  UserRepository,
} from '../../lib/server/identity/ports/user-repository';
import type { SessionData } from '../../lib/server/identity/session-config';
import {
  createSessionOptions,
  isAdminSessionCookie,
  SESSION_COOKIE_NAME,
  SESSION_MAX_AGE_SECONDS,
} from '../../lib/server/identity/session-config';
import { AppError } from '../../lib/server/shared/errors';

class MemoryUsers implements UserRepository {
  private seq = 1;
  private readonly rows = new Map<number, UserRecord>();

  async findById(id: number) {
    return this.rows.get(id) ?? null;
  }

  async findByUsername(username: string) {
    return [...this.rows.values()].find((row) => row.username === username) ?? null;
  }

  async create(input: CreateUserInput): Promise<UserRecord> {
    const id = this.seq++;
    const row: UserRecord = {
      id,
      username: input.username,
      passwordHash: input.passwordHash,
      role: input.role,
      displayName: input.displayName ?? null,
      isActive: input.isActive ?? 1,
      sessionVersion: 1,
    };
    this.rows.set(id, row);
    return row;
  }

  async update(id: number, input: UpdateUserInput): Promise<void> {
    const current = this.rows.get(id);
    if (!current) return;
    this.rows.set(id, {
      ...current,
      role: input.role ?? current.role,
      displayName: input.displayName === undefined ? current.displayName : input.displayName,
      isActive: input.isActive ?? current.isActive,
      passwordHash: input.passwordHash ?? current.passwordHash,
      sessionVersion: input.bumpSessionVersion
        ? current.sessionVersion + 1
        : current.sessionVersion,
    });
  }

  async deleteRegularUser(id: number) {
    const user = await this.findById(id);
    if (!user || user.role !== 'user') return false;
    this.rows.delete(id);
    return true;
  }
  async list() {
    return [...this.rows.values()];
  }
}

class MemorySession implements SessionPort {
  data: SessionData = { isLoggedIn: false };

  async get() {
    return { ...this.data };
  }

  async save(data: SessionData) {
    this.data = { ...data };
  }

  async destroy() {
    this.data = { isLoggedIn: false };
  }
}

class PlainHasher implements PasswordHasher {
  async hash(plain: string) {
    return `hash:${plain}`;
  }

  async verify(plain: string, hash: string) {
    return hash === `hash:${plain}`;
  }
}

function build() {
  const users = new MemoryUsers();
  const sessions = new MemorySession();
  const passwords = new PlainHasher();
  const service = new IdentityService(users, sessions, passwords);
  return { users, sessions, service };
}

test('password change bumps session version and rejects stale cookie', async () => {
  const { users, sessions, service } = build();
  const admin = await users.create({
    username: 'admin',
    passwordHash: 'hash:old-pass',
    role: 'admin',
    isActive: 1,
  });

  await service.login('admin', 'old-pass');
  assert.equal(sessions.data.sessionVersion, 1);
  assert.equal((await service.requireAdmin()).id, admin.id);

  await service.changePassword(admin.id, 'old-pass', 'new-pass-ok');
  const after = await users.findById(admin.id);
  assert.equal(after?.sessionVersion, 2);
  assert.equal(after?.passwordHash, 'hash:new-pass-ok');
  // changePassword destroys current session.
  assert.equal(sessions.data.isLoggedIn, false);

  // Attacker still holding old sessionVersion=1 cookie.
  sessions.data = {
    isLoggedIn: true,
    userId: admin.id,
    username: 'admin',
    role: 'admin',
    sessionVersion: 1,
  };
  await assert.rejects(() => service.requireAdmin(), AppError);
  assert.equal(sessions.data.isLoggedIn, false);

  // Fresh login gets new version.
  await service.login('admin', 'new-pass-ok');
  assert.equal(sessions.data.sessionVersion, 2);
  assert.equal((await service.requireAdmin()).id, admin.id);
});

test('session config is shared shape for middleware and node adapter', () => {
  const options = createSessionOptions({
    SESSION_SECRET: 'x'.repeat(32),
    NODE_ENV: 'production',
  });
  assert.equal(options.cookieName, SESSION_COOKIE_NAME);
  assert.equal(options.cookieOptions?.httpOnly, true);
  assert.equal(options.cookieOptions?.sameSite, 'lax');
  assert.equal(options.cookieOptions?.secure, true);
  assert.equal(options.cookieOptions?.maxAge, SESSION_MAX_AGE_SECONDS);

  assert.equal(
    isAdminSessionCookie({ isLoggedIn: true, role: 'admin', userId: 1 }),
    true,
  );
  assert.equal(
    isAdminSessionCookie({ isLoggedIn: true, role: 'user', userId: 1 }),
    false,
  );
  assert.equal(isAdminSessionCookie({ isLoggedIn: false }), false);
});

test('login rejects inactive users and requireAdmin rechecks database', async () => {
  const { users, sessions, service } = build();
  const admin = await users.create({
    username: 'admin',
    passwordHash: 'hash:secret',
    role: 'admin',
    isActive: 1,
  });

  const loggedIn = await service.login('admin', 'secret');
  assert.equal(loggedIn?.id, admin.id);
  assert.equal(sessions.data.isLoggedIn, true);

  await users.update(admin.id, { isActive: 0 });
  await assert.rejects(() => service.requireAdmin(), (error: unknown) => {
    assert.ok(error instanceof AppError);
    assert.equal(error.code, 'AUTH_REQUIRED');
    return true;
  });
});

test('login fails for bad password and non-admin cannot pass requireAdmin', async () => {
  const { users, service } = build();
  await users.create({
    username: 'bob',
    passwordHash: 'hash:pw',
    role: 'user',
    isActive: 1,
  });

  assert.equal(await service.login('bob', 'wrong'), null);
  const user = await service.login('bob', 'pw');
  assert.equal(user?.role, 'user');
  await assert.rejects(() => service.requireAdmin(), AppError);
});

test('changePassword requires current password and min length', async () => {
  const { users, service } = build();
  const admin = await users.create({
    username: 'admin',
    passwordHash: 'hash:old-pass',
    role: 'admin',
    isActive: 1,
  });

  await assert.rejects(
    () => service.changePassword(admin.id, 'old-pass', 'short'),
    AppError,
  );
  await assert.rejects(
    () => service.changePassword(admin.id, 'not-old', 'long-enough'),
    (error: unknown) => {
      assert.ok(error instanceof AppError);
      assert.equal(error.details?.field, 'current');
      return true;
    },
  );

  await service.changePassword(admin.id, 'old-pass', 'long-enough');
  const updated = await users.findById(admin.id);
  assert.equal(updated?.passwordHash, 'hash:long-enough');
  assert.equal(updated?.sessionVersion, 2);
});

test('middleware and iron adapter source share session-config module', () => {
  const middlewareSource = readFileSync('middleware.ts', 'utf8');
  const ironSource = readFileSync(
    'lib/server/infrastructure/auth/iron-session-adapter.ts',
    'utf8',
  );
  assert.match(middlewareSource, /createSessionOptions/);
  assert.match(middlewareSource, /isAdminSessionCookie/);
  assert.match(ironSource, /createSessionOptions/);
  assert.doesNotMatch(middlewareSource, /cookieName:\s*['\"]animestream_session['\"]/);
});

test('preparing registration validates and hashes credentials without creating a user or session', async () => {
  const { sessions, service, users } = build();
  const pending = await service.prepareRegistration({ email: '  Alice@Example.COM ', password: 'password1', displayName: 'Alice' });
  assert.equal(pending.email, 'alice@example.com');
  assert.equal(pending.displayName, 'Alice');
  assert.notEqual(pending.passwordHash, 'password1');
  assert.equal(sessions.data.isLoggedIn, false);
  assert.equal(await users.findByUsername(pending.email), null);
  await assert.rejects(() => service.prepareRegistration({ email: 'not-an-email', password: 'password1' }),
    (error: unknown) => error instanceof AppError && error.details?.field === 'email');
  await assert.rejects(() => service.prepareRegistration({ email: pending.email, password: 'short' }),
    (error: unknown) => error instanceof AppError && error.details?.field === 'password');
  await service.createUser({ username: pending.email, password: 'password1', role: 'user' });
  await assert.rejects(() => service.prepareRegistration({ email: pending.email, password: 'password1' }),
    (error: unknown) => error instanceof AppError && error.code === 'RESULT_CONFLICT');
});

test('loginPublic accepts email case-insensitively', async () => {
  const { service } = build();
  await service.createUser({
    username: 'bob@example.com', role: 'user',
    password: 'password1',
  });
  await service.logout();
  const user = await service.loginPublic('Bob@Example.com', 'password1');
  assert.equal(user?.username, 'bob@example.com');
  assert.equal(await service.loginPublic('bob@example.com', 'wrong'), null);
});

test('requireUser and getCurrentUser honor session', async () => {
  const { service } = build();
  await assert.rejects(() => service.requireUser(), AppError);
  assert.equal(await service.getCurrentUser(), null);

  const created = await service.createUser({
    username: 'c@example.com', role: 'user',
    password: 'password1',
  });
  await service.loginPublic('c@example.com', 'password1');
  const me = await service.requireUser();
  assert.equal(me.id, created.id);
  assert.equal((await service.getCurrentUser())?.id, created.id);
});

test('only administrators can delete ordinary users; admin accounts are protected', async () => {
  const { users, service, sessions } = build();
  const admin = await service.createUser({ username: 'admin', password: 'password1', role: 'admin' });
  const otherAdmin = await service.createUser({ username: 'other-admin', password: 'password1', role: 'admin' });
  const ordinary = await service.createUser({ username: 'ordinary', password: 'password1', role: 'user' });
  await assert.rejects(() => service.deleteUser(ordinary.id));
  await service.login('ordinary', 'password1');
  const oldSession = { ...sessions.data };
  await assert.rejects(() => service.deleteUser(ordinary.id));
  await service.login('admin', 'password1');
  await assert.rejects(() => service.deleteUser(admin.id));
  await assert.rejects(() => service.deleteUser(otherAdmin.id));
  await assert.rejects(() => service.deleteUser(NaN));
  await service.deleteUser(ordinary.id);
  assert.equal(await users.findById(ordinary.id), null);
  sessions.data = oldSession;
  await assert.rejects(() => service.requireUser());
});

test('IronSessionAdapter.destroy tolerates read-only RSC cookies while clearing writable cookies', async () => {
  const secret = 'x'.repeat(32);
  const env = { SESSION_SECRET: secret, NODE_ENV: 'test' };
  const users = new MemoryUsers();
  const passwords = new PlainHasher();
  const user = await users.create({
    username: 'stale@example.com',
    passwordHash: 'hash:password1',
    role: 'admin',
    isActive: 1,
  });
  // Bump user sessionVersion to 2 in DB while browser still carries sessionVersion=1 cookie.
  await users.update(user.id, { bumpSessionVersion: true });
  assert.equal((await users.findById(user.id))?.sessionVersion, 2);

  const sealedStaleCookie = await sealData(
    {
      userId: user.id,
      username: user.username,
      role: 'admin',
      sessionVersion: 1,
      isLoggedIn: true,
    } satisfies SessionData,
    { password: secret },
  );

  let readOnlySetAttempts = 0;
  const readOnlyCookies = {
    get(name: string) {
      return name === SESSION_COOKIE_NAME
        ? { name: SESSION_COOKIE_NAME, value: sealedStaleCookie }
        : undefined;
    },
    set() {
      readOnlySetAttempts += 1;
      throw new Error('Cookies can only be modified in a Server Action or Route Handler');
    },
  } as unknown as SessionCookieStore;

  const rscAdapter = new IronSessionAdapter(env, async () => readOnlyCookies);
  const rscService = new IdentityService(users, rscAdapter, passwords);

  // RSC render path must cleanly return null instead of crashing with HTTP 500.
  assert.equal(await rscService.getCurrentUser(), null);
  assert.ok(readOnlySetAttempts >= 1);
  await assert.rejects(
    () => rscService.requireAdmin(),
    (error: unknown) => error instanceof AppError && error.code === 'AUTH_REQUIRED',
  );

  // Writable Route Handler / Server Action cookie store still clears the cookie.
  const writtenCookies: Array<{ name: string; value: string }> = [];
  const writableCookies = {
    get(name: string) {
      return name === SESSION_COOKIE_NAME
        ? { name: SESSION_COOKIE_NAME, value: sealedStaleCookie }
        : undefined;
    },
    set(nameOrObj: string | { name: string; value: string }, value?: string) {
      if (typeof nameOrObj === 'string') {
        writtenCookies.push({ name: nameOrObj, value: value ?? '' });
      } else {
        writtenCookies.push({ name: nameOrObj.name, value: nameOrObj.value });
      }
    },
  } as unknown as SessionCookieStore;

  const routeAdapter = new IronSessionAdapter(env, async () => writableCookies);
  await routeAdapter.destroy();
  assert.equal(writtenCookies.length, 1);
  assert.equal(writtenCookies[0]?.name, SESSION_COOKIE_NAME);
  assert.equal(writtenCookies[0]?.value, '');
});

test('role/status updates bump sessionVersion and passwords over 256 chars are rejected before hasher', async () => {
  const users = new MemoryUsers();
  const sessions = new MemorySession();
  let hashCalls = 0;
  let verifyCalls = 0;
  const countingPasswords: PasswordHasher = {
    async hash(plain: string) {
      hashCalls += 1;
      return `hash:${plain}`;
    },
    async verify(plain: string, hash: string) {
      verifyCalls += 1;
      return hash === `hash:${plain}`;
    },
  };
  const service = new IdentityService(users, sessions, countingPasswords);
  const created = await service.createUser({
    username: 'target@example.com',
    password: 'password1',
    role: 'admin',
  });
  assert.equal(created.sessionVersion, 1);

  await service.updateUser(created.id, { role: 'user' });
  assert.equal((await users.findById(created.id))?.sessionVersion, 2);

  await service.updateUser(created.id, { isActive: 0 });
  assert.equal((await users.findById(created.id))?.sessionVersion, 3);

  const hashesBeforeOversize = hashCalls;
  const verifiesBeforeOversize = verifyCalls;
  const oversize = 'p'.repeat(MAX_PASSWORD_LENGTH + 1);

  assert.equal(await service.login('target@example.com', oversize), null);
  assert.equal(verifyCalls, verifiesBeforeOversize, 'oversized login password must not invoke bcrypt');

  await assert.rejects(
    () => service.createUser({ username: 'huge@example.com', password: oversize, role: 'user' }),
    AppError,
  );
  await assert.rejects(
    () => service.prepareRegistration({ email: 'huge@example.com', password: oversize }),
    AppError,
  );
  await assert.rejects(
    () => service.setPassword(created.id, oversize),
    AppError,
  );
  await assert.rejects(
    () => service.changePassword(created.id, oversize, 'valid-next-pass'),
    AppError,
  );
  await assert.rejects(
    () => service.changePassword(created.id, 'password1', oversize),
    AppError,
  );
  assert.equal(hashCalls, hashesBeforeOversize);
  assert.equal(verifyCalls, verifiesBeforeOversize);
});
