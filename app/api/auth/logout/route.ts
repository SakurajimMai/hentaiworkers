import { NextResponse } from 'next/server';
import { getIdentityService } from '@/lib/server/identity';
import { logPublicApiError, NO_STORE_HEADERS } from '@/lib/server/http/api-errors';
import { assertTrustedOrigin } from '@/lib/server/http/request-guards';
import { AppError } from '@/lib/server/shared/errors';

export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  try {
    assertTrustedOrigin(req);
    await getIdentityService().logout();
    return NextResponse.json({ ok: true }, { headers: NO_STORE_HEADERS });
  } catch (error) {
    if (error instanceof AppError) {
      return NextResponse.json(
        { error: error.message, code: error.code },
        { status: error.status || 403, headers: NO_STORE_HEADERS },
      );
    }
    logPublicApiError('[api/auth/logout]', error);
    return NextResponse.json(
      { error: '退出登录失败' },
      { status: 500, headers: NO_STORE_HEADERS },
    );
  }
}
