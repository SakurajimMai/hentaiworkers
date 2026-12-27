import { NextRequest, NextResponse } from 'next/server';
import { getIronSession } from 'iron-session';
import {
  createSessionOptions,
  isAdminSessionCookie,
  type SessionData,
} from '@/lib/server/identity/session-config';
import { resolveCanonicalOriginRedirect } from '@/lib/server/seo/canonical-origin';

/**
 * The console is not advertised. Without an admin session every /admin and /api/admin path answers
 * exactly like an unknown URL, and admins sign in through the public /login. Handlers and pages
 * still verify the account against the database (requireAdmin); this is only the cookie gate.
 */
function hidden(req: NextRequest, api: boolean): NextResponse {
  if (api) {
    return NextResponse.json({ error: { code: 'NOT_FOUND', message: 'Not found' } }, { status: 404 });
  }
  // No route matches /404, so the app renders its regular not-found page with a 404 status.
  return NextResponse.rewrite(new URL('/404', req.url));
}

function isAdminPath(pathname: string): boolean {
  return (
    pathname === '/admin'
    || pathname.startsWith('/admin/')
    || pathname === '/api/admin'
    || pathname.startsWith('/api/admin/')
  );
}

export async function middleware(req: NextRequest) {
  const canonicalRedirect = resolveCanonicalOriginRedirect(req);
  if (canonicalRedirect) return canonicalRedirect;

  const { pathname } = req.nextUrl;
  if (!isAdminPath(pathname)) {
    return NextResponse.next();
  }

  const api = pathname === '/api/admin' || pathname.startsWith('/api/admin/');
  try {
    const res = NextResponse.next();
    const session = await getIronSession<SessionData>(req, res, createSessionOptions(process.env));
    if (isAdminSessionCookie(session)) return res;
  } catch {
    // An unreadable cookie is the same as no session.
  }
  return hidden(req, api);
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon\\.ico|brand/|api/live$|api/ready$|api/health$).*)'],
};
