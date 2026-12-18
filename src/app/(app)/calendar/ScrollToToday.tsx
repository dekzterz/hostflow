"use client";
import { useEffect } from "react";

/** On phones the month is wider than the screen: start the view at today instead of day 1. */
export function ScrollToToday() {
  useEffect(() => {
    const cell = document.getElementById("cal-today");
    const box = cell?.closest(".overflow-x-auto") as HTMLElement | null;
    if (cell && box) box.scrollLeft = Math.max(0, cell.offsetLeft - 80);
  }, []);
  return null;
}
