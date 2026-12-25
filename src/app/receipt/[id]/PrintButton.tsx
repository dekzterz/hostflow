"use client";

/** Opens the print dialog. Waits for the Thai font first if it is still loading (slow connection), so no letter or number is missing. */
export function PrintButton({ label }: { label: string }) {
  const print = () => {
    // Safari only opens the dialog straight from the tap, so don't wait when the fonts are already there.
    if (!document.fonts || document.fonts.status === "loaded") window.print();
    else document.fonts.ready.then(() => window.print());
  };
  return <button type="button" onClick={print} className="btn-primary">{label}</button>;
}
