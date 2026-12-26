import { NextRequest, NextResponse } from 'next/server';
import { AppError } from '@/lib/server/shared/errors';
import { logPublicApiError, NO_STORE_HEADERS } from '@/lib/server/http/api-errors';
import {
  assertTrustedOrigin,
  isBrowserRequest,
  parseJsonObject,
  resolveClientIp,
} from '@/lib/server/http/request-guards';
import { getSystemSettingsService } from '@/lib/server/system';

export const dynamic = 'force-dynamic';

function publicUser(user: {
  id: number;
  username: string;
  displayName: string | null;
  role: string;
}) {
  return {
    id: user.id,
    username: user.username,
    displayName: user.displayName,
    role: user.role,
  };
}

export async function POST(req: NextRequest) {
  try {
    assertTrustedOrigin(req);
    const body = await parseJsonObject(req, '无效的登录请求');

    const rawIdentity = body.emailOrUsername ?? body.email;
    if (
      (rawIdentity !== undefined && typeof rawIdentity !== 'string')
      || (body.password !== undefined && typeof body.password !== 'string')
      || (body.turnstileToken !== undefined
        && body.turnstileToken !== null
        && typeof body.turnstileToken !== 'string')
    ) {
      throw new AppError('RESULT_INVALID', '无效的登录参数', 400);
    }

    const emailOrUsername = typeof rawIdentity === 'string' ? rawIdentity.trim() : '';
    const password = typeof body.password === 'string' ? body.password : '';
    const turnstileToken = typeof body.turnstileToken === 'string' ? body.turnstileToken : null;

    if (!emailOrUsername || !password) {
      return NextResponse.json(
        { error: '请输入账号和密码' },
        { status: 400, headers: NO_STORE_HEADERS },
      );
    }

    const ip = resolveClientIp(req.headers);
    const skipTurnstile = !isBrowserRequest(req);
    const user = await getSystemSettingsService().loginPublic({
      emailOrUsername,
      password,
      turnstileToken,
      remoteIp: ip,
      skipTurnstile,
    });
    if (!user) {
      return NextResponse.json(
        { error: '账号或密码错误' },
        { status: 401, headers: NO_STORE_HEADERS },
      );
    }
    return NextResponse.json(
      { user: publicUser(user) },
      { headers: NO_STORE_HEADERS },
    );
  } catch (error) {
    if (error instanceof AppError) {
      return NextResponse.json(
        { error: error.message, code: error.code },
        { status: error.status || 400, headers: NO_STORE_HEADERS },
      );
    }
    logPublicApiError('[api/auth/login]', error);
    return NextResponse.json(
      { error: '登录失败' },
      { status: 500, headers: NO_STORE_HEADERS },
    );
  }
}
