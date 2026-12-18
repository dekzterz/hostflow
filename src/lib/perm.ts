import type { MyProperty } from "./session";

/** Mirrors private.can() in the database (the database still enforces it; this only hides buttons). */
export const can = (p: MyProperty, perm: string) =>
  p.role === "owner" || (p.role === "admin" && !!p.permissions?.[perm]);
