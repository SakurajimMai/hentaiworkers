import { AppError } from '../../shared/errors';
import type { PasswordHasher } from '../ports/password-hasher';
import type { SessionPort } from '../ports/session';
import type {
  CreateUserInput,
  UpdateUserInput,
  UserRecord,
  UserRepository,
  UserRole,
} from '../ports/user-repository';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const MAX_PASSWORD_LENGTH = 256;

function assertPasswordLength(
  password: string,
  options?: { minMessage?: string; maxMessage?: string; field?: string },
): void {
  const details = options?.field ? { field: options.field } : undefined;
  if (password.length < 8) {
    throw new AppError('RESULT_INVALID', options?.minMessage ?? '密码至少 8 位', 400, false, details);
  }
  if (password.length > MAX_PASSWORD_LENGTH) {
    throw new AppError(
      'RESULT_INVALID',
      options?.maxMessage ?? `密码长度不能超过 ${MAX_PASSWORD_LENGTH} 位`,
      400,
      false,
      details,
    );
  }
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function isValidEmail(email: string): boolean {
  return email.length <= 64 && EMAIL_RE.test(email);
}

export class IdentityService {
  constructor(
    private readonly users: UserRepository,
    private readonly sessions: SessionPort,
    private readonly passwords: PasswordHasher,
  ) {}

  async login(username: string, password: string): Promise<UserRecord | null> {
    if (!password || password.length > MAX_PASSWORD_LENGTH) return null;
    const key = username.trim();
    if (!key || key.length > 128) return null;
    const user = await this.users.findByUsername(key);
    if (!user) return null;
    const ok = await this.passwords.verify(password, user.passwordHash);
    if (!ok) return null;
    if (!user.isActive) {
      throw new AppError('RESULT_INVALID', '账号未激活或未完成邮箱验证', 403, false, {
        field: 'verify',
      });
    }

    await this.establishSession(user);
    return user;
  }

  async establishSession(user: UserRecord): Promise<void> {
    await this.sessions.save({
      userId: user.id,
      username: user.username,
      role: user.role,
      sessionVersion: user.sessionVersion ?? 1,
      isLoggedIn: true,
    });
  }

  async getUserById(id: number): Promise<UserRecord | null> {
    return this.users.findById(id);
  }

  async activateUser(userId: number): Promise<void> {
    await this.users.update(userId, { isActive: 1 });
  }

  async logout(): Promise<void> {
    await this.sessions.destroy();
  }

  async requireAdmin(): Promise<UserRecord> {
    const session = await this.sessions.get();
    if (!session.isLoggedIn || !session.userId || session.role !== 'admin') {
      throw new AppError('AUTH_REQUIRED', '未授权', 401);
    }
    const user = await this.users.findById(session.userId);
    if (!user || !user.isActive || user.role !== 'admin') {
      throw new AppError('AUTH_REQUIRED', '未授权', 401);
    }
    if (!this.sessionVersionMatches(session.sessionVersion, user.sessionVersion)) {
      await this.sessions.destroy();
      throw new AppError('AUTH_REQUIRED', '未授权', 401);
    }
    return user;
  }

  async changePassword(userId: number, current: string, next: string): Promise<void> {
    assertPasswordLength(next, { minMessage: '新密码至少 8 位', field: 'next' });
    if (current.length > MAX_PASSWORD_LENGTH) {
      throw new AppError('RESULT_INVALID', '当前密码不正确', 400, false, { field: 'current' });
    }
    const user = await this.users.findById(userId);
    if (!user) {
      throw new AppError('AUTH_REQUIRED', '未授权', 401);
    }
    const ok = await this.passwords.verify(current, user.passwordHash);
    if (!ok) {
      throw new AppError('RESULT_INVALID', '当前密码不正确', 400, false, { field: 'current' });
    }
    await this.users.update(userId, {
      passwordHash: await this.passwords.hash(next),
      bumpSessionVersion: true,
    });
    // Current cookie is stale until re-login.
    await this.sessions.destroy();
  }

  async createUser(input: {
    username: string;
    password: string;
    role: UserRole;
    displayName?: string | null;
    isActive?: number;
  }): Promise<UserRecord> {
    const username = input.username.trim();
    if (!username || input.password.length < 8) {
      throw new AppError('RESULT_INVALID', '用户名与至少 8 位密码必填', 400);
    }
    if (input.password.length > MAX_PASSWORD_LENGTH) {
      throw new AppError('RESULT_INVALID', `密码长度不能超过 ${MAX_PASSWORD_LENGTH} 位`, 400);
    }
    const existing = await this.users.findByUsername(username);
    if (existing) {
      throw new AppError('RESULT_CONFLICT', '用户名已存在', 409);
    }
    const create: CreateUserInput = {
      username,
      passwordHash: await this.passwords.hash(input.password),
      role: input.role,
      displayName: input.displayName ?? null,
      isActive: input.isActive ?? 1,
    };
    return this.users.create(create);
  }

  async updateUser(id: number, input: {
    role?: UserRole;
    displayName?: string | null;
    isActive?: number;
    password?: string;
  }): Promise<void> {
    let passwordHash: string | undefined;
    if (input.password !== undefined && input.password !== '') {
      assertPasswordLength(input.password);
      passwordHash = await this.passwords.hash(input.password);
    }
    const bumpSessionVersion =
      passwordHash !== undefined
      || input.role !== undefined
      || input.isActive !== undefined;
    const patch: UpdateUserInput = {
      role: input.role,
      displayName: input.displayName,
      isActive: input.isActive,
      ...(passwordHash !== undefined ? { passwordHash } : {}),
      ...(bumpSessionVersion ? { bumpSessionVersion: true } : {}),
    };
    await this.users.update(id, patch);
  }

  /** Validate and hash a registration request without creating a user or session. */
  async prepareRegistration(input: {
    email: string;
    password: string;
    displayName?: string | null;
  }): Promise<{ email: string; passwordHash: string; displayName: string | null }> {
    const email = normalizeEmail(input.email);
    if (!isValidEmail(email)) {
      throw new AppError('RESULT_INVALID', '请输入有效邮箱', 400, false, { field: 'email' });
    }
    assertPasswordLength(input.password, { field: 'password' });
    if (await this.users.findByUsername(email)) {
      throw new AppError('RESULT_CONFLICT', '该邮箱已注册', 409, false, { field: 'email' });
    }
    return {
      email,
      passwordHash: await this.passwords.hash(input.password),
      displayName: (input.displayName?.trim() || email.split('@')[0]).slice(0, 64),
    };
  }

  /** Public login: email or username + password. */
  async loginPublic(emailOrUsername: string, password: string): Promise<UserRecord | null> {
    const key = emailOrUsername.trim().toLowerCase().includes('@')
      ? normalizeEmail(emailOrUsername)
      : emailOrUsername.trim();
    const user = await this.login(key, password);
    return user;
  }

  async requireUser(): Promise<UserRecord> {
    const session = await this.sessions.get();
    if (!session.isLoggedIn || !session.userId) {
      throw new AppError('AUTH_REQUIRED', '请先登录', 401);
    }
    const user = await this.users.findById(session.userId);
    if (!user || !user.isActive) {
      throw new AppError('AUTH_REQUIRED', '请先登录', 401);
    }
    if (!this.sessionVersionMatches(session.sessionVersion, user.sessionVersion)) {
      await this.sessions.destroy();
      throw new AppError('AUTH_REQUIRED', '请先登录', 401);
    }
    return user;
  }

  async getCurrentUser(): Promise<UserRecord | null> {
    const session = await this.sessions.get();
    if (!session.isLoggedIn || !session.userId) return null;
    const user = await this.users.findById(session.userId);
    if (!user || !user.isActive) return null;
    if (!this.sessionVersionMatches(session.sessionVersion, user.sessionVersion)) {
      await this.sessions.destroy();
      return null;
    }
    return user;
  }

  async getUserByUsername(username: string): Promise<UserRecord | null> {
    const trimmed = username.trim();
    const key = trimmed.includes('@') ? trimmed.toLowerCase() : trimmed;
    return this.users.findByUsername(key);
  }

  async setPassword(userId: number, nextPassword: string): Promise<void> {
    assertPasswordLength(nextPassword, { field: 'password' });
    await this.users.update(userId, {
      passwordHash: await this.passwords.hash(nextPassword),
      bumpSessionVersion: true,
    });
  }

  private sessionVersionMatches(
    cookieVersion: number | undefined,
    userVersion: number | undefined,
  ): boolean {
    const expected = userVersion ?? 1;
    // Missing cookie version is treated as 1 for pre-migration sessions that
    // have not re-logged-in; they remain valid until the first password bump.
    const actual = cookieVersion ?? 1;
    return actual === expected;
  }

  async deleteUser(id: number): Promise<void> {
    const admin = await this.requireAdmin();
    if (!Number.isSafeInteger(id) || id <= 0 || id === admin.id) {
      throw new AppError('RESULT_INVALID', '不能删除当前管理员或无效用户', 400);
    }
    if (!await this.users.deleteRegularUser(id)) {
      throw new AppError('RESULT_INVALID', '用户不存在或为受保护的管理员账号', 400);
    }
  }

  listUsers(): Promise<ReadonlyArray<UserRecord>> {
    return this.users.list();
  }

  async getSessionInfo() {
    const s = await this.sessions.get();
    return {
      isLoggedIn: !!s.isLoggedIn,
      username: s.username,
      role: s.role,
    };
  }
}
