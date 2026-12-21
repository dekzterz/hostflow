import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { safeNext } from "@/lib/safe-next";

// Email confirmation and password-reset links land here: exchange the one-time code for a session.
export async function GET(request: NextRequest) {
  const p = request.nextUrl.searchParams;
  const code = p.get("code");
  const next = safeNext(p.get("next"), "/setup");
  if (code && !p.get("error")) {
    const supabase = await createClient();
    const { error } = await supabase.auth.exchangeCodeForSession(code);
    if (!error) return NextResponse.redirect(new URL(next, request.url));
  }
  return NextResponse.redirect(new URL("/login", request.url));
}
