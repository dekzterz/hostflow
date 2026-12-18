export type AppEnv = "demo" | "production";

export const appEnv: AppEnv =
  process.env.NEXT_PUBLIC_APP_ENV === "production" ? "production" : "demo";

export const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
export const supabaseKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? "";

export const isConfigured = Boolean(supabaseUrl && supabaseKey);
