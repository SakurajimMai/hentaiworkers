import { NextResponse } from 'next/server';
import { redact } from '@/lib/server/shared/logger';

export const NO_STORE_HEADERS = {
  'Cache-Control': 'no-store',
} as const;

const DRIVER_CODE_RE =
  /^(?:ER_|PROTOCOL_|ECONN|ETIMEDOUT|EPIPE|ENOTFOUND|EAI_|HANDSHAKE_|WARN_DATA_TRUNCATED|CR_)/;

const SENSITIVE_MESSAGE_PATTERNS: readonly RegExp[] = [
  /\bFailed query:/i,
  /\nsql:/i,
  /\bparams:/i,
  /\bsqlMessage\b|\bsqlState\b/i,
  /\bER_[A-Z0-9_]+\b/,
  /\b(?:SELECT|INSERT|UPDATE|DELETE|CREATE|ALTER|DROP)\b[\s\S]*\b(?:FROM|INTO|TABLE|SET|WHERE)\b/i,
  /\b(?:mysql2?|mariadb|drizzle-orm|DrizzleQueryError)\b/i,
  /\b(?:ECONNREFUSED|ECONNRESET|ETIMEDOUT|EPIPE|ENOTFOUND|EAI_AGAIN|PROTOCOL_CONNECTION_LOST)\b/i,
  /\b(?:Access denied for user|Unknown column|Duplicate entry|doesn't exist|error in your SQL syntax|Lock wait timeout|Deadlock found|Too many connections|Pool is closed)\b/i,
  /\b(?:mysql|postgres|redis|smtp|smtps):\/\//i,
];

function hasDriverMetadata(candidate: unknown): boolean {
  if (!candidate || typeof candidate !== 'object') return false;
  const record = candidate as Record<string, unknown>;
  if (
    'sql' in record
    || 'sqlMessage' in record
    || 'sqlState' in record
    || 'errno' in record
    || 'query' in record
  ) {
    return true;
  }
  if (
    typeof record.name === 'string'
    && (record.name === 'DrizzleQueryError' || record.name === 'DrizzleError')
  ) {
    return true;
  }
  if (typeof record.code === 'string' && DRIVER_CODE_RE.test(record.code)) {
    return true;
  }
  return false;
}

export function isSensitiveInternalError(error: unknown): boolean {
  let cursor: unknown = error;
  for (let depth = 0; depth < 4 && cursor != null; depth += 1) {
    if (hasDriverMetadata(cursor)) return true;
    const message =
      cursor instanceof Error
        ? cursor.message
        : typeof cursor === 'string'
          ? cursor
          : typeof (cursor as { message?: unknown })?.message === 'string'
            ? String((cursor as { message: string }).message)
            : '';
    if (message && SENSITIVE_MESSAGE_PATTERNS.some((pattern) => pattern.test(message))) {
      return true;
    }
    cursor =
      typeof cursor === 'object' && cursor !== null && 'cause' in cursor
        ? (cursor as { cause?: unknown }).cause
        : null;
  }
  return false;
}

export function sanitizePublicErrorMessage(
  error: unknown,
  fallback = 'Internal server error',
): string {
  if (!(error instanceof Error)) return fallback;
  const trimmed = error.message.trim();
  if (!trimmed) return fallback;
  if (isSensitiveInternalError(error)) {
    return 'Internal server error';
  }
  return String(redact(trimmed));
}

export function logPublicApiError(scope: string, error: unknown): void {
  console.error(scope, redact(error));
}

export function publicApiErrorResponse(
  error: unknown,
  options?: {
    scope?: string;
    fallback?: string;
    status?: number;
    log?: boolean;
  },
): NextResponse<{ error: string }> {
  if (options?.log !== false) {
    logPublicApiError(options?.scope ?? '[api]', error);
  }
  return NextResponse.json(
    { error: sanitizePublicErrorMessage(error, options?.fallback ?? 'Internal server error') },
    {
      status: options?.status ?? 500,
      headers: NO_STORE_HEADERS,
    },
  );
}
