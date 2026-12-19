// Browser-only: shrink a photo before upload (about 1600 px, JPEG). PDFs are sent as they are.
export async function fileToPayload(file: File, maxSide = 1600): Promise<{ b64: string; mime: string }> {
  if (file.type === "application/pdf") {
    if (file.size > 3 * 1024 * 1024) throw new Error("file is too large");
    return { b64: await toB64(file), mime: "application/pdf" };
  }
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bmp.width * scale); canvas.height = Math.round(bmp.height * scale);
  canvas.getContext("2d")!.drawImage(bmp, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/jpeg", 0.8));
  if (!blob) throw new Error("invalid file");
  return { b64: await toB64(blob), mime: "image/jpeg" };
}
function toB64(b: Blob): Promise<string> {
  return new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(String(r.result).split(",")[1] ?? "");
    r.onerror = () => rej(new Error("invalid file"));
    r.readAsDataURL(b);
  });
}
