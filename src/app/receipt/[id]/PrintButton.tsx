"use client";

/** Opens the phone/computer print sheet. Choose "Save as PDF" there to get a PDF file. */
export function PrintButton({ label }: { label: string }) {
  return <button type="button" onClick={() => window.print()} className="btn-primary">{label}</button>;
}
