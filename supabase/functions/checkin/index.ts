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
      const flags: string[] = [];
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
        if (problem) {
          if (settings.trial_mode) flags.push(problem); // trial period: record but flag, never block
          else throw new Fail(problem);
        }
      }

      const status = flags.length ? "flagged" : "ok";
      const { data: row, error } = await db.from("attendance").insert({
        staff_id: me.id, kind, mode, note: note || null,
        lat: haveLoc ? lat : null, lng: haveLoc ? lng : null,
        accuracy_m: Number.isFinite(acc) ? acc : null, distance_m: distance,
        device_id: dev.id, status, flag_reason: flags.join("; ") || null,
      }).select("at").single();
      if (error) throw new Fail(error.message);
      return json({ ok: true, kind, at: row.at, status, flag: flags[0] ?? null });
    }

    throw new Fail("Unknown action.");
  } catch (e) {
    if (e instanceof Fail) return json({ error: e.message }, e.code);
    return json({ error: String((e as Error)?.message ?? e) }, 500);
  }
});
