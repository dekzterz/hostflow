"use client";
import { useEffect } from "react";

/** "Select all" for the nationality list: ticks every box with data-group="nat". */
export function CheckAll() {
  useEffect(() => {
    const all = document.getElementById("nat-all") as HTMLInputElement | null;
    if (!all) return;
    const on = () => document.querySelectorAll<HTMLInputElement>('input[data-group="nat"]').forEach((b) => { b.checked = all.checked; });
    all.addEventListener("change", on);
    return () => all.removeEventListener("change", on);
  }, []);
  return null;
}
