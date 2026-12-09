import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm";
import { startRegistration, startAuthentication } from "https://cdn.jsdelivr.net/npm/@simplewebauthn/browser@11/+esm";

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

const isStandalone = () => window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone === true;
const installBtn = () => (isStandalone() ? "" : `<button class="btn ghost small install" data-a="install">Install app</button>`);
async function doInstall() {
  if (window.__installEvt) {
    const e = window.__installEvt; window.__installEvt = null;
    e.prompt();
    await e.userChoice.catch(() => {});
    return;
  }
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent);
  const box = document.createElement("div");
  box.id = "inst";
  box.innerHTML = `<div class="inst-card"><h3>Install Spazio Staff</h3>
    ${ios ? `<ol><li>Tap the <b>Share</b> button (the square with an arrow) at the bottom of Safari.</li><li>Scroll down and tap <b>Add to Home Screen</b>.</li><li>Tap <b>Add</b>.</li></ol><p class="muted">On an iPhone this only works in Safari.</p>`
          : `<ol><li>Tap the browser menu (the three dots).</li><li>Tap <b>Install app</b> or <b>Add to Home screen</b>.</li><li>Tap <b>Install</b>.</li></ol><p class="muted">Use Chrome on Android for the best result.</p>`}
    <button class="btn full" type="button">Got it</button></div>`;
  box.addEventListener("click", (ev) => { if (ev.target === box || ev.target.closest("button")) box.remove(); });
  document.body.appendChild(box);
}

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
async function callFn(name, body) {
  const { data, error } = await sb.functions.invoke(name, { body });
  if (error) {
    let msg = error.message;
    try { const j = await error.context.json(); if (j?.error) msg = j.error; } catch (_) {}
    throw new Error(msg);
  }
  if (data?.error) throw new Error(data.error);
  return data;
}
const callAdmin = (body) => callFn("admin-staff", body);

// ---------- phone link and check in/out ----------
function deviceLabel() {
  const ua = navigator.userAgent || "";
  const os = /iPhone/.test(ua) ? "iPhone" : /iPad/.test(ua) ? "iPad" : /Android/.test(ua) ? "Android phone" : /Windows/.test(ua) ? "Windows PC" : /Mac/.test(ua) ? "Mac" : "Phone";
  return os;
}
function getPosition() {
  return new Promise((resolve) => {
    if (!navigator.geolocation) return resolve(null);
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy }),
      () => resolve(null),
      { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 });
  });
}
const ICON = {
  today: '<svg viewBox="0 0 24 24"><rect x="3.5" y="5" width="17" height="15" rx="3"/><path d="M8 3v4M16 3v4M3.5 10h17M9 15l2 2 4-4"/></svg>',
  staff: '<svg viewBox="0 0 24 24"><circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.6-3.6 3.2-5.5 6.5-5.5s5.9 1.9 6.5 5.5M16 4.8a3.3 3.3 0 0 1 0 6.4M18 14.8c2 .6 3.2 2.3 3.5 5.2"/></svg>',
  hours: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.5 2"/></svg>',
  office: '<svg viewBox="0 0 24 24"><path d="M12 21s7-6.2 7-11.5A7 7 0 0 0 5 9.5C5 14.8 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.5"/></svg>',
  review: '<svg viewBox="0 0 24 24"><path d="M5 21V4M5 4h11l-2 4 2 4H5"/></svg>',
  report: '<svg viewBox="0 0 24 24"><path d="M6 3h9l4 4v14H6zM14 3v5h5M9 13h6M9 17h6"/></svg>',
  settings: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.9.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.9 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.9l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.9.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.9-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.9V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg>',
  touch: '<svg viewBox="0 0 24 24"><path d="M12 11v3a8 8 0 0 1-1.5 4.7M8.5 13.5c0 2.6-.6 4.6-1.8 6.3M15.5 12v1.5c0 2.3-.4 4.2-1.2 5.8M5 9.5a7 7 0 0 1 13.4-2.7M5.2 14c.2-1.2.3-2 .3-3M18.8 11.2c.2 1.4.2 2.7 0 4"/><path d="M12 8a3.5 3.5 0 0 0-3.5 3.5"/></svg>',
};
function greeting() {
  const h = Number(new Intl.DateTimeFormat("en-GB", { hour: "2-digit", hour12: false, timeZone: settings?.timezone || "Asia/Kolkata" }).format(new Date()));
  return h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening";
}
function heroHead() {
  const nice = new Intl.DateTimeFormat("en-IN", { weekday: "long", day: "numeric", month: "long", timeZone: settings?.timezone || "Asia/Kolkata" }).format(new Date());
  return `<div class="hello"><span>${greeting()}</span><h1>${esc((me.full_name || "").split(" ")[0])}</h1><p>${nice}</p></div>`;
}
function checkinCardHTML(devices, mine, myFaces = []) {
  const head = `<section class="hero">${heroHead()}`;
  if (!devices.length) {
    return `${head}<div class="card" style="margin-top:24px;text-align:left"><h3>Link your phone</h3>
      <p class="muted">Do this once. After the office approves your phone, you check in and out with your fingerprint or Face ID. Use your own phone only.</p>
      <button class="btn full" data-a="link-phone">Link this phone</button></div></section>`;
  }
  if (!devices.some((d) => d.approved)) {
    return `${head}<div class="card" style="margin-top:24px;text-align:left"><h3>Waiting for approval</h3><p class="muted">Your phone is linked. The office needs to approve it before you can check in.</p></div></section>`;
  }
  const last = mine[mine.length - 1];
  const next = last && last.kind === "in" ? "out" : "in";
  let faceCard = "";
  if (settings?.face_required && !myFaces.some((f) => f.approved)) {
    faceCard = myFaces.length
      ? `<div class="card" style="margin-top:24px;text-align:left"><h3>Face waiting for approval</h3><p class="muted">The office will check your photo and approve it. You can check in after that.</p></div>`
      : `<div class="card" style="margin-top:24px;text-align:left"><h3>Register your face</h3><p class="muted">Do this once, on your own. Look straight at the camera. The office will check the photo and approve it.</p><button class="btn full" data-a="self-face">Register my face</button></div>`;
    if (!settings.trial_mode) return `${head}${faceCard}</section>`;
  }
  const status = last ? `${last.kind === "in" ? "Checked in" : "Checked out"} at ${fmtTime(last.at)}` : "You have not checked in yet today.";
  return `${head}${faceCard}<div class="punch">
    <button class="bigbtn ${next}" data-a="punch" data-kind="${next}">${ICON.touch}<b>${next === "in" ? "Check in" : "Check out"}</b></button>
    <p class="note" id="punchMsg">${status}</p>
    <div class="field"><label class="chk"><input type="checkbox" id="fieldMode"> I am on a field visit</label>
    <div id="fieldNote" style="display:none"><input type="text" id="fieldText" placeholder="Where are you going?" maxlength="300"></div></div>
  </div></section>`;
}
const SECURE_MSG = "Phone linking needs the secure address (https). It will work as soon as the secure link is ready.";
async function doLinkPhone(btn) {
  if (!window.isSecureContext || !window.PublicKeyCredential) return toast(SECURE_MSG, true);
  btn.disabled = true;
  try {
    const opts = await callFn("checkin", { action: "reg_options" });
    const response = await startRegistration({ optionsJSON: opts });
    await callFn("checkin", { action: "reg_verify", response, label: deviceLabel() });
    toast("Phone linked. Waiting for the office to approve it.");
    renderTab();
  } catch (e) {
    toast(e.name === "NotAllowedError" ? "Cancelled. Please try again and use your fingerprint or Face ID." : e.message, true);
  } finally { btn.disabled = false; }
}
async function doPunch(btn) {
  if (!window.isSecureContext || !window.PublicKeyCredential) return toast(SECURE_MSG, true);
  btn.disabled = true;
  const msg = document.getElementById("punchMsg");
  try {
    let face = null;
    if (settings?.face_required) {
      if (msg) msg.textContent = "Opening the camera…";
      const { liveFace } = await import("./face.js?v=202612090925");
      face = await liveFace();
    }
    const field = document.getElementById("fieldMode")?.checked;
    const note = document.getElementById("fieldText")?.value || "";
    if (msg) msg.textContent = "Getting your location…";
    const pos = await getPosition();
    if (msg) msg.textContent = "Now use your fingerprint or Face ID…";
    const opts = await callFn("checkin", { action: "auth_options" });
    const response = await startAuthentication({ optionsJSON: opts });
    const r = await callFn("checkin", {
      action: "punch", response, kind: btn.dataset.kind, mode: field ? "field" : "office", note,
      lat: pos?.lat, lng: pos?.lng, accuracy: pos?.accuracy, face,
    });
    toast(`${r.kind === "in" ? "Checked in" : "Checked out"} at ${fmtTime(r.at)}${r.flag ? " (noted for the office)" : ""}`);
    renderTab();
  } catch (e) {
    toast(e.name === "NotAllowedError" ? "Cancelled. Please try again." : e.message, true);
    if (msg) msg.textContent = "Please try again.";
  } finally { btn.disabled = false; }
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
  <div class="login"><div class="wrap">
  <div class="lockup"><img src="assets/logo-word-white.png" alt="Spazio Properties"><span>STAFF</span></div>
  <form class="box" id="loginForm">
    <label for="em">Email</label><input id="em" type="email" autocomplete="username" required>
    <label for="pw">Password</label><input id="pw" type="password" autocomplete="current-password" required>
    <button class="btn full" type="submit">Sign in</button>
    <div class="err" id="loginErr">${esc(message)}</div>
  </form>
  <div style="text-align:center;margin-top:18px">${installBtn()}</div></div></div>`;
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
  if (canView()) tabs.push(["review", "Review"]);
  if (isAdmin()) tabs.push(["staff", "Staff"]);
  if (canView() && (isOwner() || me.can_download)) tabs.push(["report", "Report"]);
  if (isAdmin()) tabs.push(["settings", "Settings"]);
  app.innerHTML = `
  <header class="top"><div class="hb"><img class="hmark" src="assets/logo-mark-white.png" alt="Spazio"><span class="hstaff">STAFF</span></div><div class="hr">${installBtn()}<button data-a="signout">Sign out</button></div></header>
  <main id="view"></main>
  ${tabs.length > 1 ? `<nav class="tabs">${tabs.map(([k, l]) => `<button data-tab="${k}" class="${tab === k ? "on" : ""}">${ICON[k]}<span>${l}</span></button>`).join("")}</nav>` : ""}`;
  renderTab();
}

async function renderTab() {
  document.querySelectorAll("nav.tabs button").forEach((b) => b.classList.toggle("on", b.dataset.tab === tab));
  const v = document.getElementById("view");
  if (map) { map.remove(); map = null; }
  v.innerHTML = `<p class="muted">Loading…</p>`;
  try {
    if (tab === "today") await viewToday(v);
    else if (tab === "review") await viewReview(v);
    else if (tab === "staff") await viewStaff(v);
    else if (tab === "report") await viewReport(v);
    else if (tab === "settings") await viewSettings(v);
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
  const from = dayStart(d).toISOString();
  const to = new Date(dayStart(d).getTime() + 86400000).toISOString();

  const [{ data: myDevices }, { data: myRows }, { data: myLeaves }] = await Promise.all([
    sb.from("devices").select("*").eq("staff_id", me.id),
    sb.from("attendance").select("*").eq("staff_id", me.id).gte("at", from).lt("at", to).order("at"),
    sb.from("leave_requests").select("*").eq("staff_id", me.id).order("from_day", { ascending: false }).limit(8),
  ]);
  const { data: myFaces } = settings.face_required ? await sb.from("face_templates").select("id, approved").eq("staff_id", me.id) : { data: [] };
  const hero = checkinCardHTML(myDevices || [], myRows || [], myFaces || []);

  if (!canView()) {
    const rows = myRows || [];
    v.innerHTML = `${hero}
    <div class="sect">My day</div>
    <div class="card">${rows.length ? rows.map((r) => `<div class="log"><span>${r.kind === "in" ? "Checked in" : "Checked out"}</span><b>${fmtTime(r.at)}</b></div>`).join("") : `<p class="muted" style="margin:0">Nothing recorded yet.</p>`}</div>
    ${leaveCardHTML(myLeaves || [])}`;
    return;
  }

  const [st, at0, scheds, hol, lv] = await Promise.all([
    sb.from("staff").select("*").eq("active", true).order("full_name"),
    sb.from("attendance").select("*").gte("at", from).lt("at", to).order("at"),
    loadSchedules(),
    sb.from("holidays").select("*").eq("day", d).maybeSingle(),
    sb.from("leave_requests").select("staff_id").eq("status", "approved").lte("from_day", d).gte("to_day", d),
  ]);
  const at = { data: (at0.data || []).filter((r) => r.review_status !== "rejected") };
  const onLeave = new Set((lv.data || []).map((x) => x.staff_id));
  const people = st.data || [];
  const dow = dowOf(d);
  const nowMin = minutesOfDay(new Date().toISOString());
  let inCount = 0, lateCount = 0;

  const rows = people.map((p) => {
    const mine = (at.data || []).filter((r) => r.staff_id === p.id);
    const first = mine.find((r) => r.kind === "in");
    const last = [...mine].reverse().find((r) => r.kind === "out");
    const sc = scheduleFor(p, scheds, dow);
    let pill = `<span class="pill">Not yet</span>`;
    if (hol.data) pill = `<span class="pill">Holiday</span>`;
    else if (sc?.is_off) pill = `<span class="pill">Day off</span>`;
    else if (onLeave.has(p.id) && !first) pill = `<span class="pill">On leave</span>`;
    else if (first) {
      inCount++;
      const late = sc?.start_time && minutesOfDay(first.at) > toMin(sc.start_time) + (sc.late_after_min || 0);
      if (late) lateCount++;
      pill = late ? `<span class="pill warn">Late</span>` : `<span class="pill good">On time</span>`;
      if (mine.some((r) => r.status === "flagged")) pill += ` <span class="pill bad">Check</span>`;
    } else if (sc?.start_time && nowMin > toMin(sc.start_time) + (sc.late_after_min || 0)) pill = `<span class="pill bad">Not in</span>`;
    const initials = (p.full_name || "?").split(" ").map((w) => w[0]).slice(0, 2).join("").toUpperCase();
    const times = first ? `In ${fmtTime(first.at)}${last ? ` · Out ${fmtTime(last.at)}` : ""}` : "No check-in yet";
    return `<div class="person"><div class="avatar">${esc(initials)}</div><div class="who"><b>${esc(p.full_name)}</b><span>${times}</span></div><div>${pill}</div></div>`;
  });

  v.innerHTML = `${hero}
  <div class="stats">
    <div class="stat g"><b>${inCount}</b><span>In</span></div>
    <div class="stat w"><b>${lateCount}</b><span>Late</span></div>
    <div class="stat"><b>${people.length}</b><span>Team</span></div>
  </div>
  <div class="sect">Team today</div>
  ${people.length ? `<div class="people">${rows.join("")}</div>` : `<div class="card"><p class="muted" style="margin:0">No staff added yet. Add them in the Staff tab.</p></div>`}
  ${leaveCardHTML(myLeaves || [])}`;
}


// ---------- LEAVE ----------
function leaveCardHTML(list) {
  const nice = (d) => new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short" }).format(new Date(`${d}T12:00:00`));
  const pill = (st) => `<span class="pill ${st === "approved" ? "good" : st === "rejected" ? "bad" : "warn"}">${st === "pending" ? "Waiting" : st[0].toUpperCase() + st.slice(1)}</span>`;
  return `<div class="sect">Leave</div>
  <div class="card">
    ${list.length ? list.map((l) => `<div class="log"><div><b>${nice(l.from_day)}${l.to_day !== l.from_day ? " – " + nice(l.to_day) : ""}</b><div class="muted">${esc(l.reason || "")}</div></div><div>${pill(l.status)}${l.status === "pending" ? ` <button class="btn danger small" data-a="cancel-leave" data-id="${l.id}">Cancel</button>` : ""}</div></div>`).join("") : `<p class="muted" style="margin:0 0 8px">No leave requests.</p>`}
    <label>From</label><input type="date" id="lvFrom"><label>To</label><input type="date" id="lvTo">
    <label>Reason (optional)</label><input type="text" id="lvWhy" maxlength="200">
    <button class="btn full" data-a="send-leave">Ask for leave</button>
  </div>`;
}

// ---------- REVIEW (flags and leave requests) ----------
async function viewReview(v) {
  const [fl, lv, fc] = await Promise.all([
    sb.from("attendance").select("*, staff:staff!attendance_staff_id_fkey(full_name)").eq("status", "flagged").is("review_status", null).order("at", { ascending: false }).limit(100),
    sb.from("leave_requests").select("*, staff:staff!leave_requests_staff_id_fkey(full_name)").eq("status", "pending").order("created_at"),
    isAdmin() ? sb.from("face_templates").select("staff_id, photo, staff:staff!face_templates_staff_id_fkey(full_name)").eq("approved", false).not("photo", "is", null) : Promise.resolve({ data: [] }),
  ]);
  const newFaces = fc.data || [];
  if (fl.error) throw fl.error;
  const canEdit = isOwner() || me.can_edit;
  const when = (iso) => new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true, timeZone: settings.timezone }).format(new Date(iso));
  const nice = (d) => new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short" }).format(new Date(`${d}T12:00:00`));
  const flags = fl.data || [], leaves = lv.data || [];
  v.innerHTML = `
  <div class="hello" style="text-align:center;padding:14px 0 6px"><h1>Review</h1><p>${flags.length} to check · ${leaves.length} leave request${leaves.length === 1 ? "" : "s"}${newFaces.length ? ` · ${newFaces.length} new face${newFaces.length === 1 ? "" : "s"}` : ""}</p></div>
  ${newFaces.length ? `<div class="sect">Faces to approve</div>${newFaces.map((f) => `<div class="card"><div class="row"><div style="display:flex;gap:12px;align-items:center"><img class="selfie" src="${esc(f.photo)}" alt="Face"><div><b>${esc(f.staff?.full_name || "")}</b><div class="muted">Is this really them?</div></div></div>
    <div><button class="btn small" data-a="face-decide" data-id="${f.staff_id}" data-st="approved">Approve</button> <button class="btn danger small" data-a="face-decide" data-id="${f.staff_id}" data-st="rejected">Reject</button></div></div></div>`).join("")}` : ""}
  ${leaves.length ? `<div class="sect">Leave requests</div>${leaves.map((l) => `<div class="card"><div class="row"><div><b>${esc(l.staff?.full_name || "")}</b><div class="muted">${nice(l.from_day)}${l.to_day !== l.from_day ? " – " + nice(l.to_day) : ""}${l.reason ? " · " + esc(l.reason) : ""}</div></div>
    ${isAdmin() ? `<div><button class="btn small" data-a="leave-decide" data-id="${l.id}" data-st="approved">Approve</button> <button class="btn danger small" data-a="leave-decide" data-id="${l.id}" data-st="rejected">Reject</button></div>` : ""}</div></div>`).join("")}` : ""}
  <div class="sect">Check-ins to look at</div>
  ${flags.length ? flags.map((f) => `<div class="card flag">
    <div class="row"><div><b>${esc(f.staff?.full_name || "")}</b><div class="muted">${f.kind === "in" ? "Check in" : "Check out"} · ${when(f.at)}${f.mode === "field" ? " · Field visit" : ""}</div></div>
      ${f.selfie_path ? `<img class="selfie" data-selfie="${esc(f.selfie_path)}" alt="Selfie">` : ""}</div>
    <ul class="why">${String(f.flag_reason || "").split("; ").filter(Boolean).map((x) => `<li>${esc(x)}</li>`).join("")}</ul>
    ${f.note ? `<p class="muted">Note: ${esc(f.note)}</p>` : ""}
    ${f.face_distance != null ? `<p class="muted">Face difference: ${Number(f.face_distance).toFixed(2)} (below 0.50 is a match)</p>` : ""}
    ${canEdit ? `<div class="row" style="justify-content:flex-start;gap:8px;margin-top:8px"><button class="btn small" data-a="flag-decide" data-id="${f.id}" data-st="accepted">It is fine</button><button class="btn danger small" data-a="flag-decide" data-id="${f.id}" data-st="rejected">Not valid</button></div>` : ""}
  </div>`).join("") : `<div class="card"><p class="muted" style="margin:0">Nothing to check. All good.</p></div>`}`;
  v.querySelectorAll("img[data-selfie]").forEach(async (img) => {
    const { data } = await sb.storage.from("selfies").createSignedUrl(img.dataset.selfie, 600);
    if (data?.signedUrl) img.src = data.signedUrl;
  });
}

// ---------- SETTINGS (rules, office, hours) ----------
async function viewSettings(v) {
  v.innerHTML = `<div id="sRules"></div><div id="sOffice"></div><div id="sHours"></div>`;
  const s = settings;
  document.getElementById("sRules").innerHTML = `
  <div class="card"><h3>Check-in rules</h3>
    <label class="chk"><input type="radio" name="rmode" value="trial" ${s.trial_mode ? "checked" : ""}> <span><b>Trial</b><br><span class="muted">Problems are only marked for you to review. Nobody is stopped.</span></span></label>
    <label class="chk"><input type="radio" name="rmode" value="strict" ${s.trial_mode ? "" : "checked"}> <span><b>Strict</b><br><span class="muted">A check-in is refused if the location or face is wrong.</span></span></label>
    <label class="chk" style="margin-top:14px"><input type="checkbox" id="faceReq" ${s.face_required ? "checked" : ""}> <span><b>Live selfie and face match</b><br><span class="muted">Staff blink or turn their head, and the face is compared with the registered photo. This is what stops someone using a friend's phone, even if they know the phone passcode.</span></span></label>
    <button class="btn full" data-a="save-rules">Save rules</button>
  </div>`;
  await viewOffice(document.getElementById("sOffice"));
  await viewHours(document.getElementById("sHours"));
}

// ---------- REPORT (Excel) ----------
async function viewReport(v) {
  const now = todayStr().slice(0, 7);
  v.innerHTML = `<div class="hello" style="text-align:center;padding:14px 0 6px"><h1>Report</h1><p>Monthly attendance as an Excel file</p></div>
  <div class="card"><label>Month</label><input type="month" id="rpMonth" value="${now}" max="${now}">
    <button class="btn full" data-a="download-report">Download Excel</button>
    <p class="muted">One sheet with a summary for each person, and one with every day.</p></div>`;
}
function loadXlsx() {
  if (window.XLSX) return Promise.resolve();
  return new Promise((res, rej) => {
    const sc = document.createElement("script");
    sc.src = "https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js";
    sc.onload = res; sc.onerror = () => rej(new Error("Could not load the Excel tool. Check the internet and try again."));
    document.head.appendChild(sc);
  });
}
async function pagedAttendance(fromISO, toISO) {
  const out = [];
  for (let i = 0; ; i += 1000) {
    const { data, error } = await sb.from("attendance").select("*").gte("at", fromISO).lt("at", toISO).order("at").range(i, i + 999);
    if (error) throw error;
    out.push(...data);
    if (data.length < 1000) break;
  }
  return out;
}
async function downloadReport(month) {
  await loadXlsx();
  const [y, m] = month.split("-").map(Number);
  const first = `${month}-01`;
  const last = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
  const today = todayStr();
  const endDay = last < today ? last : today;
  const fromISO = dayStart(first).toISOString();
  const toISO = new Date(dayStart(last).getTime() + 86400000).toISOString();
  const [stf, att, scheds, hol, lv] = await Promise.all([
    sb.from("staff").select("*").order("full_name"),
    pagedAttendance(fromISO, toISO),
    loadSchedules(),
    sb.from("holidays").select("*").gte("day", first).lte("day", last),
    sb.from("leave_requests").select("*").eq("status", "approved").lte("from_day", last).gte("to_day", first),
  ]);
  const tz = settings.timezone || "Asia/Kolkata";
  const dKey = (iso) => new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(new Date(iso));
  const holidays = new Map((hol.data || []).map((h) => [h.day, h.name]));
  const good = att.filter((r) => r.review_status !== "rejected");
  const daily = [], summary = [];
  for (const p of (stf.data || []).filter((x) => x.active || good.some((r) => r.staff_id === x.id))) {
    const sum = { name: p.full_name, code: p.employee_code || "", work: 0, present: 0, late: 0, absent: 0, leave: 0, field: 0, early: 0, mins: 0 };
    for (let dt = first; dt <= endDay; dt = new Date(new Date(`${dt}T12:00:00Z`).getTime() + 86400000).toISOString().slice(0, 10)) {
      const dow = new Date(`${dt}T12:00:00Z`).getUTCDay();
      const sc = scheduleFor(p, scheds, dow);
      const rows = good.filter((r) => r.staff_id === p.id && dKey(r.at) === dt);
      const fin = rows.find((r) => r.kind === "in"), fout = [...rows].reverse().find((r) => r.kind === "out");
      const onLeave = (lv.data || []).some((l) => l.staff_id === p.id && l.from_day <= dt && l.to_day >= dt);
      const notes = [...new Set(rows.flatMap((r) => String(r.flag_reason || "").split("; ").filter(Boolean)))];
      let status;
      if (holidays.has(dt)) status = "Holiday: " + holidays.get(dt);
      else if (!sc || sc.is_off) status = fin ? "Present (day off)" : "Day off";
      else {
        sum.work++;
        if (fin) {
          const late = sc.start_time && minutesOfDay(fin.at) > toMin(sc.start_time) + (sc.late_after_min || 0);
          status = late ? "Late" : "Present"; sum.present++; if (late) sum.late++;
        } else if (onLeave) { status = "Leave"; sum.leave++; }
        else { status = "Absent"; sum.absent++; }
      }
      if (fin && rows.some((r) => r.mode === "field")) sum.field++;
      if (notes.some((n) => n.startsWith("Left early"))) sum.early++;
      let hrs = "";
      if (fin && fout) { const mm = Math.round((new Date(fout.at) - new Date(fin.at)) / 60000); sum.mins += mm; hrs = Math.round((mm / 60) * 100) / 100; }
      if (fin || status === "Absent" || status === "Leave" || status === "Late") {
        daily.push([dt, p.full_name, status, fin ? fmtTime(fin.at) : "", fout ? fmtTime(fout.at) : "", hrs, rows.some((r) => r.mode === "field") ? "Yes" : "", notes.join("; ")]);
      }
    }
    summary.push([sum.name, sum.code, sum.work, sum.present, sum.late, sum.absent, sum.leave, sum.field, sum.early, Math.round((sum.mins / 60) * 10) / 10]);
  }
  const wb = XLSX.utils.book_new();
  const ws1 = XLSX.utils.aoa_to_sheet([["Name", "Code", "Working days", "Present", "Late", "Absent", "Leave", "Field visits", "Left early", "Total hours"], ...summary]);
  ws1["!cols"] = [{ wch: 24 }, { wch: 10 }, ...Array(8).fill({ wch: 13 })];
  const ws2 = XLSX.utils.aoa_to_sheet([["Date", "Name", "Status", "In", "Out", "Hours", "Field visit", "Notes"], ...daily]);
  ws2["!cols"] = [{ wch: 12 }, { wch: 24 }, { wch: 22 }, { wch: 11 }, { wch: 11 }, { wch: 8 }, { wch: 11 }, { wch: 60 }];
  XLSX.utils.book_append_sheet(wb, ws1, "Summary");
  XLSX.utils.book_append_sheet(wb, ws2, "Daily");
  XLSX.writeFile(wb, `Spazio attendance ${month}.xlsx`);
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
  const { data: pend } = await sb.from("devices").select("staff_id").eq("approved", false);
  const waiting = new Set((pend || []).map((x) => x.staff_id));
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
      <div>${p.role !== "staff" ? `<span class="pill">${esc(p.role)}</span> ` : ""}${p.active ? "" : `<span class="pill bad">Paused</span> `}${waiting.has(p.id) ? `<span class="pill warn">Phone waiting</span> ` : ""}<span class="pill">${p.hours_mode === "custom" ? "Own hours" : "Default hours"}</span></div></div>`).join("")}
  </div></div>`;
}

async function viewPerson(v, id) {
  const [{ data: p }, scheds, { data: devs }, faceRes] = await Promise.all([
    sb.from("staff").select("*").eq("id", id).single(), loadSchedules(),
    sb.from("devices").select("*").eq("staff_id", id).order("created_at"),
    sb.from("face_templates").select("id, approved").eq("staff_id", id),
  ]);
  const faces = (faceRes.data || []).filter((f) => f.approved).length;
  const facesWaiting = (faceRes.data || []).some((f) => !f.approved);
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
  <div class="card"><h3>Phone</h3>
    ${(devs || []).length ? (devs || []).map((d) => `<div class="row" style="padding:6px 0"><div><b>${esc(d.label || "Phone")}</b><div class="muted">Linked ${esc(new Date(d.created_at).toLocaleDateString("en-IN"))} · ${d.approved ? "Approved" : "Waiting for approval"}</div></div>
      <div>${d.approved ? "" : `<button class="btn small" data-a="approve-device" data-id="${d.id}">Approve</button> `}<button class="btn danger small" data-a="remove-device" data-id="${d.id}">Remove</button></div></div>`).join("") : `<p class="muted">No phone linked yet.</p>`}
    <p class="muted">Each person can have one phone. Remove it if they change phones, then they link the new one.</p>
  </div>
  <div class="card"><h3>Face</h3>
    <p class="muted">${faces ? `Registered (${faces} photos).` : facesWaiting ? "Waiting for your approval in the Review tab." : "Not registered yet."} The person can register it on their own phone, or you can do it at the office, with the person in front of you. The camera takes five clear photos.</p>
    <button class="btn small" data-a="reg-face" data-id="${p.id}" data-name="${esc(p.full_name)}">${faces ? "Register again" : "Register face"}</button>
    ${faces ? `<button class="btn danger small" data-a="del-face" data-id="${p.id}">Remove face</button>` : ""}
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
  window.__place = place;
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
    if (a === "install") await doInstall();
    else if (a === "signout") { await sb.auth.signOut(); me = null; renderLogin(); }
    else if (a === "link-phone") await doLinkPhone(el);
    else if (a === "punch") await doPunch(el);
    else if (a === "approve-device") {
      const { error } = await sb.from("devices").update({ approved: true }).eq("id", el.dataset.id);
      if (error) throw error;
      toast("Phone approved");
      renderTab();
    } else if (a === "remove-device") {
      if (!confirm("Remove this phone? The person will need to link a phone again.")) return;
      const { error } = await sb.from("devices").delete().eq("id", el.dataset.id);
      if (error) throw error;
      toast("Phone removed");
      renderTab();
    }
    else if (a === "reg-face") {
      const { registerFace } = await import("./face.js?v=202612090925");
      const { list } = await registerFace(el.dataset.name);
      const del = await sb.from("face_templates").delete().eq("staff_id", el.dataset.id);
      if (del.error) throw del.error;
      const ins = await sb.from("face_templates").insert(list.map((d) => ({ staff_id: el.dataset.id, descriptor: d })));
      if (ins.error) throw ins.error;
      toast("Face registered");
      renderTab();
    } else if (a === "self-face") {
      const { registerFace } = await import("./face.js?v=202612090925");
      const { list, photo } = await registerFace("");
      const ins = await sb.from("face_templates").insert(list.map((d, i) => ({ staff_id: me.id, descriptor: d, approved: false, photo: i === 0 ? photo : null })));
      if (ins.error) throw ins.error;
      toast("Sent to the office for approval");
      renderTab();
    } else if (a === "face-decide") {
      const q = el.dataset.st === "approved"
        ? sb.from("face_templates").update({ approved: true }).eq("staff_id", el.dataset.id).eq("approved", false)
        : sb.from("face_templates").delete().eq("staff_id", el.dataset.id).eq("approved", false);
      const { error } = await q;
      if (error) throw error;
      toast(el.dataset.st === "approved" ? "Face approved" : "Face rejected. They can register again.");
      renderTab();
    } else if (a === "del-face") {
      if (!confirm("Remove this person's registered face?")) return;
      const { error } = await sb.from("face_templates").delete().eq("staff_id", el.dataset.id);
      if (error) throw error;
      toast("Face removed");
      renderTab();
    } else if (a === "send-leave") {
      const from = document.getElementById("lvFrom").value, to = document.getElementById("lvTo").value || from;
      if (!from) return toast("Pick the first day", true);
      if (to < from) return toast("The last day cannot be before the first day", true);
      const { error } = await sb.from("leave_requests").insert({ staff_id: me.id, from_day: from, to_day: to, reason: document.getElementById("lvWhy").value.trim() || null });
      if (error) throw error;
      toast("Leave request sent");
      renderTab();
    } else if (a === "cancel-leave") {
      const { error } = await sb.from("leave_requests").delete().eq("id", el.dataset.id);
      if (error) throw error;
      renderTab();
    } else if (a === "leave-decide") {
      const { error } = await sb.from("leave_requests").update({ status: el.dataset.st, decided_by: me.id, decided_at: new Date().toISOString() }).eq("id", el.dataset.id);
      if (error) throw error;
      toast(el.dataset.st === "approved" ? "Leave approved" : "Leave rejected");
      renderTab();
    } else if (a === "flag-decide") {
      const { error } = await sb.from("attendance").update({ review_status: el.dataset.st, reviewed_by: me.id, reviewed_at: new Date().toISOString() }).eq("id", el.dataset.id);
      if (error) throw error;
      toast(el.dataset.st === "accepted" ? "Marked as fine" : "Marked as not valid");
      renderTab();
    } else if (a === "save-rules") {
      const strict = document.querySelector('input[name="rmode"][value="strict"]').checked;
      const faceReq = document.getElementById("faceReq").checked;
      if (strict && !faceReq && !confirm("Without the face match, anyone who knows a staff member's phone passcode could check in for them. Save Strict anyway? (Cancel, then tick the face match.)")) return;
      if (strict && faceReq) {
        const [{ data: act }, { data: fc }] = await Promise.all([sb.from("staff").select("id").eq("active", true).neq("role", "owner"), sb.from("face_templates").select("staff_id")]);
        const have = new Set((fc || []).map((x) => x.staff_id));
        const miss = (act || []).filter((x) => !have.has(x.id)).length;
        if (miss && !confirm(`${miss} staff have no registered face yet. In Strict mode they will not be able to check in. Save anyway?`)) return;
      }
      const patch = { trial_mode: !strict, face_required: faceReq, updated_at: new Date().toISOString() };
      const { error } = await sb.from("settings").update(patch).eq("id", 1);
      if (error) throw error;
      settings = { ...settings, ...patch };
      toast("Rules saved");
    } else if (a === "download-report") {
      el.disabled = true;
      try { await downloadReport(document.getElementById("rpMonth").value || todayStr().slice(0, 7)); toast("Report downloaded"); }
      finally { el.disabled = false; }
    }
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
        (pos) => { window.__place(pos.coords.latitude, pos.coords.longitude); map.setView([pos.coords.latitude, pos.coords.longitude], 18); },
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
  if (e.target.id === "fieldMode") { document.getElementById("fieldNote").style.display = e.target.checked ? "block" : "none"; return; }
  const off = e.target.closest(".days .off");
  if (off) off.closest(".d").classList.toggle("off", off.checked);
});

if ("serviceWorker" in navigator) { /* installable app shell is added in a later step */ }
boot();
