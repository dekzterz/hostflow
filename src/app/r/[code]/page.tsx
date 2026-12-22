import type { Metadata } from "next";
import { createClient } from "@/lib/supabase/server";
import { getLang } from "@/lib/i18n";
import { DoorRepair } from "./DoorRepair";

export const metadata: Metadata = { title: "Report a repair", robots: { index: false, follow: false }, referrer: "no-referrer" };

/**
 * Public page behind the room-door QR. Anyone can scan it, so it shows ONLY the property name and the room number,
 * and lets the person report a repair. No tenant name, amount, contract or code is ever loaded here.
 */
export default async function Door({ params, searchParams }: PageProps<"/r/[code]">) {
  const { code } = await params;
  const sp = await searchParams;
  const lang = sp.lang === "en" ? "en" : sp.lang === "th" ? "th" : await getLang();
  const supabase = await createClient();
  // Door-QR repair reports are part of tenant self-service, which is off unless the owner turns it on.
  const open = (await supabase.rpc("tenant_portal_open")).data === true;
  const { data } = open && /^[0-9A-F]{12}$/.test(code) ? await supabase.rpc("door_open", { p_code: code }) : { data: { ok: false } };
  const d = data as { ok: boolean; property?: string; room?: string } | null;
  return (
    <main className="mx-auto w-full max-w-md flex-1 px-4 py-6">
      {d?.ok ? <DoorRepair code={code} property={d.property!} room={d.room!} initialLang={lang} /> : (
        <div className="card space-y-2 text-center">
          <h1 className="text-xl font-semibold">QR นี้ใช้ไม่ได้ · This QR can&apos;t be used</h1>
          <p className="text-sm text-mute">กรุณาติดต่อเจ้าของหอ · Please contact the owner.</p>
        </div>
      )}
    </main>
  );
}
