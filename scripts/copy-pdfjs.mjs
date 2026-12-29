// Copies the PDF reader (pdf.js, Apache-2.0) into public/pdfjs. It runs in the browser of the person who opens the
// document and is loaded from this site only: guest documents are never sent to an outside service to be read.
import { cpSync, mkdirSync } from "node:fs";
import { join } from "node:path";

const from = "node_modules/pdfjs-dist", out = "public/pdfjs";
mkdirSync(out, { recursive: true });
// the "legacy" build also works on older iPhones and iPads
for (const f of ["pdf.min.mjs", "pdf.worker.min.mjs"]) cpSync(join(from, "legacy/build", f), join(out, f));
for (const d of ["cmaps", "standard_fonts", "wasm"]) cpSync(join(from, d), join(out, d), { recursive: true });
console.log("PDF reader copied to public/pdfjs");
