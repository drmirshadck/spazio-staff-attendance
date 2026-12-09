// Spazio Staff Attendance: admin actions that need the server key (create staff login, reset password, remove access)
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    const token = (req.headers.get("Authorization") ?? "").replace("Bearer ", "");
    const { data: u } = await admin.auth.getUser(token);
    if (!u?.user) return json({ error: "Please sign in again." }, 401);

    const { data: me } = await admin.from("staff").select("*").eq("id", u.user.id).maybeSingle();
    if (!me || !me.active || !(me.role === "owner" || me.can_manage_staff)) {
      return json({ error: "You do not have permission to manage staff." }, 403);
    }
    const isOwner = me.role === "owner";
    const body = await req.json();

    if (body.action === "create") {
      const email = String(body.email ?? "").trim().toLowerCase();
      const name = String(body.full_name ?? "").trim();
      const password = String(body.password ?? "");
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return json({ error: "Enter a valid email." }, 400);
      if (name.length < 2) return json({ error: "Enter the staff name." }, 400);
      if (password.length < 8) return json({ error: "Password must be at least 8 characters." }, 400);

      const { data: created, error: e1 } = await admin.auth.admin.createUser({
        email, password, email_confirm: true,
      });
      if (e1 || !created.user) return json({ error: e1?.message ?? "Could not create the login." }, 400);

      const { error: e2 } = await admin.from("staff").insert({
        id: created.user.id, full_name: name, email,
        employee_code: body.employee_code ? String(body.employee_code).trim() : null,
        role: "staff",
      });
      if (e2) {
        await admin.auth.admin.deleteUser(created.user.id);
        return json({ error: e2.message }, 400);
      }
      return json({ ok: true, id: created.user.id });
    }

    // actions on an existing person
    const { data: target } = await admin.from("staff").select("id, role").eq("id", body.id).maybeSingle();
    if (!target) return json({ error: "Staff member not found." }, 404);
    if (target.role === "owner" && !isOwner) return json({ error: "Only the owner can change the owner." }, 403);

    if (body.action === "set_password") {
      const password = String(body.password ?? "");
      if (password.length < 8) return json({ error: "Password must be at least 8 characters." }, 400);
      const { error } = await admin.auth.admin.updateUserById(target.id, { password });
      if (error) return json({ error: error.message }, 400);
      return json({ ok: true });
    }

    if (body.action === "set_active") {
      if (target.id === me.id) return json({ error: "You cannot pause your own access." }, 400);
      const active = !!body.active;
      const { error: e1 } = await admin.from("staff").update({ active }).eq("id", target.id);
      if (e1) return json({ error: e1.message }, 400);
      // pausing also blocks sign-in; resuming lifts the block
      await admin.auth.admin.updateUserById(target.id, { ban_duration: active ? "none" : "876000h" });
      return json({ ok: true });
    }

    return json({ error: "Unknown action." }, 400);
  } catch (e) {
    return json({ error: String(e?.message ?? e) }, 500);
  }
});
