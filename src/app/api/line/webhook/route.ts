import { createClient as createSb } from "@supabase/supabase-js";
import { supabaseKey, supabaseUrl } from "@/lib/env";
import { lineReply, lineSignatureOk } from "@/lib/line";

type Ev = { type: string; replyToken?: string; source?: { type?: string; userId?: string }; message?: { type?: string; text?: string } };

/** LINE webhook. Every call must carry a valid signature; anything else is refused. Only links tenants and handles unfollow. */
export async function POST(req: Request) {
  const body = await req.text();
  if (body.length > 100_000 || !lineSignatureOk(body, req.headers.get("x-line-signature"))) return new Response("bad signature", { status: 401 });
  let events: Ev[] = [];
  try { events = (JSON.parse(body) as { events?: Ev[] }).events ?? []; } catch { return new Response("bad body", { status: 400 }); }
  const sb = createSb(supabaseUrl, supabaseKey, { auth: { persistSession: false } });
  for (const e of events.slice(0, 20)) {
    const user = e.source?.type === "user" ? e.source.userId : undefined;
    if (!user) continue;
    if (e.type === "unfollow") { await sb.rpc("line_unfollow", { p_user: user }); continue; }
    if (e.type !== "message" || e.message?.type !== "text" || !e.replyToken) continue;
    const code = /HF-[0-9A-F]{8}/i.exec(e.message.text ?? "")?.[0]?.toUpperCase();
    if (!code) continue;   // ordinary chat: leave it for the owner to answer in LINE OA Manager
    const { data } = await sb.rpc("line_link_claim", { p_code: code, p_user: user });
    const r = data as { ok: boolean; room?: string } | null;
    await lineReply(e.replyToken, [{ type: "text", text: r?.ok
      ? `ผูก LINE กับห้อง ${r.room} เรียบร้อยแล้ว ต่อไปบิลและการแจ้งเตือนจะส่งมาที่แชทนี้\nLinked to room ${r.room}. Bills and reminders will come to this chat.`
      : "รหัสนี้ใช้ไม่ได้หรือหมดอายุ กรุณากดขอรหัสใหม่ในหน้าบิลของคุณ\nThis code is invalid or expired. Please get a new one from your bill page." }]);
  }
  return Response.json({ ok: true });
}
