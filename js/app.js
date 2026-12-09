import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm";

const CFG = window.SPAZIO_CFG;
const sb = createClient(CFG.url, CFG.key, { auth: { persistSession: true, autoRefreshToken: true } });
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const app = document.getElementById("app");

let me = null;
let settings = null;
let tab = "today";
let openStaffId = null;
let map = null;

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const isOwner = () => me?.role === "owner";
const isAdmin = () => isOwner() || me?.can_manage_staff;
const canView = () => isOwner() || me?.can_view_all;

function toast(msg, bad = false) {
  const t = document.getElementById("toast");
  t.textContent = msg;
  t.className = "show" + (bad ? " bad" : "");
  clearTimeout(toast.t);
  toast.t = setTimeout(() => (t.className = ""), 3200);
}

// ---------- time helpers (office time, India) ----------
const hhmm = (t) => (t ? String(t).slice(0, 5) : "");
function todayStr() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: settings?.timezone || "Asia/Kolkata" }).format(new Date());
}
function dayStart(dateStr) { return new Date(`${dateStr}T00:00:00${CFG.tzOffset}`); }
function dowOf(dateStr) { return new Date(`${dateStr}T12:00:00${CFG.tzOffset}`).getUTCDay(); }
function fmtTime(iso) {
  return new Intl.DateTimeFormat("en-IN", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: settings?.timezone || "Asia/Kolkata" }).format(new Date(iso));
}
const toMin = (t) => { const [h, m] = hhmm(t).split(":").map(Number); return h * 60 + m; };
function minutesOfDay(iso) {
  const parts = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: settings?.timezone || "Asia/Kolkata" }).format(new Date(iso)).split(":");
  return Number(parts[0]) * 60 + Number(parts[1]);
}

// ---------- calling the server helper ----------
async function callAdmin(body) {
  const { data, error } = await sb.functions.invoke("admin-staff", { body });
  if (error) {
    let msg = error.message;
    try { const j = await error.context.json(); if (j?.error) msg = j.error; } catch (_) {}
    throw new Error(msg);
  }
  if (data?.error) throw new Error(data.error);
  return data;
}

// ---------- start ----------
async function boot() {
  const { data: { session } } = await sb.auth.getSession();
  if (!session) return renderLogin();
  const { data } = await sb.from("staff").select("*").eq("id", session.user.id).maybeSingle();
  if (!data || !data.active) {
    await sb.auth.signOut();
    return renderLogin("Your access is not active. Please contact the office.");
  }
  me = data;
  const s = await sb.from("settings").select("*").eq("id", 1).single();
  settings = s.data;
  tab = "today";
  renderShell();
}

function renderLogin(message = "") {
  app.innerHTML = `
  <div class="login"><form class="box" id="loginForm">
    <div class="brand"><img src="icon.svg" alt=""><div><b>Spazio Staff</b><small>Attendance</small></div></div>
    <label for="em">Email</label><input id="em" type="email" autocomplete="username" required>
    <label for="pw">Password</label><input id="pw" type="password" autocomplete="current-password" required>
    <button class="btn full" type="submit">Sign in</button>
    <div class="err" id="loginErr">${esc(message)}</div>
  </form></div>`;
  document.getElementById("loginForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = e.target.querySelector("button");
    btn.disabled = true;
    const { error } = await sb.auth.signInWithPassword({
      email: document.getElementById("em").value.trim(),
      password: document.getElementById("pw").value,
    });
    btn.disabled = false;
    if (error) { document.getElementById("loginErr").textContent = "Wrong email or password."; return; }
    boot();
  });
}

function renderShell() {
  const tabs = [["today", "Today"]];
  if (isAdmin()) tabs.push(["staff", "Staff"], ["hours", "Hours"], ["office", "Office"]);
  app.innerHTML = `
  <header class="top"><div><b>Spazio Staff</b><small>${esc(me.full_name)} · ${esc(me.role)}</small></div><button data-a="signout">Sign out</button></header>
  <main id="view"></main>
  <nav class="tabs">${tabs.map(([k, l]) => `<button data-tab="${k}" class="${tab === k ? "on" : ""}">${l}</button>`).join("")}</nav>`;
  renderTab();
}

async function renderTab() {
  document.querySelectorAll("nav.tabs button").forEach((b) => b.classList.toggle("on", b.dataset.tab === tab));
  const v = document.getElementById("view");
  if (map) { map.remove(); map = null; }
  v.innerHTML = `<p class="muted">Loading…</p>`;
  try {
    if (tab === "today") await viewToday(v);
    else if (tab === "staff") await viewStaff(v);
    else if (tab === "hours") await viewHours(v);
    else if (tab === "office") await viewOffice(v);
  } catch (e) { v.innerHTML = `<div class="card err">${esc(e.message)}</div>`; }
}

// ---------- schedule helpers ----------
async function loadSchedules() {
  const { data, error } = await sb.from("schedules").select("*");
  if (error) throw error;
  return data || [];
}
function scheduleFor(person, scheds, dow) {
  const custom = person.hours_mode === "custom" ? scheds.find((s) => s.staff_id === person.id && s.day_of_week === dow) : null;
  return custom || scheds.find((s) => s.staff_id === null && s.day_of_week === dow) || null;
}

// ---------- TODAY ----------
async function viewToday(v) {
  const d = todayStr();
  const nice = new Intl.DateTimeFormat("en-IN", { weekday: "long", day: "numeric", month: "long", timeZone: settings.timezone }).format(new Date());
  const from = dayStart(d).toISOString();
  const to = new Date(dayStart(d).getTime() + 86400000).toISOString();

  if (!canView()) {
    const { data: rows } = await sb.from("attendance").select("*").eq("staff_id", me.id).gte("at", from).lt("at", to).order("at");
    v.innerHTML = `
    <div class="card"><h3>${nice}</h3>
      <p class="muted">Check in and check out will be switched on once your phone is linked. The office will let you know.</p></div>
    <div class="card"><h3>My attendance today</h3>
      ${(rows || []).length ? `<table>${rows.map((r) => `<tr><td>${r.kind === "in" ? "Checked in" : "Checked out"}</td><td>${fmtTime(r.at)}</td></tr>`).join("")}</table>` : `<p class="muted">Nothing recorded yet.</p>`}
    </div>`;
    return;
  }

  const [st, at, scheds, hol] = await Promise.all([
    sb.from("staff").select("*").eq("active", true).order("full_name"),
    sb.from("attendance").select("*").gte("at", from).lt("at", to).order("at"),
    loadSchedules(),
    sb.from("holidays").select("*").eq("day", d).maybeSingle(),
  ]);
  const people = st.data || [];
  const dow = dowOf(d);
  const nowMin = minutesOfDay(new Date().toISOString());
  let inCount = 0, lateCount = 0;

  const rows = people.map((p) => {
    const mine = (at.data || []).filter((r) => r.staff_id === p.id);
    const first = mine.find((r) => r.kind === "in");
    const last = [...mine].reverse().find((r) => r.kind === "out");
    const sc = scheduleFor(p, scheds, dow);
    let pill = `<span class="pill">—</span>`;
    if (hol.data) pill = `<span class="pill">Holiday</span>`;
    else if (sc?.is_off) pill = `<span class="pill">Day off</span>`;
    else if (first) {
      inCount++;
      const late = sc?.start_time && minutesOfDay(first.at) > toMin(sc.start_time) + (sc.late_after_min || 0);
      if (late) lateCount++;
      pill = late ? `<span class="pill warn">Late</span>` : `<span class="pill good">On time</span>`;
      if (mine.some((r) => r.status === "flagged")) pill += ` <span class="pill bad">Check</span>`;
    } else if (sc?.start_time && nowMin > toMin(sc.start_time) + (sc.late_after_min || 0)) pill = `<span class="pill bad">Not in</span>`;
    else pill = `<span class="pill">Not yet</span>`;
    return `<tr><td>${esc(p.full_name)}</td><td>${first ? fmtTime(first.at) : "—"}</td><td>${last ? fmtTime(last.at) : "—"}</td><td>${pill}</td></tr>`;
  });

  v.innerHTML = `
  <div class="card"><div class="row"><div><h3 style="margin:0">${nice}</h3><span class="muted">${esc(settings.company_name)}</span></div>
    <div><span class="pill good">${inCount} in</span> <span class="pill warn">${lateCount} late</span></div></div></div>
  <div class="card"><h3>Today</h3>
    ${people.length ? `<table><tr><th>Name</th><th>In</th><th>Out</th><th></th></tr>${rows.join("")}</table>` : `<p class="muted">No staff added yet. Add them in the Staff tab.</p>`}
  </div>`;
}

// ---------- hours editor (used for the default and for one person) ----------
function hoursEditorHTML(scopeId, scheds, label) {
  const rows = [];
  for (let i = 0; i < 7; i++) {
    const dow = (i + 1) % 7; // start the week on Monday
    const s = scheds.find((x) => (x.staff_id ?? null) === scopeId && x.day_of_week === dow) || { is_off: dow === 0, start_time: "09:30", end_time: "18:30", late_after_min: 10 };
    rows.push(`<div class="d ${s.is_off ? "off" : ""}" data-dow="${dow}">
      <label class="chk" style="margin:0"><input type="checkbox" class="off" ${s.is_off ? "checked" : ""}> <span>${DAYS[dow].slice(0, 3)} off</span></label>
      <input type="time" class="st" value="${hhmm(s.start_time) || "09:30"}" aria-label="${DAYS[dow]} start">
      <input type="time" class="en" value="${hhmm(s.end_time) || "18:30"}" aria-label="${DAYS[dow]} end">
      <input type="number" class="gr" min="0" max="120" value="${s.late_after_min ?? 10}" aria-label="${DAYS[dow]} late after minutes">
    </div>`);
  }
  return `<div class="days" data-scope="${scopeId ?? ""}">
    <div class="d hd"><span>${esc(label)}</span><span>Start</span><span>End</span><span>Late after (min)</span></div>
    ${rows.join("")}</div>`;
}
async function saveHours(container, scopeId) {
  const rows = [...container.querySelectorAll(".d[data-dow]")].map((el) => {
    const off = el.querySelector(".off").checked;
    return {
      staff_id: scopeId,
      day_of_week: Number(el.dataset.dow),
      is_off: off,
      start_time: off ? null : el.querySelector(".st").value || null,
      end_time: off ? null : el.querySelector(".en").value || null,
      late_after_min: Number(el.querySelector(".gr").value || 0),
    };
  });
  for (const r of rows) {
    if (!r.is_off && (!r.start_time || !r.end_time || r.start_time >= r.end_time)) {
      throw new Error(`Check the times for ${DAYS[r.day_of_week]}: the end must be after the start.`);
    }
  }
  const del = scopeId === null ? sb.from("schedules").delete().is("staff_id", null) : sb.from("schedules").delete().eq("staff_id", scopeId);
  const d = await del;
  if (d.error) throw d.error;
  const ins = await sb.from("schedules").insert(rows);
  if (ins.error) throw ins.error;
}

// ---------- HOURS (default + holidays) ----------
async function viewHours(v) {
  const [scheds, hol] = await Promise.all([loadSchedules(), sb.from("holidays").select("*").order("day")]);
  v.innerHTML = `
  <div class="card"><h3>Default office hours</h3>
    <p class="muted">Applies to everyone who is on "Default hours". You can give any person their own hours in the Staff tab.</p>
    <div id="defHours">${hoursEditorHTML(null, scheds, "Day")}</div>
    <button class="btn full" data-a="save-default">Save default hours</button></div>
  <div class="card"><h3>Holidays</h3>
    <div class="row" style="gap:8px"><input type="date" id="hDay" style="flex:1"><input type="text" id="hName" placeholder="Name (e.g. Onam)" style="flex:2"><button class="btn small" data-a="add-holiday">Add</button></div>
    <div class="list" style="margin-top:8px">${(hol.data || []).map((h) => `<div class="item" style="cursor:default"><span>${esc(h.day)} · ${esc(h.name)}</span><button class="btn danger small" data-a="del-holiday" data-day="${esc(h.day)}">Remove</button></div>`).join("") || `<p class="muted">No holidays added.</p>`}</div>
  </div>`;
}

// ---------- STAFF ----------
async function viewStaff(v) {
  if (openStaffId) return viewPerson(v, openStaffId);
  const { data } = await sb.from("staff").select("*").order("full_name");
  v.innerHTML = `
  <div class="card"><h3>Add staff</h3>
    <label>Name</label><input id="nName" type="text" autocomplete="off">
    <label>Email (their login)</label><input id="nEmail" type="email" autocomplete="off">
    <label>Employee code (optional)</label><input id="nCode" type="text" autocomplete="off">
    <label>First password (at least 8 characters)</label><input id="nPass" type="password" autocomplete="new-password">
    <button class="btn full" data-a="add-staff">Add staff</button>
    <p class="muted">Tell them their email and first password. They can use the app straight away.</p></div>
  <div class="card"><h3>Everyone (${(data || []).length})</h3><div class="list">
    ${(data || []).map((p) => `<div class="item" data-a="open-person" data-id="${p.id}"><div><b>${esc(p.full_name)}</b><div class="muted">${esc(p.email)}</div></div>
      <div>${p.role !== "staff" ? `<span class="pill">${esc(p.role)}</span> ` : ""}${p.active ? "" : `<span class="pill bad">Paused</span> `}<span class="pill">${p.hours_mode === "custom" ? "Own hours" : "Default hours"}</span></div></div>`).join("")}
  </div></div>`;
}

async function viewPerson(v, id) {
  const [{ data: p }, scheds] = await Promise.all([sb.from("staff").select("*").eq("id", id).single(), loadSchedules()]);
  const owner = isOwner();
  const target = p.role === "owner";
  const locked = target && !owner;
  v.innerHTML = `
  <button class="back" data-a="back-staff">← All staff</button>
  <div class="card"><h3>${esc(p.full_name)}</h3><div class="muted">${esc(p.email)}${p.employee_code ? " · " + esc(p.employee_code) : ""}</div>
    <div class="chk"><span class="pill ${p.active ? "good" : "bad"}">${p.active ? "Active" : "Paused"}</span></div>
    ${locked ? "" : `<button class="btn ghost small" data-a="toggle-active" data-id="${p.id}" data-active="${p.active}" ${p.id === me.id ? "disabled" : ""}>${p.active ? "Pause access" : "Resume access"}</button>
    <button class="btn ghost small" data-a="reset-pass" data-id="${p.id}">Set new password</button>`}
  </div>
  <div class="card"><h3>What they can do</h3>
    ${[["can_view_all", "See everyone's attendance"], ["can_edit", "Correct attendance times"], ["can_download", "Download reports"]].map(([k, l]) => `<label class="chk"><input type="checkbox" data-perm="${k}" ${p[k] ? "checked" : ""} ${target || locked ? "disabled" : ""}> ${l}</label>`).join("")}
    ${owner && !target ? `<label class="chk"><input type="checkbox" data-perm="can_manage_staff" ${p.can_manage_staff ? "checked" : ""}> Manage staff, hours and office</label>` : ""}
    ${target ? `<p class="muted">The owner can always do everything.</p>` : ""}
    ${locked || target ? "" : `<button class="btn full" data-a="save-perms" data-id="${p.id}">Save</button>`}
  </div>
  ${target ? "" : `<div class="card"><h3>Office hours</h3>
    <select id="hoursMode" data-id="${p.id}"><option value="default" ${p.hours_mode === "default" ? "selected" : ""}>Use default hours</option><option value="custom" ${p.hours_mode === "custom" ? "selected" : ""}>Own hours for this person</option></select>
    <div id="personHours" style="margin-top:10px">${p.hours_mode === "custom" ? hoursEditorHTML(p.id, scheds, "Day") + `<button class="btn full" data-a="save-person-hours" data-id="${p.id}">Save their hours</button>` : `<p class="muted">Following the default hours.</p>`}</div></div>`}`;
}

// ---------- OFFICE ----------
async function viewOffice(v) {
  const s = settings;
  v.innerHTML = `
  <div class="card"><h3>Office location</h3>
    <p class="muted">Tap the map to place the pin on the office, or use your current location while you are at the office. Staff will only be able to check in inside the circle.</p>
    <div id="map"></div>
    <button class="btn ghost small" data-a="use-here">Use my current location</button>
    <label>Office name</label><input id="oName" type="text" value="${esc(s.office_name || "")}">
    <div class="grid" style="grid-template-columns:1fr 1fr">
      <div><label>Latitude</label><input id="oLat" type="number" step="any" value="${s.office_lat ?? ""}"></div>
      <div><label>Longitude</label><input id="oLng" type="number" step="any" value="${s.office_lng ?? ""}"></div></div>
    <label>Allowed distance from the pin (metres)</label><input id="oRad" type="number" min="30" max="1000" value="${s.radius_m}">
    <button class="btn full" data-a="save-office">Save office</button></div>`;
  const lat = s.office_lat ?? 11.2588, lng = s.office_lng ?? 75.7804; // Calicut as the starting view
  map = L.map("map").setView([lat, lng], s.office_lat ? 17 : 12);
  L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, attribution: "© OpenStreetMap" }).addTo(map);
  let marker = s.office_lat != null ? L.marker([lat, lng]).addTo(map) : null;
  let circle = s.office_lat != null ? L.circle([lat, lng], { radius: s.radius_m }).addTo(map) : null;
  const place = (la, ln) => {
    document.getElementById("oLat").value = la.toFixed(6);
    document.getElementById("oLng").value = ln.toFixed(6);
    const r = Number(document.getElementById("oRad").value) || 150;
    if (marker) marker.setLatLng([la, ln]); else marker = L.marker([la, ln]).addTo(map);
    if (circle) circle.setLatLng([la, ln]).setRadius(r); else circle = L.circle([la, ln], { radius: r }).addTo(map);
  };
  map.on("click", (e) => place(e.latlng.lat, e.latlng.lng));
  v.__place = place;
  document.getElementById("oRad").addEventListener("input", () => circle && circle.setRadius(Number(document.getElementById("oRad").value) || 150));
}

// ---------- clicks ----------
document.addEventListener("click", async (e) => {
  const tabBtn = e.target.closest("[data-tab]");
  if (tabBtn) { tab = tabBtn.dataset.tab; openStaffId = null; renderTab(); return; }
  const el = e.target.closest("[data-a]");
  if (!el) return;
  const a = el.dataset.a;
  const view = document.getElementById("view");
  try {
    if (a === "signout") { await sb.auth.signOut(); me = null; renderLogin(); }
    else if (a === "open-person") { openStaffId = el.dataset.id; renderTab(); }
    else if (a === "back-staff") { openStaffId = null; renderTab(); }
    else if (a === "save-default") {
      await saveHours(document.getElementById("defHours"), null);
      toast("Default hours saved");
    } else if (a === "add-holiday") {
      const day = document.getElementById("hDay").value, name = document.getElementById("hName").value.trim();
      if (!day || !name) return toast("Pick a date and enter a name", true);
      const { error } = await sb.from("holidays").upsert({ day, name });
      if (error) throw error;
      renderTab();
    } else if (a === "del-holiday") {
      const { error } = await sb.from("holidays").delete().eq("day", el.dataset.day);
      if (error) throw error;
      renderTab();
    } else if (a === "add-staff") {
      el.disabled = true;
      try {
        await callAdmin({
          action: "create",
          full_name: document.getElementById("nName").value,
          email: document.getElementById("nEmail").value,
          employee_code: document.getElementById("nCode").value,
          password: document.getElementById("nPass").value,
        });
        toast("Staff added");
        renderTab();
      } finally { el.disabled = false; }
    } else if (a === "toggle-active") {
      const next = el.dataset.active !== "true";
      if (!confirm(next ? "Resume this person's access?" : "Pause this person's access? They will not be able to sign in.")) return;
      await callAdmin({ action: "set_active", id: el.dataset.id, active: next });
      toast(next ? "Access resumed" : "Access paused");
      renderTab();
    } else if (a === "reset-pass") {
      const pw = prompt("Type the new password (at least 8 characters):");
      if (!pw) return;
      await callAdmin({ action: "set_password", id: el.dataset.id, password: pw });
      toast("Password changed");
    } else if (a === "save-perms") {
      const patch = {};
      view.querySelectorAll("[data-perm]").forEach((c) => { if (!c.disabled) patch[c.dataset.perm] = c.checked; });
      const { error } = await sb.from("staff").update(patch).eq("id", el.dataset.id);
      if (error) throw error;
      toast("Saved");
    } else if (a === "save-person-hours") {
      await saveHours(view.querySelector("#personHours .days"), el.dataset.id);
      toast("Hours saved");
    } else if (a === "use-here") {
      navigator.geolocation.getCurrentPosition(
        (pos) => { view.__place(pos.coords.latitude, pos.coords.longitude); map.setView([pos.coords.latitude, pos.coords.longitude], 18); },
        () => toast("Could not get your location. Allow location for this page and try again.", true),
        { enableHighAccuracy: true, timeout: 15000 });
    } else if (a === "save-office") {
      const lat = parseFloat(document.getElementById("oLat").value), lng = parseFloat(document.getElementById("oLng").value);
      if (Number.isNaN(lat) || Number.isNaN(lng)) return toast("Place the pin on the map first", true);
      const patch = { office_name: document.getElementById("oName").value.trim() || null, office_lat: lat, office_lng: lng, radius_m: Math.max(30, Number(document.getElementById("oRad").value) || 150), updated_at: new Date().toISOString() };
      const { error } = await sb.from("settings").update(patch).eq("id", 1);
      if (error) throw error;
      settings = { ...settings, ...patch };
      toast("Office saved");
    }
  } catch (err) { toast(err.message || "Something went wrong", true); }
});

document.addEventListener("change", async (e) => {
  const sel = e.target.closest("#hoursMode");
  if (sel) {
    try {
      const { error } = await sb.from("staff").update({ hours_mode: sel.value }).eq("id", sel.dataset.id);
      if (error) throw error;
      if (sel.value === "default") {
        await sb.from("schedules").delete().eq("staff_id", sel.dataset.id); // "Use default" clears their own hours
      }
      toast(sel.value === "default" ? "Now using default hours" : "Set their own hours below");
      renderTab();
    } catch (err) { toast(err.message, true); }
    return;
  }
  const off = e.target.closest(".days .off");
  if (off) off.closest(".d").classList.toggle("off", off.checked);
});

if ("serviceWorker" in navigator) { /* installable app shell is added in a later step */ }
boot();
