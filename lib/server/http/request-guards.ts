import type { z } from 'zod';
import { resolveSiteUrl } from '@/lib/site-url';
import { AppError } from '@/lib/server/shared/errors';

const POSITIVE_INT_RE = /^[1-9]\d*$/;

export function resolveClientIp(headers: Pick<Headers, 'get'>): string | null {
  const forwarded = headers.get('x-forwarded-for')?.split(',')[0]?.trim();
  if (forwarded) return forwarded;
  const realIp = headers.get('x-real-ip')?.trim();
  return realIp || null;
}

/**
 * True when standard browser fetch metadata or Origin header is present.
 * Native Android OkHttp requests omit both `Origin` and `Sec-Fetch-Site`.
 */
export function isBrowserRequest(req: Pick<Request, 'headers'>): boolean {
  return Boolean(
    req.headers.get('origin')?.trim() || req.headers.get('sec-fetch-site')?.trim(),
  );
}

/**
 * Reject cross-site / mismatched-Origin state-changing requests while allowing
 * native Android OkHttp requests that omit `Origin` and `Sec-Fetch-Site`.
 */
export function assertTrustedOrigin(
  req: Pick<Request, 'headers' | 'url'>,
  siteUrlEnv: string | undefined = process.env.SITE_URL,
): void {
  const secFetchSite = req.headers.get('sec-fetch-site')?.trim().toLowerCase();
  if (secFetchSite === 'cross-site') {
    throw new AppError('AUTH_REQUIRED', '跨站请求已被拒绝', 403);
  }

  const originRaw = req.headers.get('origin')?.trim();
  if (!originRaw) {
    if (secFetchSite && secFetchSite !== 'same-origin' && secFetchSite !== 'none') {
      throw new AppError('AUTH_REQUIRED', '跨站请求已被拒绝', 403);
    }
    return;
  }

  if (originRaw.toLowerCase() === 'null') {
    throw new AppError('AUTH_REQUIRED', '跨站请求已被拒绝', 403);
  }

  let actualOrigin: string;
  try {
    const parsed = new URL(originRaw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error('Unsupported origin protocol');
    }
    actualOrigin = parsed.origin;
  } catch {
    throw new AppError('AUTH_REQUIRED', '跨站请求已被拒绝', 403);
  }

  let expectedOrigin: string;
  const configuredSiteUrl = siteUrlEnv?.trim();
  if (configuredSiteUrl) {
    try {
      expectedOrigin = resolveSiteUrl(configuredSiteUrl);
    } catch {
      throw new AppError('CONFIG_INVALID', 'SITE_URL 配置无效', 500);
    }
  } else {
    try {
      expectedOrigin = new URL(req.url).origin;
    } catch {
      throw new AppError('AUTH_REQUIRED', '跨站请求已被拒绝', 403);
    }
  }

  if (actualOrigin !== expectedOrigin) {
    throw new AppError('AUTH_REQUIRED', '跨站请求已被拒绝', 403);
  }
}

/**
 * Parse a positive safe integer ID strictly matching `/^[1-9]\d*$/`.
 * Rejects trailing garbage (`"12abc"`), leading zeros (`"01"`), zero, negatives, floats, and overflow.
 */
export function parsePositiveIntId(raw: unknown, message = '无效的 ID'): number {
  if (typeof raw === 'number') {
    if (!Number.isSafeInteger(raw) || raw <= 0) {
      throw new AppError('RESULT_INVALID', message, 400);
    }
    return raw;
  }
  if (typeof raw === 'string') {
    if (!POSITIVE_INT_RE.test(raw)) {
      throw new AppError('RESULT_INVALID', message, 400);
    }
    const parsed = Number(raw);
    if (!Number.isSafeInteger(parsed) || parsed <= 0) {
      throw new AppError('RESULT_INVALID', message, 400);
    }
    return parsed;
  }
  throw new AppError('RESULT_INVALID', message, 400);
}

/**
 * Safely parse a JSON object body. Never throws SyntaxError/TypeError 500 on
 * malformed JSON, empty body, `null`, arrays, or primitives.
 */
export async function parseJsonObject(
  req: Pick<Request, 'json'>,
  invalidMessage = '无效的 JSON 请求体',
): Promise<Record<string, unknown>> {
  let parsed: unknown;
  try {
    parsed = await req.json();
  } catch {
    throw new AppError('RESULT_INVALID', invalidMessage, 400);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new AppError('RESULT_INVALID', invalidMessage, 400);
  }
  return parsed as Record<string, unknown>;
}

export async function parseJsonWithSchema<T>(
  req: Pick<Request, 'json'>,
  schema: z.ZodType<T>,
  options?: {
    invalidJsonMessage?: string;
    invalidShapeMessage?: string;
  },
): Promise<T> {
  const raw = await parseJsonObject(req, options?.invalidJsonMessage);
  const result = schema.safeParse(raw);
  if (!result.success) {
    const firstMessage = result.error.issues[0]?.message;
    throw new AppError(
      'RESULT_INVALID',
      options?.invalidShapeMessage ?? firstMessage ?? '请求参数无效',
      400,
    );
  }
  return result.data;
}
