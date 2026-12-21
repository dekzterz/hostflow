import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { safeNext } from "@/lib/line-login";

// Email confirmation links and LINE sign-in both land here: exchange the one-time code for a session.
export async function GET(request: NextRequest) {
  const p = request.nextUrl.searchParams;
  const code = p.get("code");
  const next = safeNext(p.get("next"), "/setup");
  // The provider refused (e.g. the person cancelled on LINE, or this LINE account is already tied to another user).
  if (p.get("error")) {
    const back = next.startsWith("/settings") ? "/settings?line=error" : "/login?line=error";
    return NextResponse.redirect(new URL(back, request.url));
  }
  if (code) {
    const supabase = await createClient();
    const { error } = await supabase.auth.exchangeCodeForSession(code);
    if (!error) return NextResponse.redirect(new URL(next, request.url));
  }
  return NextResponse.redirect(new URL("/login", request.url));
}
