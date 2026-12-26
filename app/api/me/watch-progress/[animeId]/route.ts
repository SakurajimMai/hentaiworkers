import { NextRequest, NextResponse } from 'next/server';
import { AppError } from '@/lib/server/shared/errors';
import { logPublicApiError, NO_STORE_HEADERS } from '@/lib/server/http/api-errors';
import {
  assertTrustedOrigin,
  parseJsonObject,
  parsePositiveIntId,
} from '@/lib/server/http/request-guards';
import { getWatchProgressService } from '@/lib/server/identity';
import type { WatchClientEvent } from '@/lib/server/identity/application/watch-progress-service';

export const dynamic = 'force-dynamic';

const ALLOWED_CLIENT_EVENTS = new Set<Exclude<WatchClientEvent, null>>([
  'play_start',
  'play_progress',
  'play_25_percent',
  'play_50_percent',
  'play_75_percent',
  'play_complete',
  'pause',
]);

function errorResponse(error: unknown) {
  if (error instanceof AppError) {
    return NextResponse.json(
      { error: { code: error.code, message: error.message } },
      { status: error.status, headers: NO_STORE_HEADERS },
    );
  }
  logPublicApiError('[api/me/watch-progress/[animeId]]', error);
  return NextResponse.json(
    { error: { code: 'INTERNAL_ERROR', message: '内部错误' } },
    { status: 500, headers: NO_STORE_HEADERS },
  );
}

async function parseAnimeId(params: Promise<{ animeId: string }>): Promise<number> {
  const { animeId } = await params;
  return parsePositiveIntId(animeId, '无效的作品 ID');
}

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ animeId: string }> },
) {
  try {
    const animeId = await parseAnimeId(context.params);
    const row = await getWatchProgressService().getMine(animeId);
    return NextResponse.json(
      { data: row },
      { headers: NO_STORE_HEADERS },
    );
  } catch (error) {
    return errorResponse(error);
  }
}

export async function PUT(
  req: NextRequest,
  context: { params: Promise<{ animeId: string }> },
) {
  try {
    assertTrustedOrigin(req);
    const animeId = await parseAnimeId(context.params);
    const body = await parseJsonObject(req);

    if (typeof body.positionSeconds !== 'number' || !Number.isFinite(body.positionSeconds) || body.positionSeconds < 0) {
      throw new AppError('RESULT_INVALID', 'positionSeconds 必填且必须为非负数字', 400);
    }
    if (
      body.durationSeconds !== undefined
      && body.durationSeconds !== null
      && (typeof body.durationSeconds !== 'number' || !Number.isFinite(body.durationSeconds) || body.durationSeconds < 0)
    ) {
      throw new AppError('RESULT_INVALID', '无效的 durationSeconds', 400);
    }
    if (body.completed !== undefined && typeof body.completed !== 'boolean') {
      throw new AppError('RESULT_INVALID', '无效的 completed 参数', 400);
    }
    let clientEvent: WatchClientEvent = null;
    if (body.clientEvent !== undefined && body.clientEvent !== null) {
      if (
        typeof body.clientEvent !== 'string'
        || !ALLOWED_CLIENT_EVENTS.has(body.clientEvent as Exclude<WatchClientEvent, null>)
      ) {
        throw new AppError('RESULT_INVALID', '无效的 clientEvent 参数', 400);
      }
      clientEvent = body.clientEvent as WatchClientEvent;
    }

    // force is server-only (guest merge). Ignore client-supplied force on public PUT.
    const row = await getWatchProgressService().upsertMine(animeId, {
      positionSeconds: body.positionSeconds,
      durationSeconds: body.durationSeconds == null ? undefined : body.durationSeconds,
      completed: body.completed as boolean | undefined,
      force: false,
      clientEvent,
    });
    return NextResponse.json(
      { data: row },
      { headers: NO_STORE_HEADERS },
    );
  } catch (error) {
    return errorResponse(error);
  }
}

export async function DELETE(
  req: NextRequest,
  context: { params: Promise<{ animeId: string }> },
) {
  try {
    assertTrustedOrigin(req);
    const animeId = await parseAnimeId(context.params);
    await getWatchProgressService().deleteMine(animeId);
    return NextResponse.json({ ok: true }, { headers: NO_STORE_HEADERS });
  } catch (error) {
    return errorResponse(error);
  }
}
