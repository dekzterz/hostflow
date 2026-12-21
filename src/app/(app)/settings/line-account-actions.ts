"use server";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { LINE_PROVIDER, lineLoginOn } from "@/lib/line-login";

/** Tie the signed-in account to the person's LINE, so "Sign in with LINE" opens this same account. */
export async function linkLineAction() {
  if (!lineLoginOn) redirect("/settings");
  const supabase = await createClient();
  const { data: u } = await supabase.auth.getUser();
  if (!u.user) redirect("/login");
  const h = await headers();
  const origin = h.get("origin") ?? `https://${h.get("host")}`;
  const { data, error } = await supabase.auth.linkIdentity({
    provider: LINE_PROVIDER,
    options: { redirectTo: `${origin}/auth/callback?next=${encodeURIComponent("/settings?line=linked")}`, scopes: "profile openid" },
  });
  if (error || !data.url) redirect("/settings?line=error");
  redirect(data.url);
}

/** Remove the LINE tie. Only allowed while another way to sign in (email) remains. */
export async function unlinkLineAction() {
  const supabase = await createClient();
  const { data } = await supabase.auth.getUserIdentities();
  const ids = data?.identities ?? [];
  const line = ids.find((i) => i.provider === LINE_PROVIDER);
  if (!line || ids.length < 2) redirect("/settings?line=error");
  const { error } = await supabase.auth.unlinkIdentity(line);
  redirect(error ? "/settings?line=error" : "/settings?line=unlinked");
}
