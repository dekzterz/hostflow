"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { errorText } from "@/lib/errors";
import { fileToPayload } from "@/lib/shrink";

export type Portal = {
  contract: { start_date: string; end_date: string | null; move_out_date: string | null; monthly_rent: number | null; deposit: number | null; due_day: number | null; status: string };
  announcements: { title: string; body: string; starts_on: string }[];
  parcels: { arrived_at: string; carrier: string | null }[];
  repairs: { title: string; status: string; created_at: string }[];
};
const ST: Record<string, [string, string]> = { new: ["รับเรื่องแล้ว", "Received"], in_progress: ["กำลังซ่อม", "In progress"], done: ["เสร็จแล้ว", "Done"], cancelled: ["ยกเลิก", "Cancelled"] };

/** Tenant page parts below the bills: announcements, parcels, contract summary, repairs. Opened with the private link or the tenant account. */
export type RepairSender = (payload: { title: string; detail: string; photo_b64?: string; photo_mime?: string }) => Promise<{ ok: boolean; error?: string }>;

export function PortalView({ repair, data, lang }: { repair: RepairSender; data: Portal; lang: "th" | "en" }) {
  const t = (th: string, en: string) => (lang === "en" ? en : th);
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [sent, setSent] = useState(false);
  const [photo, setPhoto] = useState<{ b64: string; mime: string } | null>(null);
  const d = (v: string) => new Intl.DateTimeFormat(lang === "en" ? "en-GB" : "th-TH", { dateStyle: "medium", timeZone: "Asia/Bangkok" }).format(new Date(v.length === 10 ? `${v}T00:00:00+07:00` : v));
  const money = (n: number | null) => (n === null ? "-" : `฿${Number(n).toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`);
  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setBusy(true); setErr("");
    const r = await repair({ title: String(f.get("title") ?? ""), detail: String(f.get("detail") ?? ""),
      ...(photo ? { photo_b64: photo.b64, photo_mime: photo.mime } : {}) }).catch(() => ({ ok: false, error: "network" }));
    setBusy(false);
    if (!r.ok) return setErr(r.error === "network" ? t("ส่งไม่สำเร็จ กรุณาลองใหม่", "Could not send, try again") : errorText(r.error ?? "", lang));
    setSent(true); setPhoto(null); (e.target as HTMLFormElement).reset(); router.refresh();
  }
  const c = data.contract;
  return (
    <div className="mt-4 space-y-4" data-testid="portal">
      {data.announcements.length > 0 && (
        <section className="card space-y-2" aria-labelledby="ann-h">
          <h2 id="ann-h" className="font-semibold">📢 {t("ประกาศ", "Announcements")}</h2>
          {data.announcements.map((a, i) => (
            <div key={i} className="rounded-xl bg-soft p-3 text-sm"><b>{a.title}</b><p className="mt-1 whitespace-pre-line">{a.body}</p><p className="mt-1 text-xs text-mute">{d(a.starts_on)}</p></div>
          ))}
        </section>
      )}
      <section className="card space-y-1 text-sm" aria-labelledby="parcel-h">
        <h2 id="parcel-h" className="font-semibold">📦 {t("พัสดุ", "Parcels")}</h2>
        {data.parcels.length === 0 ? <p className="text-mute">{t("ไม่มีพัสดุรอรับ", "No parcels waiting")}</p> : data.parcels.map((p, i) => (
          <p key={i} className="font-medium text-warn">{t("มีพัสดุรอรับ", "Parcel waiting")} · {d(p.arrived_at)}{p.carrier ? ` · ${p.carrier}` : ""}</p>
        ))}
      </section>
      <section className="card space-y-1 text-sm" aria-labelledby="contract-h">
        <h2 id="contract-h" className="font-semibold">📄 {t("สัญญาเช่า", "Lease")}</h2>
        <p>{t("เริ่ม", "From")} {d(c.start_date)} → {c.move_out_date ? d(c.move_out_date) : c.end_date ? d(c.end_date) : t("รายเดือนต่อเนื่อง", "rolling")}</p>
        <p>{t("ค่าเช่า", "Rent")} {money(c.monthly_rent)} / {t("เดือน", "month")} · {t("เงินประกัน", "Deposit")} {money(c.deposit)}{c.due_day ? ` · ${t("ชำระภายในวันที่", "Pay by day")} ${c.due_day}` : ""}</p>
      </section>
      <section className="card space-y-2 text-sm" aria-labelledby="repair-h">
        <h2 id="repair-h" className="font-semibold">🔧 {t("แจ้งซ่อม", "Repairs")}</h2>
        {data.repairs.map((r, i) => (
          <div key={i} className="flex justify-between gap-2"><span>{r.title} <span className="text-xs text-mute">{d(r.created_at)}</span></span><span className="shrink-0 text-xs">{t(...ST[r.status])}</span></div>
        ))}
        {sent && <p role="status" className="rounded-xl bg-sage2 px-3 py-2">{t("ส่งเรื่องแล้ว", "Sent")}</p>}
        <form onSubmit={submit} className="space-y-2 border-t border-line pt-2">
          <label className="label" htmlFor="p-title">{t("เสียอะไร", "What is wrong")}</label>
          <input id="p-title" name="title" required maxLength={120} className="field" />
          <textarea name="detail" maxLength={1000} rows={2} className="field" placeholder={t("รายละเอียด (ไม่บังคับ)", "Details (optional)")} aria-label={t("รายละเอียด", "Details")} />
          <label className="block text-xs text-mute" htmlFor="p-photo">{t("รูป (ไม่บังคับ)", "Photo (optional)")}</label>
          <input id="p-photo" type="file" accept="image/*" className="field py-2 text-sm"
            onChange={async (e) => { const f = e.target.files?.[0]; if (!f) return setPhoto(null); try { setPhoto(await fileToPayload(f)); } catch { setErr(t("อ่านรูปไม่ได้", "Could not read the photo")); } }} />
          {err && <p className="err" role="alert">{err}</p>}
          <button className="btn-primary w-full" disabled={busy}>{busy ? t("กำลังส่ง…", "Sending…") : t("ส่งเรื่องแจ้งซ่อม", "Send repair request")}</button>
        </form>
      </section>
    </div>
  );
}
