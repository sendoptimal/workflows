/**
 * Middleware: cookie-based pre-redirect so signed-out users never see app
 * routes (and vice versa). This is a fast presence check, not a session
 * validation — the (app) layout still verifies session and signs the user
 * out if the cookie is stale.
 *
 * Better Auth's default cookie names are `better-auth.session_token` and the
 * secure variant `__Secure-better-auth.session_token`.
 */
import { NextResponse, type NextRequest } from 'next/server';

const SESSION_COOKIE_NAMES = [
  'better-auth.session_token',
  '__Secure-better-auth.session_token',
];

function hasSessionCookie(req: NextRequest): boolean {
  return SESSION_COOKIE_NAMES.some((name) => Boolean(req.cookies.get(name)?.value));
}

export function proxy(req: NextRequest): NextResponse {
  const { pathname } = req.nextUrl;
  const signedIn = hasSessionCookie(req);

  const isAuthRoute = pathname === '/sign-in' || pathname === '/sign-up';
  const isAppRoute = pathname.startsWith('/dashboard') || pathname.startsWith('/flows');

  if (isAuthRoute && signedIn) {
    return NextResponse.redirect(new URL('/dashboard', req.url));
  }
  if (isAppRoute && !signedIn) {
    const url = new URL('/sign-in', req.url);
    url.searchParams.set('next', pathname);
    return NextResponse.redirect(url);
  }
  if (pathname === '/') {
    return NextResponse.redirect(new URL(signedIn ? '/dashboard' : '/sign-in', req.url));
  }
  return NextResponse.next();
}

export const config = {
  matcher: ['/', '/sign-in', '/sign-up', '/dashboard/:path*', '/flows/:path*'],
};
