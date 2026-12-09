// Spazio Staff: phone notifications (notices, forgot-to-check-in reminders, birthdays and anniversaries)
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import webpush from "npm:web-push@3.6.7";

const TZ_OFFSET = "+05:30";
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-cron-key",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });
class Fail extends Error { constructor(m: string, public code = 400) { super(m); } }
const toMin = (t: string) => { const [h, m] = String(t).slice(0, 5).split(":").map(Number); return h * 60 + m; };

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    const { data: rows } = await db.from("app_secrets").select("key, value");
    const sec: Record<string, string> = Object.fromEntries((rows ?? []).map((r) => [r.key, r.value]));
    if (!sec.VAPID_PUBLIC || !sec.VAPID_PRIVATE) throw new Fail("Notifications are not set up yet.", 500);
    webpush.setVapidDetails(sec.VAPID_SUBJECT || "mailto:dilshad@spazio-properties.com", sec.VAPID_PUBLIC, sec.VAPID_PRIVATE);
    const body = await req.json();

    // send one message to the chosen people (or everyone when ids is null)
    async function sendTo(ids: string[] | null, payload: { title: string; body: string }) {
      let q = db.from("push_subscriptions").select("*");
      if (ids) { if (!ids.length) return 0; q = q.in("staff_id", ids); }
      const { data: subs } = await q;
      let sent = 0;
      for (const s of subs ?? []) {
        try {
          await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, JSON.stringify({ ...payload, url: "./" }));
          sent++;
        } catch (e) {
          const code = (e as { statusCode?: number }).statusCode;
          if (code === 404 || code === 410) await db.from("push_subscriptions").delete().eq("id", s.id);
        }
      }
      return sent;
    }

    // ---- the timer calls this every 10 minutes ----
    if (body.action === "cron") {
      if (!sec.CRON_KEY || req.headers.get("x-cron-key") !== sec.CRON_KEY) throw new Fail("Not allowed.", 403);
      const { data: settings } = await db.from("settings").select("*").eq("id", 1).single();
      const tz = settings.timezone;
      const todayIST = new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(new Date());
      const dow = new Date(`${todayIST}T12:00:00${TZ_OFFSET}`).getUTCDay();
      const parts = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: tz }).format(new Date()).split(":");
      const nowMin = Number(parts[0]) * 60 + Number(parts[1]);
      const dayStart = new Date(`${todayIST}T00:00:00${TZ_OFFSET}`).toISOString();
      const md = todayIST.slice(5); // month and day

      const once = async (staffId: string, kind: string) => {
        const { error } = await db.from("reminders_sent").insert({ staff_id: staffId, day: todayIST, kind });
        return !error; // an error means it was already sent today
      };

      const [{ data: staff }, { data: scheds }, { data: hol }, { data: leaves }, { data: att }] = await Promise.all([
        db.from("staff").select("*").eq("active", true),
        db.from("schedules").select("*").eq("day_of_week", dow),
        db.from("holidays").select("day").eq("day", todayIST),
        db.from("leave_requests").select("staff_id").eq("status", "approved").lte("from_day", todayIST).gte("to_day", todayIST),
        db.from("attendance").select("staff_id, kind, at").gte("at", dayStart).order("at"),
      ]);
      const people = staff ?? [];
      const everyone = people.map((p) => p.id);
      let count = 0;

      if (!(hol ?? []).length) {
        const onLeave = new Set((leaves ?? []).map((l) => l.staff_id));
        for (const p of people.filter((x) => x.role !== "owner")) {
          const sc = (p.hours_mode === "custom" ? (scheds ?? []).find((s) => s.staff_id === p.id) : null) ?? (scheds ?? []).find((s) => s.staff_id === null);
          if (!sc || sc.is_off || onLeave.has(p.id) || !sc.start_time || !sc.end_time) continue;
          const mine = (att ?? []).filter((a) => a.staff_id === p.id);
          const last = mine[mine.length - 1];
          if (!mine.length && nowMin >= toMin(sc.start_time) + 5 && nowMin < toMin(sc.end_time) && await once(p.id, "in")) {
            count += await sendTo([p.id], { title: "Spazio Staff", body: "You have not checked in yet. Please check in." });
          }
          if (last?.kind === "in" && nowMin >= toMin(sc.end_time) + 30 && nowMin < toMin(sc.end_time) + 240 && await once(p.id, "out")) {
            count += await sendTo([p.id], { title: "Spazio Staff", body: "Did you forget to check out? Tap to check out." });
          }
        }
      }

      // birthdays and anniversaries, sent after 9 in the morning
      if (nowMin >= 9 * 60) {
        for (const p of people) {
          if (p.birthday && String(p.birthday).slice(5) === md && await once(p.id, "birthday")) {
            count += await sendTo([p.id], { title: "Happy birthday!", body: `Happy birthday, ${p.full_name.split(" ")[0]}! Everyone at Spazio wishes you a great day.` });
            count += await sendTo(everyone.filter((i) => i !== p.id), { title: "Birthday today", body: `Today is ${p.full_name}'s birthday.` });
          }
          if (p.joined_on && String(p.joined_on).slice(5) === md && Number(todayIST.slice(0, 4)) > Number(String(p.joined_on).slice(0, 4)) && await once(p.id, "anniversary")) {
            const years = Number(todayIST.slice(0, 4)) - Number(String(p.joined_on).slice(0, 4));
            count += await sendTo(everyone, { title: "Work anniversary", body: `${p.full_name} completes ${years} year${years === 1 ? "" : "s"} with Spazio today.` });
          }
        }
      }
      return json({ ok: true, sent: count });
    }

    // ---- actions from signed-in people ----
    const token = (req.headers.get("Authorization") ?? "").replace("Bearer ", "");
    const { data: u } = await db.auth.getUser(token);
    if (!u?.user) throw new Fail("Please sign in again.", 401);
    const { data: me } = await db.from("staff").select("*").eq("id", u.user.id).maybeSingle();
    if (!me || !me.active) throw new Fail("Your access is not active.", 403);

    if (body.action === "test") {
      const n = await sendTo([me.id], { title: "Spazio Staff", body: "Notifications are on. You will get reminders and notices here." });
      return json({ ok: true, sent: n });
    }
    if (body.action === "notice") {
      if (!(me.role === "owner" || me.can_manage_staff)) throw new Fail("You do not have permission to send notices.", 403);
      const { data: n } = await db.from("notices").select("*").eq("id", body.id).maybeSingle();
      if (!n) throw new Fail("Notice not found.", 404);
      const { data: all } = await db.from("staff").select("id").eq("active", true);
      const sent = await sendTo((all ?? []).map((a) => a.id), { title: n.title, body: n.body ?? "" });
      return json({ ok: true, sent });
    }
    throw new Fail("Unknown action.");
  } catch (e) {
    if (e instanceof Fail) return json({ error: e.message }, e.code);
    return json({ error: String((e as Error)?.message ?? e) }, 500);
  }
});
