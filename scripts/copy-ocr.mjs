// Copies the on-device OCR engine (tesseract.js, Apache-2.0) into public/ocr so the guest's phone loads it
// from this site only. No CDN and no AI service: the passport photo never leaves the phone for reading.
import { cpSync, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";

const out = "public/ocr";
mkdirSync(join(out, "core"), { recursive: true });
mkdirSync(join(out, "lang"), { recursive: true });
cpSync("node_modules/tesseract.js/dist/worker.min.js", join(out, "worker.min.js"));
for (const f of readdirSync("node_modules/tesseract.js-core")) {
  if (/-lstm\.wasm\.js$/.test(f)) cpSync(join("node_modules/tesseract.js-core", f), join(out, "core", f));
}
cpSync("node_modules/@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz", join(out, "lang", "eng.traineddata.gz"));
console.log("OCR files copied to public/ocr");
