import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser } from "@/lib/session";
import { getT } from "@/lib/i18n";
import { can } from "@/lib/perm";
import { BookingForm } from "../../BookingForm";
import { BOOKING_COLS, guestsFor, type BookingRow } from "../../data";

export default async function EditBooking({ params }: PageProps<"/bookings/[id]/edit">) {
  const { id } = await params;
  const { supabase, properties } = await requireUser();
  const { t, lang } = await getT();
  const prop = properties[0];
  if (!can(prop, "bookings")) return <p className="card">{t("คุณไม่มีสิทธิ์จัดการการจอง", "You don't have booking permission")}</p>;
  const [{ data }, { data: rooms }, { count: bikes }, { data: p }] = await Promise.all([
    supabase.from("reservations").select(BOOKING_COLS).eq("id", id).eq("property_id", prop.property_id).maybeSingle(),
    supabase.from("rooms").select("id,code,max_guests").eq("property_id", prop.property_id).order("sort_order"),
    supabase.from("bicycles").select("id", { count: "exact", head: true }).eq("property_id", prop.property_id),
    supabase.from("properties").select("default_airbnb_fee_pct").eq("id", prop.property_id).single(),
  ]);
  const b = data as unknown as BookingRow | null;
  if (!b) notFound();
  const primary = (await guestsFor(supabase, [b.id])).find((g) => g.is_primary)?.guests;
  return (
    <div className="space-y-4">
      <Link href={`/bookings/${b.id}`} className="text-sm text-sage">← {t("กลับ", "Back")}</Link>
      <h1 className="text-2xl font-semibold">{t("แก้ไขการจอง", "Edit booking")}</h1>
      {["cancelled", "no_show", "checked_out"].includes(b.status) ? (
        <p className="err">{t("การจองนี้ปิดแล้ว จึงแก้ไขไม่ได้", "This booking is closed and cannot be edited")}</p>
      ) : (
        <BookingForm lang={lang} rooms={rooms ?? []} bikes={bikes ?? 0} canGuests={can(prop, "guests")}
          feePct={Number(p?.default_airbnb_fee_pct ?? 0)}
          d={{ ...b, room_id: b.reservation_rooms[0]?.room_id, guest_name: primary?.full_name, nationality: primary?.nationality, phone: primary?.phone }} />
      )}
    </div>
  );
}
