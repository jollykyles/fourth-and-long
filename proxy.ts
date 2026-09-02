import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";

// Next.js 16 renamed `middleware.ts` to `proxy.ts` (see project notes) —
// this is that file, not legacy middleware.
//
// Three jobs: keep the Supabase session cookie fresh on every request,
// gate the (app) route group behind being signed in, and — for the
// Survivor Pool advisor (a private tool on its own subdomain) — rewrite
// the bare survivor.4thandlong.gg root to /survivor. No subscription check
// yet — that gets added once Lemon Squeezy billing exists.
const PROTECTED_PATHS = ["/leagues", "/dashboard", "/settings", "/extension", "/admin", "/account", "/survivor"];

// Real access approval (beyond just being signed in) is checked
// server-side per-request by lib/auth/requireSurvivorAccess.ts — this is
// only host-based path rewriting, never an access decision itself, same
// discipline as every other hidden-URL page in this codebase (see
// app/(app)/admin/page.tsx's own comment on why a hidden URL alone is
// never the real gate).
const SURVIVOR_HOSTS = new Set(["survivor.4thandlong.gg", "survivor.localhost:3000"]);

export async function proxy(request: NextRequest) {
  const host = request.headers.get("host") ?? "";
  // Computed up front so both the login-gate check below AND the actual
  // rewrite at the end agree on what page this request is really for —
  // a plain early return here (before the session refresh / login-gate
  // logic below even runs) would let an unauthenticated visit to the bare
  // survivor host slip straight through to /survivor without ever being
  // redirected to log in first.
  const needsSurvivorRewrite = SURVIVOR_HOSTS.has(host) && request.nextUrl.pathname === "/";
  const effectivePathname = needsSurvivorRewrite ? "/survivor" : request.nextUrl.pathname;

  let response = NextResponse.next({ request });

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
          response = NextResponse.next({ request });
          cookiesToSet.forEach(({ name, value, options }) =>
            response.cookies.set(name, value, options)
          );
        },
      },
    }
  );

  const {
    data: { user },
  } = await supabase.auth.getUser();

  const isProtected = PROTECTED_PATHS.some((p) => effectivePathname.startsWith(p));
  if (isProtected && !user) {
    const loginUrl = new URL("/auth/login", request.url);
    // Preserved so login/signup can send the user back to what they
    // actually wanted (e.g. /extension/connect, to finish the extension's
    // auth handoff) instead of always dumping them on /dashboard.
    loginUrl.searchParams.set("next", effectivePathname + request.nextUrl.search);
    return NextResponse.redirect(loginUrl);
  }

  if (needsSurvivorRewrite) {
    const url = request.nextUrl.clone();
    url.pathname = "/survivor";
    const rewritten = NextResponse.rewrite(url);
    // Carries over any session cookie the getUser() call above refreshed
    // — returning a brand-new NextResponse here instead of `response`
    // would otherwise silently drop that refresh.
    response.cookies.getAll().forEach((c) => rewritten.cookies.set(c));
    return rewritten;
  }

  return response;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
