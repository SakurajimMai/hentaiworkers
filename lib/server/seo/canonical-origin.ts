import { NextRequest, NextResponse } from 'next/server';

const HEALTH_PATHS = new Set(['/api/live', '/api/ready', '/api/health']);

function isLocalOrIpHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  if (
    lower === 'localhost'
    || lower.endsWith('.localhost')
    || lower.endsWith('.local')
    || lower.endsWith('.test')
    || lower.startsWith('[')
    || lower.includes(':')
  ) {
    return true;
  }
  return /^\d{1,3}(?:\.\d{1,3}){3}$/.test(lower);
}

function normalizeHostHeader(rawHost: string | null): string {
  const first = rawHost?.split(',')[0]?.trim().toLowerCase() ?? '';
  if (!first) return '';
  return first.replace(/:(?:80|443)$/, '');
}

function parseVisitorScheme(req: NextRequest): 'http' | 'https' | null {
  const cfVisitor = req.headers.get('cf-visitor');
  if (cfVisitor) {
    try {
      const parsed = JSON.parse(cfVisitor) as { scheme?: unknown };
      if (parsed.scheme === 'https') return 'https';
      if (parsed.scheme === 'http') return 'http';
    } catch {
      // Fall back to X-Forwarded-Proto when CF-Visitor is malformed.
    }
  }
  const forwardedProto = req.headers.get('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase();
  if (forwardedProto === 'https') return 'https';
  if (forwardedProto === 'http') return 'http';
  return null;
}

function siblingDomainHost(canonicalHost: string): string | null {
  if (canonicalHost.includes(':') || !canonicalHost.includes('.')) return null;
  if (canonicalHost.startsWith('www.')) {
    const apex = canonicalHost.slice(4);
    return apex.includes('.') ? apex : null;
  }
  return `www.${canonicalHost}`;
}

/**
 * Consolidate apex/www sibling hosts and plaintext HTTP requests onto the configured HTTPS
 * `SITE_URL` origin (`301` for GET/HEAD, `308` for state-changing methods).
 *
 * Unrelated hosts (e.g. `localhost`, `127.0.0.1`, test fixtures, internal service names) and
 * container health probes are left untouched, and missing proxy scheme headers never trigger a
 * protocol redirect so plain-HTTP upstream reverse proxies cannot loop.
 */
export function resolveCanonicalOriginRedirect(
  req: NextRequest,
  rawSiteUrl = process.env.SITE_URL,
): NextResponse | null {
  const configured = rawSiteUrl?.trim();
  if (!configured) return null;
  if (HEALTH_PATHS.has(req.nextUrl.pathname)) return null;

  let canonical: URL;
  try {
    canonical = new URL(configured);
  } catch {
    return null;
  }

  if (canonical.protocol !== 'https:' || isLocalOrIpHostname(canonical.hostname)) {
    return null;
  }

  const canonicalHost = normalizeHostHeader(canonical.host);
  const siblingHost = siblingDomainHost(canonicalHost);
  const requestHost =
    normalizeHostHeader(req.headers.get('x-forwarded-host'))
    || normalizeHostHeader(req.headers.get('host'))
    || normalizeHostHeader(req.nextUrl.host);

  if (!requestHost || (requestHost !== canonicalHost && requestHost !== siblingHost)) {
    return null;
  }

  const needsCanonicalHost = siblingHost !== null && requestHost === siblingHost;
  const visitorScheme = parseVisitorScheme(req);
  const needsHttps = visitorScheme === 'http';

  if (!needsCanonicalHost && !needsHttps) {
    return null;
  }

  const target = `${canonical.origin}${req.nextUrl.pathname}${req.nextUrl.search}`;
  const status = req.method === 'GET' || req.method === 'HEAD' ? 301 : 308;
  return NextResponse.redirect(target, status);
}
