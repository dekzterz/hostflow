import "server-only";
import { cache } from "react";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { supabaseUrl } from "@/lib/env";

export type MyProperty = {
  property_id: string;
  name: string;
  is_demo: boolean;
  role: "owner" | "admin" | "housekeeping";
  permissions: Record<string, boolean>;
  setup_completed_at: string | null;
  go_live_on: string | null;
};

/** Supabase's public signing keys, kept by Next.js and refreshed in the background, so opening the app after a quiet
 *  while doesn't wait for them. Any problem here = undefined, and Supabase's own lookup is used instead. */
async function signingKeys() {
  try {
    const r = await fetch(`${supabaseUrl}/auth/v1/.well-known/jwks.json`, { next: { revalidate: 600 } });
    const body = r.ok ? await r.json() : null;
    return Array.isArray(body?.keys) && body.keys.length ? { keys: body.keys } : undefined;
  } catch {
    return undefined;
  }
}

/** Signed-in user + their properties. Redirects to /login when the session is missing.
 *  Worked out once per page request, however many parts of the page ask. */
export const requireUser = cache(async () => {
  const supabase = await createClient();
  const { data } = await supabase.auth.getClaims(undefined, { jwks: await signingKeys() });
  const claims = data?.claims;
  if (!claims?.sub) redirect("/login");
  const { data: props, error } = await supabase.rpc("my_properties");
  if (error) throw new Error(error.message);
  return {
    supabase,
    userId: claims.sub as string,
    email: (claims.email as string | undefined) ?? "",
    properties: (props ?? []) as MyProperty[],
  };
});

/** Today's date in the property time zone (Asia/Bangkok). */
export function todayInBangkok(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Bangkok" }).format(new Date());
}
