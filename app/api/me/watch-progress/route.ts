import { NextRequest, NextResponse } from 'next/server';
import { AppError } from '@/lib/server/shared/errors';
import { logPublicApiError, NO_STORE_HEADERS } from '@/lib/server/http/api-errors';
import {
  assertTrustedOrigin,
  parseJsonObject,
  parsePositiveIntId,
} from '@/lib/server/http/request-guards';
import { getWatchProgressService } from '@/lib/server/identity';

export const dynamic = 'force-dynamic';

function errorResponse(error: unknown) {
  if (error instanceof AppError) {
    return NextResponse.json(
      { error: { code: error.code, message: error.message } },
      { status: error.status, headers: NO_STORE_HEADERS },
    );
  }
  logPublicApiError('[api/me/watch-progress]', error);
  return NextResponse.json(
    { error: { code: 'INTERNAL_ERROR', message: '内部错误' } },
    { status: 500, headers: NO_STORE_HEADERS },
  );
}

function parseFiniteNonNegativeNumber(raw: unknown, fieldName: string): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0) {
    throw new AppError('RESULT_INVALID', `无效的 ${fieldName}`, 400);
  }
  return raw;
}

export async function GET(req: NextRequest) {
  try {
    const limit = parseInt(req.nextUrl.searchParams.get('limit') || '24', 10);
    const items = await getWatchProgressService().listMine(
      Number.isFinite(limit) ? limit : 24,
    );
    return NextResponse.json(
      { data: items },
      { headers: NO_STORE_HEADERS },
    );
  } catch (error) {
    return errorResponse(error);
  }
}

/** Merge guest localStorage rows after login. */
export async function POST(req: NextRequest) {
  try {
    assertTrustedOrigin(req);
    const body = await parseJsonObject(req);
    if (body.rows !== undefined && !Array.isArray(body.rows)) {
      throw new AppError('RESULT_INVALID', 'rows 必须是数组', 400);
    }
    const rawRows = (body.rows ?? []) as unknown[];
    const rows = rawRows.slice(0, 100).map((entry) => {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        throw new AppError('RESULT_INVALID', '无效的观看进度记录', 400);
      }
      const record = entry as Record<string, unknown>;
      const animeId = parsePositiveIntId(record.animeId, '无效的作品 ID');
      const positionSeconds = parseFiniteNonNegativeNumber(
        record.positionSeconds,
        'positionSeconds',
      );
      const durationSeconds = parseFiniteNonNegativeNumber(
        record.durationSeconds ?? 0,
        'durationSeconds',
      );
      if (record.completed !== undefined && typeof record.completed !== 'boolean') {
        throw new AppError('RESULT_INVALID', '无效的 completed 参数', 400);
      }
      if (
        record.lastWatchedAt !== undefined
        && (typeof record.lastWatchedAt !== 'string' || record.lastWatchedAt.length > 64)
      ) {
        throw new AppError('RESULT_INVALID', '无效的 lastWatchedAt 参数', 400);
      }
      return {
        animeId,
        positionSeconds,
        durationSeconds,
        completed: record.completed as boolean | undefined,
        lastWatchedAt: record.lastWatchedAt as string | undefined,
      };
    });

    const result = await getWatchProgressService().mergeGuestRows(rows);
    return NextResponse.json(result, { headers: NO_STORE_HEADERS });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function DELETE(req: Request) {
  try {
    assertTrustedOrigin(req);
    await getWatchProgressService().deleteAllMine();
    return NextResponse.json({ ok: true }, { headers: NO_STORE_HEADERS });
  } catch (error) {
    return errorResponse(error);
  }
}
