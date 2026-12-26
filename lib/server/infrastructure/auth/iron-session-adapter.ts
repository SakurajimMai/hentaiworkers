import { cookies } from 'next/headers';
import { getIronSession } from 'iron-session';
import {
  createSessionOptions,
  type SessionData,
  type SessionEnv,
} from '../../identity/session-config';
import type { SessionPort } from '../../identity/ports/session';

export type SessionCookieStore = Pick<Awaited<ReturnType<typeof cookies>>, 'get' | 'set'>;

export class IronSessionAdapter implements SessionPort {
  constructor(
    private readonly env: SessionEnv = process.env,
    private readonly loadCookies: () => Promise<SessionCookieStore> = cookies,
  ) {}

  private async session() {
    return getIronSession<SessionData>(await this.loadCookies(), createSessionOptions(this.env));
  }

  async get(): Promise<SessionData> {
    const session = await this.session();
    return {
      userId: session.userId,
      username: session.username,
      role: session.role,
      sessionVersion: session.sessionVersion,
      isLoggedIn: !!session.isLoggedIn,
    };
  }

  async save(data: SessionData): Promise<void> {
    const session = await this.session();
    session.userId = data.userId;
    session.username = data.username;
    session.role = data.role;
    session.sessionVersion = data.sessionVersion;
    session.isLoggedIn = data.isLoggedIn;
    await session.save();
  }

  async destroy(): Promise<void> {
    const session = await this.session();
    try {
      session.destroy();
    } catch {
      // Next.js 15 RSC render cookies() is read-only; callers already treat the session as
      // logged out, while Route Handlers and Server Actions still clear the cookie.
    }
  }
}
