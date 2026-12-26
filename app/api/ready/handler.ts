import { NextResponse } from 'next/server';
import {
  isSensitiveInternalError,
  logPublicApiError,
  NO_STORE_HEADERS,
  sanitizePublicErrorMessage,
} from '@/lib/server/http/api-errors';

export type ReadyQuery = () => Promise<{ ok: boolean; reason?: string }>;

export function createReadyHandler(check: ReadyQuery) {
  return async function readyHandler() {
    try {
      const result = await check();
      if (!result.ok) {
        const reason = result.reason
          ? sanitizePublicErrorMessage(new Error(result.reason), 'dependency failed')
          : 'dependency failed';
        return NextResponse.json(
          { status: 'not_ready', reason },
          { status: 503, headers: NO_STORE_HEADERS },
        );
      }
      return NextResponse.json({ status: 'ready' }, { status: 200, headers: NO_STORE_HEADERS });
    } catch (error) {
      if (isSensitiveInternalError(error)) {
        logPublicApiError('[api/ready]', error);
      }
      return NextResponse.json(
        {
          status: 'not_ready',
          reason: sanitizePublicErrorMessage(error, 'check failed'),
        },
        { status: 503, headers: NO_STORE_HEADERS },
      );
    }
  };
}

export function createReadyQueryDependency(
  loadDbPing: () => Promise<() => Promise<void>>,
): ReadyQuery {
  return async () => {
    const ping = await loadDbPing();
    await ping();
    return { ok: true };
  };
}
