// LINE Login runs through Supabase Auth as a custom OAuth provider (set up in the Supabase dashboard, see docs/LINE-LOGIN.md).
// The button only appears once the owner has finished that setup and turned it on, so it is never a button that does nothing.
export const LINE_PROVIDER = "custom:line" as const;
export const lineLoginOn = process.env.NEXT_PUBLIC_LINE_LOGIN === "on";

/** Only same-site paths may be used after sign-in (never another website). */
export function safeNext(next: string | null | undefined, fallback = "/"): string {
  if (!next || !next.startsWith("/") || next.startsWith("//") || next.startsWith("/\\")) return fallback;
  return next;
}
