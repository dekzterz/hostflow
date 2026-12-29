import "server-only";
import { cache } from "react";
import { requireUser, todayInBangkok } from "./session";
import { cycleMonth, meterRound, buildingOverview } from "./cycle";
import { can } from "./perm";
import { addDays } from "./booking";
import { billingReady, normalizeRound } from "./meter";
import { bangkokLocal, buildAlerts, sortAlerts, type Alert } from "./alerts";

export type AlertWithState = Alert & { read: boolean; done: boolean };

/** Live alerts for my first property, with my "read" and the shared "done". Worked out once per request. */
export const loadAlerts = cache(async () => {
  const { supabase, properties, userId } = await requireUser();
  const prop = properties[0];
  const today = todayInBangkok();
  const finance = can(prop, "finance_view");
  const cycle = await cycleMonth(supabase, prop.property_id, today);
  const [ov, tm, rd, opening, states] = await Promise.all([
    finance ? buildingOverview(supabase, prop.property_id, today) : Promise.resolve({ data: null }),
    can(prop, "tm30") ? supabase.rpc("tm30_people", { p_property: prop.property_id, p_from: addDays(today, -1) }) : Promise.resolve({ data: [] }),
    meterRound(supabase, prop.property_id, cycle),
    supabase.from("stock_counts").select("id").eq("property_id", prop.property_id).eq("is_opening", true).eq("status", "confirmed").limit(1),
    supabase.from("notification_states").select("user_id,key,read_at,done_at").eq("property_id", prop.property_id),
  ]);
  const o = ov.data as { todo: { slips: number; checkins: number; leases_ending: number }; drafts: number; receivable: { monthly: number } } | null;
  const tmAll = (tm.data ?? []) as { status: string; check_in: string; arrived_at: string | null }[];
  const nationalityUnknown = tmAll.filter((x) => x.status === "need_nationality").length;
  const tmOpen = tmAll
    .filter((x) => !["reported", "need_nationality", "awaiting_result"].includes(x.status) && (x.arrived_at !== null || x.check_in <= addDays(today, 1)));
  const r = rd.data ? normalizeRound(rd.data as Record<string, unknown>) : null;
  const list = buildAlerts({
    today,
    tm30: tmOpen,
    nationalityUnknown,
    tm30Waiting: tmAll.filter((x) => x.status === "awaiting_result").length,
    round: r ? { month: cycle, required: r.required, done: r.done, read_day: r.read_day, bill_day: r.bill_day, due_day: r.due_day,
      draft_bills: r.bills?.draft ?? 0, billing_ready: billingReady(r) } : null,
    overview: o ? { slips: o.todo.slips, checkins: o.todo.checkins, drafts: o.drafts, leases_ending: o.todo.leases_ending, receivable_monthly: Number(o.receivable.monthly) } : null,
    // without the stock table (e.g. housekeeping cannot read it) do not nag
    openingStockConfirmed: opening.error ? true : !!opening.data?.length,
  });
  const st = (states.data ?? []) as { user_id: string; key: string; read_at: string | null; done_at: string | null }[];
  const now = bangkokLocal(new Date());
  const items: AlertWithState[] = sortAlerts(list, now).map((a) => ({
    ...a,
    read: st.some((s) => s.key === a.key && s.user_id === userId && s.read_at),
    done: st.some((s) => s.key === a.key && s.done_at),
  }));
  return { items, now, unread: items.filter((x) => !x.read && !x.done).length };
});
