// Spazio Staff Attendance: phone linking (phone lock) and check in / check out with office-location check
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import {
  generateRegistrationOptions,
  verifyRegistrationResponse,
  generateAuthenticationOptions,
  verifyAuthenticationResponse,
} from "npm:@simplewebauthn/server@11";

const RP_ID = "staff.spazio-properties.com";
const ORIGIN = "https://staff.spazio-properties.com";
const RP_NAME = "Spazio Staff";
const TZ_OFFSET = "+05:30";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });
class Fail extends Error { constructor(m: string, public code = 400) { super(m); } }

const b64u = {
  enc: (u: Uint8Array) => btoa(String.fromCharCode(...u)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""),
  dec: (s: string) => {
    s = s.replace(/-/g, "+").replace(/_/g, "/");
    while (s.length % 4) s += "=";
    return Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  },
};

function haversine(lat1: number, lon1: number, lat2: number, lon2: number) {
  const R = 6371000, rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(lat2 - lat1), dLon = rad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

const FACE_LIMIT = 0.5; // smaller = more alike; 0.5 is strict
const toMin = (t: string) => { const [h, m] = String(t).slice(0, 5).split(":").map(Number); return h * 60 + m; };
const fmt12 = (t: string) => { const [h, m] = String(t).slice(0, 5).split(":").map(Number); return `${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")} ${h >= 12 ? "PM" : "AM"}`; };
function faceDistance(a: number[], b: number[]) {
  let s = 0; for (let i = 0; i < a.length; i++) s += (a[i] - b[i]) ** 2; return Math.sqrt(s);
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    const token = (req.headers.get("Authorization") ?? "").replace("Bearer ", "");
    const { data: u } = await db.auth.getUser(token);
    if (!u?.user) throw new Fail("Please sign in again.", 401);
    const { data: me } = await db.from("staff").select("*").eq("id", u.user.id).maybeSingle();
    if (!me || !me.active) throw new Fail("Your access is not active.", 403);
    const body = await req.json();
    if (me.role === "owner" && body.action !== "apply_correction") throw new Fail("The owner does not need to check in.", 403);

    const saveChallenge = (challenge: string, kind: string) =>
      db.from("webauthn_challenges").upsert({ user_id: me.id, challenge, kind, created_at: new Date().toISOString() });
    const takeChallenge = async (kind: string) => {
      const { data: c } = await db.from("webauthn_challenges").select("*").eq("user_id", me.id).maybeSingle();
      await db.from("webauthn_challenges").delete().eq("user_id", me.id);
      if (!c || c.kind !== kind || Date.now() - new Date(c.created_at).getTime() > 5 * 60 * 1000) {
        throw new Fail("That took too long. Please try again.");
      }
      return c.challenge as string;
    };

    // ---- the office approves a missed-tap correction ----
    if (body.action === "apply_correction") {
      if (!(me.role === "owner" || me.can_edit)) throw new Fail("You do not have permission to correct attendance.", 403);
      const { data: c } = await db.from("corrections").select("*").eq("id", body.id).maybeSingle();
      if (!c || c.status !== "pending") throw new Fail("This request was already handled.");
      const dayStartC = new Date(`${c.day}T00:00:00${TZ_OFFSET}`).toISOString();
      const dayEndC = new Date(new Date(dayStartC).getTime() + 86400000).toISOString();
      const { data: have } = await db.from("attendance").select("kind").eq("staff_id", c.staff_id).gte("at", dayStartC).lt("at", dayEndC);
      const hasIn = (have ?? []).some((h) => h.kind === "in"), hasOut = (have ?? []).some((h) => h.kind === "out");
      const mk = (kind: string, time: string) => ({
        staff_id: c.staff_id, kind, mode: "office", at: new Date(`${c.day}T${String(time).slice(0, 5)}:00${TZ_OFFSET}`).toISOString(),
        note: `Corrected by the office: ${c.reason}`.slice(0, 300), status: "ok", review_status: "accepted", corrected_by: me.id,
      });
      const rowsToAdd = [];
      if (c.in_time && !hasIn) rowsToAdd.push(mk("in", c.in_time));
      if (c.out_time && !hasOut) rowsToAdd.push(mk("out", c.out_time));
      if (!rowsToAdd.length) throw new Fail("That day already has the check-in and check-out. Reject this request, or ask them to ask for the missing one only.");
      if (rowsToAdd.some((r) => new Date(r.at).getTime() > Date.now())) throw new Fail("A corrected time cannot be in the future.");
      if (c.in_time && c.out_time && c.out_time <= c.in_time) throw new Fail("The check-out must be after the check-in.");
      const { error: e1 } = await db.from("attendance").insert(rowsToAdd);
      if (e1) throw new Fail(e1.message);
      await db.from("corrections").update({ status: "approved", decided_by: me.id, decided_at: new Date().toISOString() }).eq("id", c.id);
      return json({ ok: true, added: rowsToAdd.length });
    }

    // ---- link this phone ----
    if (body.action === "reg_options") {
      const { data: existing } = await db.from("devices").select("id, credential_id").eq("staff_id", me.id);
      if ((existing ?? []).length > 0) {
        throw new Fail("A phone is already linked to you. Ask the office to remove it first if you changed phones.");
      }
      const opts = await generateRegistrationOptions({
        rpName: RP_NAME, rpID: RP_ID,
        userName: me.email, userDisplayName: me.full_name,
        userID: new TextEncoder().encode(me.id),
        attestationType: "none",
        authenticatorSelection: { authenticatorAttachment: "platform", userVerification: "required", residentKey: "preferred" },
      });
      await saveChallenge(opts.challenge, "reg");
      return json(opts);
    }

    if (body.action === "reg_verify") {
      const { data: existing } = await db.from("devices").select("id").eq("staff_id", me.id);
      if ((existing ?? []).length > 0) throw new Fail("A phone is already linked to you.");
      const expectedChallenge = await takeChallenge("reg");
      const v = await verifyRegistrationResponse({
        response: body.response, expectedChallenge, expectedOrigin: ORIGIN, expectedRPID: RP_ID, requireUserVerification: true,
      });
      if (!v.verified || !v.registrationInfo) throw new Fail("Could not link this phone.");
      const c = v.registrationInfo.credential;
      const { error } = await db.from("devices").insert({
        staff_id: me.id, credential_id: c.id, public_key: b64u.enc(c.publicKey), counter: c.counter,
        label: String(body.label ?? "Phone").slice(0, 80), approved: false,
      });
      if (error) throw new Fail(error.message);
      return json({ ok: true });
    }

    // ---- check in / out ----
    if (body.action === "auth_options") {
      const { data: devs } = await db.from("devices").select("credential_id").eq("staff_id", me.id).eq("approved", true);
      if (!devs?.length) throw new Fail("Your phone has not been approved by the office yet.");
      const opts = await generateAuthenticationOptions({
        rpID: RP_ID, userVerification: "required",
        allowCredentials: devs.map((d) => ({ id: d.credential_id })),
      });
      await saveChallenge(opts.challenge, "auth");
      return json(opts);
    }

    if (body.action === "punch") {
      const expectedChallenge = await takeChallenge("auth");
      const { data: dev } = await db.from("devices").select("*")
        .eq("credential_id", body.response?.id).eq("staff_id", me.id).eq("approved", true).maybeSingle();
      if (!dev) throw new Fail("This phone is not approved for your account.");
      const v = await verifyAuthenticationResponse({
        response: body.response, expectedChallenge, expectedOrigin: ORIGIN, expectedRPID: RP_ID,
        credential: { id: dev.credential_id, publicKey: b64u.dec(dev.public_key), counter: Number(dev.counter) },
        requireUserVerification: true,
      });
      if (!v.verified) throw new Fail("Your phone lock did not match.");
      await db.from("devices").update({ counter: v.authenticationInfo.newCounter }).eq("id", dev.id);

      const kind = body.kind === "out" ? "out" : "in";
      const mode = body.mode === "field" ? "field" : "office";
      const note = String(body.note ?? "").trim().slice(0, 300);

      const { data: settings } = await db.from("settings").select("*").eq("id", 1).single();

      // order of events today
      const todayIST = new Intl.DateTimeFormat("en-CA", { timeZone: settings.timezone }).format(new Date());
      const dayStart = new Date(`${todayIST}T00:00:00${TZ_OFFSET}`).toISOString();
      const { data: last } = await db.from("attendance").select("kind, at").eq("staff_id", me.id)
        .gte("at", dayStart).order("at", { ascending: false }).limit(1).maybeSingle();
      if (kind === "in" && last?.kind === "in") throw new Fail("You are already checked in.");
      if (kind === "out" && (!last || last.kind === "out")) throw new Fail("Please check in first.");
      if (last && Date.now() - new Date(last.at).getTime() < 60000) throw new Fail("Please wait a minute before the next tap.");

      // location
      const lat = Number(body.lat), lng = Number(body.lng), acc = Number(body.accuracy);
      const haveLoc = Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
      let distance: number | null = null;
      const blocks: string[] = []; // problems that stop a check-in once strict mode is on
      const notes: string[] = [];  // things the director should see, never blocking
      if (haveLoc && settings.office_lat != null) {
        distance = haversine(lat, lng, settings.office_lat, settings.office_lng);
      }
      if (mode === "field") {
        if (note.length < 3) throw new Fail("For a field visit, write where you are going.");
      } else {
        const problem =
          settings.office_lat == null ? "The office location has not been set yet."
          : !haveLoc ? "Your location is needed. Allow location for this page and try again."
          : Number.isFinite(acc) && acc > 200 ? "Your location is not accurate enough. Try near a window or outside."
          : distance! > settings.radius_m ? `You are about ${Math.round(distance!)} m from the office. Use Field visit if you are on a visit.`
          : null;
        if (problem) blocks.push(problem);
      }

      // signs of a faked or weak location
      if (haveLoc) {
        if (Number.isFinite(acc) && acc > 100 && acc <= 200) notes.push("Weak location signal");
        const { data: recent } = await db.from("attendance").select("lat, lng, at").eq("staff_id", me.id)
          .not("lat", "is", null).order("at", { ascending: false }).limit(4);
        if ((recent ?? []).some((r) => Math.abs(r.lat - lat) < 1e-7 && Math.abs(r.lng - lng) < 1e-7)) {
          notes.push("Exactly the same location as an earlier check-in (possible fake location)");
        }
        const prev = (recent ?? [])[0];
        if (prev) {
          const hours = (Date.now() - new Date(prev.at).getTime()) / 3600000;
          const km = haversine(lat, lng, prev.lat, prev.lng) / 1000;
          if (hours > 0 && km > 2 && km / hours > 150) notes.push("Moved impossibly fast since the last check-in");
        }
      }

      // face check
      let faceDist: number | null = null;
      if (settings.face_required) {
        const { data: all } = await db.from("face_templates").select("descriptor, approved").eq("staff_id", me.id);
        const tpl = (all ?? []).filter((t) => t.approved);
        const d = body.face?.descriptor;
        if (!all?.length) blocks.push("Your face is not registered yet. Please register it on the Today screen.");
        else if (!tpl.length) blocks.push("Your face registration is waiting for the office to approve it.");
        else if (!Array.isArray(d) || d.length !== 128 || d.some((x: unknown) => typeof x !== "number")) blocks.push("A face check is needed. Please try again.");
        else {
          faceDist = Math.min(...tpl.map((t) => faceDistance(d, t.descriptor as number[])));
          if (!body.face?.live) blocks.push("The live check (blink or head turn) was not completed.");
          if (faceDist > FACE_LIMIT) blocks.push("Your face did not match the registered photos.");
        }
      }

      // trial: record but flag. strict: stop.
      if (blocks.length && !settings.trial_mode) throw new Fail(blocks[0]);

      // leaving early
      if (kind === "out" && mode !== "field") {
        const dow = new Date(`${todayIST}T12:00:00${TZ_OFFSET}`).getUTCDay();
        const q = db.from("schedules").select("*").eq("day_of_week", dow);
        const { data: sc } = await (me.hours_mode === "custom" ? q.eq("staff_id", me.id) : q.is("staff_id", null));
        const todays = (sc ?? [])[0] ?? null;
        const parts = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: settings.timezone }).format(new Date()).split(":");
        const nowMin = Number(parts[0]) * 60 + Number(parts[1]);
        if (todays && !todays.is_off && todays.end_time && nowMin < toMin(todays.end_time) - 5) {
          notes.push(`Left early (closing time is ${fmt12(todays.end_time)})`);
        }
      }

      // selfie (kept 90 days)
      let selfiePath: string | null = null;
      const img = String(body.face?.selfie ?? "");
      if (settings.face_required && img.startsWith("data:image/jpeg;base64,") && img.length < 200000) {
        const bytes = Uint8Array.from(atob(img.split(",")[1]), (c) => c.charCodeAt(0));
        const path = `${me.id}/${Date.now()}.jpg`;
        const up = await db.storage.from("selfies").upload(path, bytes, { contentType: "image/jpeg" });
        if (!up.error) selfiePath = path;
      }

      const flags = [...blocks, ...notes];
      const status = flags.length ? "flagged" : "ok";
      const { data: row, error } = await db.from("attendance").insert({
        staff_id: me.id, kind, mode, note: note || null,
        lat: haveLoc ? lat : null, lng: haveLoc ? lng : null,
        accuracy_m: Number.isFinite(acc) ? acc : null, distance_m: distance,
        device_id: dev.id, status, flag_reason: flags.join("; ") || null,
        selfie_path: selfiePath, face_distance: faceDist,
      }).select("at").single();
      if (error) throw new Fail(error.message);

      // tidy up: remove selfies older than 90 days (a few at a time)
      try {
        const cutoff = new Date(Date.now() - 90 * 86400000).toISOString();
        const { data: old } = await db.from("attendance").select("id, selfie_path").not("selfie_path", "is", null).lt("at", cutoff).limit(40);
        if (old?.length) {
          await db.storage.from("selfies").remove(old.map((o) => o.selfie_path as string));
          await db.from("attendance").update({ selfie_path: null }).in("id", old.map((o) => o.id));
        }
      } catch (_) { /* tidy-up is best effort */ }

      return json({ ok: true, kind, at: row.at, status, flag: flags[0] ?? null });
    }

    throw new Fail("Unknown action.");
  } catch (e) {
    if (e instanceof Fail) return json({ error: e.message }, e.code);
    return json({ error: String((e as Error)?.message ?? e) }, 500);
  }
});
