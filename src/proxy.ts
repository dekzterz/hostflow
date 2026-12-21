import { NextResponse, type NextRequest } from "next/server";
import { createServerClient } from "@supabase/ssr";
import { isConfigured, supabaseKey, supabaseUrl } from "@/lib/env";

const PUBLIC_PATHS = ["/login", "/forgot", "/api/brand/", "/auth/callback", "/not-configured", "/manifest.webmanifest", "/checkin/", "/bill/", "/r/", "/api/line/webhook"];

export async function proxy(request: NextRequest) {
  const path = request.nextUrl.pathname;
  if (!isConfigured) {
    if (path === "/not-configured") return NextResponse.next();
    return NextResponse.redirect(new URL("/not-configured", request.url));
  }

  let response = NextResponse.next({ request });
  const supabase = createServerClient(supabaseUrl, supabaseKey, {
    cookies: {
      getAll: () => request.cookies.getAll(),
      setAll: (list, headers) => {
        list.forEach(({ name, value }) => request.cookies.set(name, value));
        response = NextResponse.next({ request });
        list.forEach(({ name, value, options }) => response.cookies.set(name, value, options));
        Object.entries(headers ?? {}).forEach(([k, v]) => response.headers.set(k, v));
      },
    },
  });

  // Verifies the token (and refreshes it when needed).
  const { data } = await supabase.auth.getClaims();
  const signedIn = Boolean(data?.claims?.sub);

  if (!signedIn && !PUBLIC_PATHS.some((p) => path.startsWith(p))) {
    const url = new URL("/login", request.url);
    return NextResponse.redirect(url);
  }
  if (signedIn && path === "/login") {
    return NextResponse.redirect(new URL("/", request.url));
  }
  return response;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|ocr/|favicon.ico|icon|apple-icon|.*\\.(?:png|svg|ico|webmanifest)$).*)"],
};
