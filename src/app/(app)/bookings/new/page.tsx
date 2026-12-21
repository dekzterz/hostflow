import Link from "next/link";
import { requireUser, todayInBangkok } from "@/lib/session";
import { getT } from "@/lib/i18n";
import { can } from "@/lib/perm";
import { addDays } from "@/lib/booking";
import { BookingForm } from "../BookingForm";

export default async function NewBooking({ searchParams }: PageProps<"/bookings/new">) {
  const sp = await searchParams;
  const { supabase, properties } = await requireUser();
  const { t, lang } = await getT();
  const prop = properties[0];
  if (!can(prop, "bookings")) return <p className="card">{t("คุณไม่มีสิทธิ์จัดการการจอง", "You don't have booking permission")}</p>;
  const [{ data: rooms }, { count: bikes }, { data: p }] = await Promise.all([
    supabase.from("rooms").select("id,code,max_guests").eq("property_id", prop.property_id).eq("status", "active").order("sort_order"),
    supabase.from("bicycles").select("id", { count: "exact", head: true }).eq("property_id", prop.property_id),
    supabase.from("properties").select("default_airbnb_fee_pct").eq("id", prop.property_id).single(),
  ]);
  const ci = typeof sp.in === "string" && /^\d{4}-\d{2}-\d{2}$/.test(sp.in) ? sp.in : todayInBangkok();
  return (
    <div className="mx-auto w-full max-w-3xl space-y-4">
      <Link href="/bookings" className="text-sm text-sage">← {t("การจอง", "Bookings")}</Link>
      <h1 className="text-2xl font-semibold">{t("เพิ่มการจอง", "New booking")}</h1>
      <BookingForm lang={lang} rooms={rooms ?? []} bikes={bikes ?? 0} canGuests={can(prop, "guests")}
        feePct={Number(p?.default_airbnb_fee_pct ?? 0)}
        d={{ room_id: typeof sp.room === "string" ? sp.room : undefined, check_in_date: ci, check_out_date: addDays(ci, 1) }} />
    </div>
  );
}
