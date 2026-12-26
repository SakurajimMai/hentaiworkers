import { NextResponse } from 'next/server';
import { logPublicApiError, NO_STORE_HEADERS } from '@/lib/server/http/api-errors';
import { AppError } from '@/lib/server/shared/errors';

export function meError(error: unknown) {
  if (error instanceof AppError) {
    return NextResponse.json(
      { error: error.message, code: error.code },
      { status: error.status, headers: NO_STORE_HEADERS },
    );
  }
  logPublicApiError('[api/me]', error);
  return NextResponse.json(
    { error: '内部错误', code: 'INTERNAL_ERROR' },
    { status: 500, headers: NO_STORE_HEADERS },
  );
}

export function meJson(body: unknown, status = 200) {
  return NextResponse.json(body, {
    status,
    headers: NO_STORE_HEADERS,
  });
}
