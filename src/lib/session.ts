import "server-only";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";

export type MyProperty = {
  property_id: string;
  name: string;
  is_demo: boolean;
  role: "owner" | "admin" | "housekeeping";
  permissions: Record<string, boolean>;
  setup_completed_at: string | null;
  go_live_on: string | null;
};

/** Signed-in user + their properties. Redirects to /login when the session is missing. */
export async function requireUser() {
  const supabase = await createClient();
  const { data } = await supabase.auth.getClaims();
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
}

/** Today's date in the property time zone (Asia/Bangkok). */
export function todayInBangkok(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Bangkok" }).format(new Date());
}
