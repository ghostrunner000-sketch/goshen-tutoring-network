import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signInWithRedirect,
  getRedirectResult,
  onAuthStateChanged,
  signOut
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  getFirestore,
  doc,
  getDoc,
  setDoc,
  updateDoc,
  deleteDoc,
  collection,
  query,
  where,
  onSnapshot,
  addDoc,
  arrayUnion,
  serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

const $ = (id) => document.getElementById(id);
const SCHOOL_DOMAINS = ["student.gcsny.org", "gcsny.org"];
const SUBJECTS = ["Math", "English", "Science", "Biology", "History", "Spanish", "Study skills"];
const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"];

const cfg = window.GTN_FIREBASE_CONFIG || {};
const configured =
  typeof cfg.apiKey === "string" && cfg.apiKey && !cfg.apiKey.startsWith("PASTE") &&
  typeof cfg.projectId === "string" && cfg.projectId && !cfg.projectId.startsWith("PASTE");

let app = null;
let auth = null;
let db = null;
let provider = null;
let me = null;
let tutors = [];
let requests = [];
let members = [];
let memberUnsub = null;
let dataUnsubs = [];
let dataKey = "";
let loadWatch = [];
const reqFilters = { subject: "", day: "", period: "", onlyMatch: false };

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

function esc(v) {
  return String(v == null ? "" : v).replace(/[&<>"']/g, (c) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  }[c]));
}

const per = (n) => (Number(n) === 10 ? "10th period · After school" : "Period " + n);
const isSchoolEmail = (email) => {
  const e = String(email || "").toLowerCase();
  return SCHOOL_DOMAINS.some((d) => e.endsWith("@" + d));
};
const ini = (name) => String(name || "?").split(/\s+/).map((x) => x[0]).filter(Boolean).slice(0, 2).join("").toUpperCase();
const tsSeconds = (v) => (v && typeof v.seconds === "number" ? v.seconds : 0);
const rDays = (r) => (r.days && r.days.length ? r.days : r.day ? [r.day] : []);
const rPeriods = (r) => (r.periods && r.periods.length ? r.periods : r.period ? [r.period] : []).map(Number);
const sessionTime = (r) => {
  const days = (r.days && r.days.length ? r.days : r.day ? [r.day] : []).join(", ");
  const periods = (r.periods && r.periods.length ? r.periods : r.period ? [r.period] : []).map(per).join(", ");
  return (days || "—") + " · " + (periods || "—");
};

function pillClass(status) {
  if (status === "Approved" || status === "Accepted") return "approved";
  if (status === "Pending" || status === "Waiting for tutor" || status === "Matched") return "pending";
  if (status === "Denied" || status === "Passed" || status === "Closed") return "denied";
  return "";
}

function topicFits(tutor, topic) {
  if (!topic || !topic.trim()) return true;
  const tags = tutor.topics || [];
  if (!tags.length) return true;
  const words = topic.toLowerCase().match(/[a-z]{3,}/g) || [];
  return tags.some((tag) => words.some((w) => String(tag).toLowerCase().includes(w) || w.includes(String(tag).toLowerCase())));
}

function tutorMatches(tutor, r) {
  if (!tutor.subjects || !tutor.subjects.length) return false;
  if (!tutor.subjects.includes(r.subject)) return false;
  const tDays = tutor.days || [];
  const tPeriods = (tutor.periods || []).map(Number);
  const rDays = r.days && r.days.length ? r.days : r.day ? [r.day] : [];
  const rPeriods = (r.periods && r.periods.length ? r.periods : r.period ? [r.period] : []).map(Number);
  if (!rDays.some((d) => tDays.includes(d))) return false;
  if (!rPeriods.some((p) => tPeriods.includes(p))) return false;
  return topicFits(tutor, r.topic || "");
}

const activeTutors = () => tutors.filter((t) => Array.isArray(t.subjects) && t.subjects.length && Array.isArray(t.periods) && t.periods.length);
const matchTutors = (r) => activeTutors().filter((t) => tutorMatches(t, r));

function chosen(form, name) {
  return [...form.querySelectorAll('input[name="' + name + '"]:checked')].map((x) => x.value);
}

function toast(msg) {
  const el = $("toast");
  el.textContent = msg;
  el.style.display = "block";
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { el.style.display = "none"; }, 2400);
}

function fail(err) {
  console.error(err);
  const code = err && err.code;
  if (code === "permission-denied") toast("That action isn't allowed for your account.");
  else toast((err && err.message) || "Something went wrong.");
}

function authMessage(err) {
  const code = (err && err.code) || "";
  if (code.indexOf("auth/api-key") === 0) return "The Firebase API key is invalid. Check firebase-config.js.";
  const map = {
    "auth/popup-closed-by-user": "Sign-in was cancelled.",
    "auth/cancelled-popup-request": "Sign-in was cancelled.",
    "auth/popup-blocked": "Your browser blocked the sign-in window.",
    "auth/unauthorized-domain": "This domain isn't authorised for sign-in. Add it in Firebase Auth settings.",
    "auth/operation-not-allowed": "Google sign-in is not enabled in Firebase.",
    "auth/network-request-failed": "Network error. Check your connection and try again.",
    "auth/internal-error": "Google sign-in failed. Try the full-page sign-in link."
  };
  return map[code] || (err && err.message) || "Sign-in failed. Please try again.";
}

/* ------------------------------------------------------------------ */
/* Screens + auth                                                      */
/* ------------------------------------------------------------------ */

function isLoadingScreen() {
  const el = $("loading");
  return !!el && el.classList.contains("show");
}

function stopLoadWatch() {
  loadWatch.forEach((t) => clearTimeout(t));
  loadWatch = [];
}

function startLoadWatch() {
  stopLoadWatch();
  // Friendly hint if the session check is slow.
  loadWatch.push(setTimeout(() => {
    if (!isLoadingScreen()) return;
    const note = $("loadNote");
    if (note) note.textContent = "This is taking longer than usual. Check your internet connection, then reload.";
    const btn = $("retryLoad");
    if (btn) btn.style.display = "";
  }, 5000));
  // Never stay stuck on the loading screen forever.
  loadWatch.push(setTimeout(() => {
    if (!isLoadingScreen()) return;
    $("authError").textContent = "Couldn't confirm your session. Check your internet connection and try again.";
    show("login");
  }, 15000));
}

function show(id) {
  if (id !== "loading") stopLoadWatch();
  ["login", "loading", "pending", "denied", "setup", "app"].forEach((s) => {
    const el = $(s);
    if (el) el.classList.toggle("show", s === id);
  });
}

async function doSignIn(useRedirect) {
  $("authError").textContent = "";
  try {
    if (useRedirect) { await signInWithRedirect(auth, provider); return; }
    await signInWithPopup(auth, provider);
  } catch (err) {
    if (err && (err.code === "auth/popup-blocked" || err.code === "auth/operation-not-supported-in-this-environment")) {
      try { await signInWithRedirect(auth, provider); }
      catch (e2) { $("authError").textContent = authMessage(e2); }
    } else {
      $("authError").textContent = authMessage(err);
    }
  }
}

function stopData() {
  dataUnsubs.forEach((fn) => { try { fn(); } catch (_) {} });
  dataUnsubs = [];
  dataKey = "";
}

function onSignedOut() {
  if (memberUnsub) { memberUnsub(); memberUnsub = null; }
  stopData();
  me = null;
  tutors = [];
  requests = [];
  members = [];
  reqFilters.subject = "";
  reqFilters.day = "";
  reqFilters.period = "";
  reqFilters.onlyMatch = false;
  if ($("tutorForm")) delete $("tutorForm").dataset.dirty;
  show("login");
}

async function onSignedIn(user) {
  try {
    const ref = doc(db, "members", user.uid);
    let snap = await getDoc(ref);
    if (!snap.exists()) {
      const email = user.email || "";
      await setDoc(ref, {
        email: email,
        name: user.displayName || email.split("@")[0] || "GTN member",
        role: "member",
        status: isSchoolEmail(email) ? "approved" : "pending",
        isTutor: false,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp()
      });
    } else if (isSchoolEmail(user.email) && snap.data().status === "pending") {
      // School accounts created before they were auto-approved: fix on next sign-in.
      try {
        await updateDoc(ref, { status: "approved", updatedAt: serverTimestamp() });
      } catch (_) {}
    }
    if (memberUnsub) memberUnsub();
    memberUnsub = onSnapshot(ref, (s) => {
      if (!s.exists()) return;
      me = Object.assign({ uid: user.uid }, s.data());
      route();
    }, (err) => {
      console.error(err);
      $("authError").textContent = "Could not load your account (" + (err.code || "error") + ").";
      show("login");
    });
  } catch (err) {
    console.error(err);
    $("authError").textContent = err && err.code === "permission-denied"
      ? "This account isn't allowed to sign in. Ask a GTN admin for help."
      : authMessage(err);
    show("login");
    try { await signOut(auth); } catch (_) {}
  }
}

function route() {
  if (!me) return;
  if (me.status === "approved") {
    enterApp();
  } else if (me.status === "denied") {
    stopData();
    $("deniedEmail").textContent = me.email || "";
    show("denied");
  } else {
    stopData();
    $("pendingName").textContent = me.name || "";
    $("pendingEmail").textContent = me.email || "";
    show("pending");
  }
}

function enterApp() {
  show("app");
  $("pname").textContent = me.name || "";
  $("pemail").textContent = me.email || "";
  $("role").textContent = me.role === "admin" ? "Administrator" : "GTN member";
  $("adminTab").style.display = me.role === "admin" ? "" : "none";
  $("adminLink").style.display = me.role === "admin" ? "" : "none";
  $("tutorTab").style.display = me.isTutor ? "" : "none";
  $("hello").textContent = "Hi, " + String(me.name || "").split(" ")[0];
  if (me.role !== "admin" && $("v-admin").classList.contains("active")) go("overview");
  if (!me.isTutor && $("v-profile").classList.contains("active")) go("overview");
  if (!$("student").value) {
    const parts = String(me.name || "").split(" ");
    $("student").value = parts[0] || "";
    $("lastName").value = parts.slice(1).join(" ") || "";
  }
  startData();
}

/* ------------------------------------------------------------------ */
/* Data subscriptions                                                  */
/* ------------------------------------------------------------------ */

function startData() {
  const key = me.role + "|" + (me.isTutor ? "1" : "0") + "|" + me.uid;
  if (key === dataKey && dataUnsubs.length) { renderAll(); return; }
  stopData();
  dataKey = key;

  dataUnsubs.push(onSnapshot(collection(db, "tutors"), (s) => {
    tutors = s.docs.map((d) => Object.assign({ id: d.id }, d.data()));
    renderAll();
  }, (err) => { console.error("tutors", err); }));

  const reqQuery = (me.role === "admin" || me.isTutor)
    ? collection(db, "requests")
    : query(collection(db, "requests"), where("studentUid", "==", me.uid));
  dataUnsubs.push(onSnapshot(reqQuery, (s) => {
    requests = s.docs.map((d) => Object.assign({ id: d.id }, d.data()));
    requests.sort((a, b) => tsSeconds(b.createdAt) - tsSeconds(a.createdAt));
    renderAll();
  }, (err) => { console.error("requests", err); }));

  if (me.role === "admin") {
    dataUnsubs.push(onSnapshot(collection(db, "members"), (s) => {
      members = s.docs.map((d) => Object.assign({ id: d.id }, d.data()));
      members.sort((a, b) => {
        const rank = (m) => (m.status === "pending" ? 0 : m.status === "approved" ? 1 : 2);
        return rank(a) - rank(b) || String(a.name || "").localeCompare(String(b.name || ""));
      });
      renderAll();
    }, (err) => { console.error("members", err); }));
  } else {
    members = [];
  }
}

/* ------------------------------------------------------------------ */
/* Rendering                                                           */
/* ------------------------------------------------------------------ */

function renderAll() {
  if (!me || me.status !== "approved") return;
  renderTutors();
  renderOverview();
  renderRequests();
  renderProfile();
  renderAdmin();
}

function renderOverview() {
  const mine = requests.filter((r) => r.studentUid === me.uid);
  $("quickTutors").textContent = activeTutors().length + " tutors available";
  $("quickRequests").textContent = mine.length ? mine.length + " request(s)" : "No requests yet";

  const act = $("activity");
  if (mine.length) {
    const r = mine[0];
    act.innerHTML = '<div class="activity"><b>' + esc(r.subject) + " · " + esc(sessionTime(r)) + "</b><p>" +
      '<span class="pill ' + pillClass(r.status) + '">' + esc(r.status) + "</span>" +
      (r.assignedTutorName ? " · " + esc(r.assignedTutorName) : "") + "</p></div>";
  } else {
    act.innerHTML = '<div class="activity"><b>No recent tutoring activity</b><p>Find a tutor whenever you need one.</p></div>';
  }

  const profile = tutors.find((t) => t.id === me.uid);
  const ev = requests.filter((r) =>
    r.status === "Accepted" &&
    (me.role === "admin" || r.studentUid === me.uid || (profile && r.assignedTutorUid === me.uid))
  );
  $("events").innerHTML = ev.length
    ? ev.map((r) => {
        const who = me.role === "admin"
          ? esc(r.studentName) + " with " + esc(r.assignedTutorName || "a tutor")
          : (profile && r.assignedTutorUid === me.uid)
            ? "Tutor session with " + esc(r.studentName)
            : "Session with " + esc(r.assignedTutorName || "a tutor");
        return '<div class="event"><b>' + esc(sessionTime(r)) + " — " + esc(r.subject) + "</b><span>" + who + "</span></div>";
      }).join("")
    : '<div class="activity">No sessions confirmed yet.</div>';
}

function renderTutors() {
  const q = $("search").value.trim().toLowerCase();
  const subject = $("fs").value;
  const period = Number($("fp").value);
  const list = activeTutors().filter((t) =>
    (!q || (t.name + " " + t.subjects.join(" ")).toLowerCase().includes(q)) &&
    (!subject || t.subjects.includes(subject)) &&
    (!period || (t.periods || []).map(Number).includes(period))
  );
  $("tutors").innerHTML = list.length
    ? list.map((t) =>
        '<div class="tutor"><div class="initials">' + esc(ini(t.name)) + "</div><div><b>" + esc(t.name) +
        "</b><span>Grade " + esc(t.grade) + " · " + esc(t.subjects.join(", ")) + "</span>" +
        '<span class="free">' + esc((t.days || []).join(", ")) + " · " +
        esc((t.periods || []).map(per).join(" · ")) + "</span></div></div>"
      ).join("")
    : '<div class="empty">No tutors found for those filters.</div>';
}

function requestCard(r) {
  return '<div class="req"><b>' + esc(r.subject) + " · " + esc(sessionTime(r)) +
    '</b> <span class="pill ' + pillClass(r.status) + '">' + esc(r.status) + "</span><p>Topic: " +
    esc(r.topic || "General help") + (r.assignedTutorName ? " · Tutor: " + esc(r.assignedTutorName) : "") + "</p>" +
    (r.status !== "Closed" ? '<button class="btn light small" data-close="' + esc(r.id) + '">Close request</button>' : "") +
    "</div>";
}

function filterOption(value, label, active) {
  return '<option value="' + esc(value) + '"' + (active ? " selected" : "") + ">" + esc(label) + "</option>";
}

function tutorRequestCard(r, profile) {
  const isMine = r.assignedTutorUid === me.uid;
  const helps = profile && tutorMatches(profile, r);
  const canAct = r.status === "Waiting for tutor" || (r.status === "Matched" && isMine);
  let extra = "";
  if (r.status === "Matched" && !isMine && r.assignedTutorName) extra = " · Assigned to " + esc(r.assignedTutorName);
  if (r.status === "Accepted") extra = " · Accepted by " + esc(r.assignedTutorName || "a tutor");
  return '<div class="req"><b>' + esc(r.studentName) + " · Grade " + esc(r.grade) + "</b>" +
    "<p>" + esc(r.subject) + " · " + esc(r.topic || "General help") + " · " + esc(sessionTime(r)) + extra + "</p>" +
    '<span class="pill ' + pillClass(r.status) + '">' + esc(r.status) + "</span> " +
    (helps ? '<span class="pill approved">Matches your availability</span> ' : "") +
    (canAct
      ? '<button class="btn small green" data-accept="' + esc(r.id) + '">Accept</button> ' +
        '<button class="btn light small" data-pass="' + esc(r.id) + '">Pass</button>'
      : "") +
    "</div>";
}

function renderRequests() {
  if (!me) return;
  const mine = requests.filter((r) => r.studentUid === me.uid);
  let out = '<div class="panel"><h2>My requests</h2>' +
    (mine.length ? mine.map(requestCard).join("") : '<p class="sub">No tutoring requests yet.</p>') + "</div>";

  if (me.isTutor) {
    const profile = tutors.find((t) => t.id === me.uid);
    if (!profile) {
      out += '<div class="panel"><h2>All tutoring requests</h2>' +
        '<p class="sub">Your tutor listing has not been set up yet. Ask an admin to add your subjects and availability.</p></div>';
    } else {
      const subjectOpts = filterOption("", "All subjects", !reqFilters.subject) +
        SUBJECTS.map((s) => filterOption(s, s, reqFilters.subject === s)).join("");
      const dayOpts = filterOption("", "Any day", !reqFilters.day) +
        DAYS.map((d) => filterOption(d, d, reqFilters.day === d)).join("");
      const periodOpts = filterOption("", "Any period", !reqFilters.period) +
        [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((p) => filterOption(String(p), per(p), reqFilters.period === String(p))).join("");

      const others = requests.filter((r) => r.studentUid !== me.uid && !(r.passedBy || []).includes(me.uid));
      const open = others.filter((r) => r.status === "Waiting for tutor" || r.status === "Matched" || r.status === "Accepted");
      const filtered = open.filter((r) => {
        if (reqFilters.subject && r.subject !== reqFilters.subject) return false;
        if (reqFilters.day && !rDays(r).includes(reqFilters.day)) return false;
        if (reqFilters.period && !rPeriods(r).includes(Number(reqFilters.period))) return false;
        if (reqFilters.onlyMatch &&
            !(tutorMatches(profile, r) &&
              (r.status === "Waiting for tutor" || (r.status === "Matched" && r.assignedTutorUid === me.uid)))) return false;
        return true;
      });
      filtered.sort((a, b) => {
        const am = tutorMatches(profile, a) ? 0 : 1;
        const bm = tutorMatches(profile, b) ? 0 : 1;
        return am - bm || tsSeconds(b.createdAt) - tsSeconds(a.createdAt);
      });
      const matches = filtered.filter((r) => tutorMatches(profile, r)).length;
      const active = reqFilters.subject || reqFilters.day || reqFilters.period || reqFilters.onlyMatch;
      const summary = reqFilters.onlyMatch
        ? filtered.length + " matching request" + (filtered.length === 1 ? "" : "s")
        : filtered.length + " open request" + (filtered.length === 1 ? "" : "s") +
          (matches ? " · " + matches + " match your availability" : "");

      out += '<div class="panel"><h2>All tutoring requests</h2>' +
        '<p class="sub">Every open request is visible to all tutors. Filter the list to find students you can help.</p>' +
        '<div class="filters" style="flex-wrap:wrap">' +
          '<select data-rf="subject" aria-label="Filter by subject">' + subjectOpts + "</select>" +
          '<select data-rf="day" aria-label="Filter by day">' + dayOpts + "</select>" +
          '<select data-rf="period" aria-label="Filter by period">' + periodOpts + "</select>" +
          '<label class="check"><input type="checkbox" data-rf="onlyMatch"' + (reqFilters.onlyMatch ? " checked" : "") + "> Only my matches</label>" +
          (active ? '<button class="btn light small" data-clear-filters type="button">Clear filters</button>' : "") +
        "</div>" +
        '<p class="sub">' + summary + "</p>" +
        (filtered.length
          ? filtered.map((r) => tutorRequestCard(r, profile)).join("")
          : '<p class="sub">' + (others.length ? "No requests match those filters." : "No open requests from other students right now.") + "</p>") +
        "</div>";
    }
  }

  $("myRequests").innerHTML = out;
}

function fillChecks(el, name, values, selected, label) {
  el.innerHTML = values.map((v) =>
    '<label><input type="checkbox" name="' + name + '" value="' + esc(String(v)) + '"' +
    (selected.map(String).includes(String(v)) ? " checked" : "") + "> " +
    esc(label ? label(v) : v) + "</label>"
  ).join("");
}

function renderProfile() {
  if (!me || !me.isTutor) return;
  const profile = tutors.find((t) => t.id === me.uid);
  const form = $("tutorForm");
  const missing = $("profileMissing");
  if (!profile) {
    form.style.display = "none";
    missing.style.display = "block";
    return;
  }
  form.style.display = "";
  missing.style.display = "none";
  if (form.dataset.dirty === "1" || form.contains(document.activeElement)) return;
  $("tgrade").value = String(profile.grade || 9);
  $("ttopics").value = (profile.topics || []).join(", ");
  fillChecks($("tsubjects"), "subjects", SUBJECTS, profile.subjects || []);
  fillChecks($("tdays"), "days", DAYS, profile.days || []);
  fillChecks($("tperiods"), "periods", [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], profile.periods || [],
    (p) => (p === 10 ? "10th" : "P" + p));
}

function renderAdmin() {
  if (me.role !== "admin") return;

  $("openCount").textContent = requests.filter((r) => r.status === "Waiting for tutor").length;
  $("pendingCount").textContent = members.filter((m) => m.status === "pending").length;
  $("tutorCount").textContent = activeTutors().length;
  $("userCount").textContent = members.filter((m) => m.status === "approved").length;

  $("adminRequests").innerHTML = requests.length ? requests.map((r) => {
    const eligible = matchTutors(r);
    if (r.assignedTutorUid && !eligible.some((t) => t.id === r.assignedTutorUid)) {
      const cur = tutors.find((t) => t.id === r.assignedTutorUid);
      if (cur) eligible.push(cur);
    }
    const tutorOptions = ['<option value="">Unassigned</option>'].concat(
      eligible.map((t) => '<option value="' + esc(t.id) + '"' + (r.assignedTutorUid === t.id ? " selected" : "") + ">" + esc(t.name) + "</option>")
    ).join("");
    const statusOptions = ["Waiting for tutor", "Matched", "Accepted", "Passed", "Closed"].map((s) =>
      '<option' + (r.status === s ? " selected" : "") + ">" + s + "</option>"
    ).join("");
    return "<tr><td>" + esc(r.studentName) + "</td><td>" + esc(r.grade) + "</td><td>" +
      esc(r.subject) + " / " + esc(r.topic || "—") + "<br>Matches: " + eligible.length + "</td><td>" +
      esc(sessionTime(r)) + '</td><td><select data-assign="' + esc(r.id) + '">' + tutorOptions + "</select></td>" +
      '<td><select data-status="' + esc(r.id) + '">' + statusOptions + "</select></td></tr>";
  }).join("") : '<tr><td colspan="6">No requests yet.</td></tr>';

  $("adminTutors").innerHTML = tutors.length ? tutors.map((t) =>
    "<tr><td>" + esc(t.name) + "</td>" +
    '<td><input data-grade="' + esc(t.id) + '" value="' + esc(t.grade) + '" style="max-width:70px"></td>' +
    '<td><input data-sub="' + esc(t.id) + '" value="' + esc((t.subjects || []).join(", ")) + '"></td>' +
    '<td><input data-days="' + esc(t.id) + '" value="' + esc((t.days || []).join(", ")) + '"></td>' +
    '<td><input data-periods="' + esc(t.id) + '" value="' + esc((t.periods || []).join(", ")) + '"></td>' +
    '<td><button class="btn small" data-save="' + esc(t.id) + '">Save</button></td></tr>'
  ).join("") : '<tr><td colspan="6">No tutors yet. Approve a member, then set them as a tutor.</td></tr>';

  $("memberRows").innerHTML = members.map((m) => {
    const self = m.id === me.uid;
    const status = m.status === "approved" ? "Approved" : m.status === "denied" ? "Denied" : "Pending";
    const roleSelect = '<select data-role="' + esc(m.id) + '"' + (self ? " disabled" : "") + ">" +
      '<option value="member"' + (m.role !== "admin" ? " selected" : "") + ">Member</option>" +
      '<option value="admin"' + (m.role === "admin" ? " selected" : "") + ">Admin</option></select>";
    const tutorSelect = '<select data-tutor="' + esc(m.id) + '">' +
      '<option value="no"' + (!m.isTutor ? " selected" : "") + ">Member</option>" +
      '<option value="yes"' + (m.isTutor ? " selected" : "") + ">Tutor</option></select>";
    const actions =
      (m.status !== "approved" ? '<button class="btn small green" data-approve="' + esc(m.id) + '">Approve</button> ' : "") +
      (m.status !== "denied" && m.role !== "admin" ? '<button class="btn small ghost" data-deny="' + esc(m.id) + '">Deny</button> ' : "") +
      '<button class="btn light small" data-remove="' + esc(m.id) + '"' + (self || m.role === "admin" ? " disabled" : "") + ">Remove</button>";
    return "<tr><td>" + esc(m.name) + "<br>" + esc(m.email) + '</td><td><span class="pill ' + pillClass(status) + '">' +
      status + "</span></td><td>" + roleSelect + "</td><td>" + tutorSelect + "</td><td>" + actions + "</td></tr>";
  }).join("");
}

/* ------------------------------------------------------------------ */
/* Actions                                                             */
/* ------------------------------------------------------------------ */

async function submitRequest(e) {
  e.preventDefault();
  const form = $("studentForm");
  const first = $("student").value.trim();
  const last = $("lastName").value.trim();
  const grade = $("grade").value;
  const subject = $("subject").value;
  const topic = $("topic").value.trim();
  const days = chosen(form, "days");
  const periods = chosen(form, "periods").map(Number);
  const m = $("match");

  if (!first || !last || !grade || !subject) {
    m.style.display = "block"; m.className = "match no";
    m.innerHTML = "<b>Fill in your name, grade, and subject.</b>";
    return;
  }
  if (!days.length || !periods.length) {
    m.style.display = "block"; m.className = "match no";
    m.innerHTML = "<b>Choose at least one day and one period.</b>";
    return;
  }
  try {
    await addDoc(collection(db, "requests"), {
      studentUid: me.uid,
      studentName: first + " " + last,
      grade: grade,
      subject: subject,
      topic: topic,
      days: days,
      periods: periods,
      status: "Waiting for tutor",
      assignedTutorUid: "",
      assignedTutorName: "",
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    });
    const eligible = matchTutors({ subject: subject, topic: topic, days: days, periods: periods });
    m.style.display = "block"; m.className = "match";
    m.innerHTML = "<b>Request sent to the GTN admins</b><p>" +
      (eligible.length ? eligible.length + " tutor(s) match your subject and times." : "No tutor matches those times yet.") +
      " Every tutor can see open requests, so someone can still pick it up.</p>";
    toast("Request submitted.");
    form.reset();
    const parts = String(me.name || "").split(" ");
    $("student").value = parts[0] || "";
    $("lastName").value = parts.slice(1).join(" ") || "";
  } catch (err) {
    fail(err);
  }
}

async function saveTutorProfile(e) {
  e.preventDefault();
  const form = $("tutorForm");
  const msg = $("tutorMsg");
  const grade = Number($("tgrade").value);
  const subjects = chosen(form, "subjects");
  const days = chosen(form, "days");
  const periods = chosen(form, "periods").map(Number);
  const topics = $("ttopics").value.split(",").map((s) => s.trim()).filter(Boolean).slice(0, 12);

  if (!subjects.length || !days.length || !periods.length) {
    msg.style.display = "block"; msg.className = "match no";
    msg.innerHTML = "<b>Pick at least one subject, one day, and one period.</b>";
    return;
  }
  try {
    await updateDoc(doc(db, "tutors", me.uid), {
      grade: grade,
      subjects: subjects,
      days: days,
      periods: periods,
      topics: topics,
      updatedAt: serverTimestamp()
    });
    delete form.dataset.dirty;
    renderProfile();
    msg.style.display = "block"; msg.className = "match";
    msg.innerHTML = "<b>Saved.</b><p>Students and admins now see these subjects and times.</p>";
    toast("Tutor profile saved.");
  } catch (err) {
    if (err && err.code === "permission-denied") {
      msg.style.display = "block"; msg.className = "match no";
      msg.innerHTML = "<b>Could not save.</b><p>Firestore is still using the old rules. Publish the latest firestore.rules in the Firebase console.</p>";
    } else {
      fail(err);
    }
  }
}

async function acceptRequest(id) {
  const profile = tutors.find((t) => t.id === me.uid);
  if (!profile) { toast("Your tutor listing isn't set up yet."); return; }
  try {
    await updateDoc(doc(db, "requests", id), {
      status: "Accepted",
      assignedTutorUid: me.uid,
      assignedTutorName: profile.name,
      updatedAt: serverTimestamp()
    });
    toast("Request accepted.");
  } catch (err) {
    if (err && err.code === "permission-denied") toast("That request was already taken or changed.");
    else fail(err);
  }
}

async function passRequest(id) {
  try {
    await updateDoc(doc(db, "requests", id), {
      status: "Waiting for tutor",
      assignedTutorUid: "",
      assignedTutorName: "",
      passedBy: arrayUnion(me.uid),
      updatedAt: serverTimestamp()
    });
    toast("Request passed to another tutor.");
  } catch (err) { fail(err); }
}

async function closeRequest(id) {
  try {
    await updateDoc(doc(db, "requests", id), {
      status: "Closed",
      updatedAt: serverTimestamp()
    });
    toast("Request closed.");
  } catch (err) { fail(err); }
}

async function onAdminChange(e) {
  const t = e.target;
  try {
    if (t.dataset.status) {
      await updateDoc(doc(db, "requests", t.dataset.status), { status: t.value, updatedAt: serverTimestamp() });
      toast("Request updated.");
    } else if (t.dataset.assign) {
      const id = t.dataset.assign;
      const uid = t.value;
      const tutor = tutors.find((x) => x.id === uid);
      const r = requests.find((x) => x.id === id);
      const patch = {
        assignedTutorUid: uid,
        assignedTutorName: tutor ? tutor.name : "",
        passedBy: [],
        updatedAt: serverTimestamp()
      };
      if (!uid) patch.status = "Waiting for tutor";
      else if (r && r.status !== "Accepted") patch.status = "Matched";
      await updateDoc(doc(db, "requests", id), patch);
      toast(uid ? "Tutor assigned." : "Tutor unassigned.");
    } else if (t.dataset.role !== undefined) {
      const uid = t.dataset.role;
      if (uid === me.uid && t.value !== "admin") {
        toast("You can't remove your own admin access.");
        renderAll();
        return;
      }
      await updateDoc(doc(db, "members", uid), { role: t.value, updatedAt: serverTimestamp() });
      toast("Account access changed.");
    } else if (t.dataset.tutor !== undefined) {
      await setTutor(t.dataset.tutor, t.value === "yes");
    }
  } catch (err) { fail(err); }
}

async function onAdminClick(e) {
  const t = e.target;
  if (t.dataset.save !== undefined) { await saveTutor(t.dataset.save); return; }
  if (t.dataset.approve) { await setMemberStatus(t.dataset.approve, "approved"); return; }
  if (t.dataset.deny) { await setMemberStatus(t.dataset.deny, "denied"); return; }
  if (t.dataset.remove) { await removeMember(t.dataset.remove); return; }
}

async function setMemberStatus(uid, status) {
  try {
    await updateDoc(doc(db, "members", uid), { status: status, updatedAt: serverTimestamp() });
    toast(status === "approved" ? "Account approved." : "Account denied.");
  } catch (err) { fail(err); }
}

async function setTutor(uid, yes) {
  const m = members.find((x) => x.id === uid);
  if (!m) return;
  try {
    if (yes) {
      const ref = doc(db, "tutors", uid);
      const snap = await getDoc(ref);
      if (!snap.exists()) {
        await setDoc(ref, {
          name: m.name || "",
          grade: 9,
          subjects: [],
          days: DAYS.slice(),
          periods: [],
          topics: []
        });
      }
      await updateDoc(doc(db, "members", uid), { isTutor: true, updatedAt: serverTimestamp() });
      toast("Tutor listing enabled. Add their subjects and availability below.");
    } else {
      await updateDoc(doc(db, "members", uid), { isTutor: false, updatedAt: serverTimestamp() });
      const ref = doc(db, "tutors", uid);
      const snap = await getDoc(ref);
      if (snap.exists()) await deleteDoc(ref);
      toast("Tutor listing removed.");
    }
  } catch (err) { fail(err); }
}

async function saveTutor(uid) {
  try {
    const rawSub = document.querySelector('[data-sub="' + uid + '"]').value;
    const rawDays = document.querySelector('[data-days="' + uid + '"]').value;
    const rawPeriods = document.querySelector('[data-periods="' + uid + '"]').value;
    const rawGrade = document.querySelector('[data-grade="' + uid + '"]').value.trim();
    const grade = Number(rawGrade);
    if (!Number.isInteger(grade) || grade < 9 || grade > 12) { toast("Grade must be 9, 10, 11, or 12."); return; }
    const subjects = rawSub.split(",").map((s) => s.trim()).filter(Boolean)
      .map((s) => SUBJECTS.find((x) => x.toLowerCase() === s.toLowerCase()) || s);
    const days = rawDays.split(",").map((s) => s.trim()).filter(Boolean)
      .map((s) => DAYS.find((d) => d.toLowerCase() === s.toLowerCase())).filter(Boolean);
    const periods = rawPeriods.split(",").map((s) => Number(s.trim()))
      .filter((n) => Number.isInteger(n) && n >= 1 && n <= 10);
    await updateDoc(doc(db, "tutors", uid), {
      grade: grade,
      subjects: subjects,
      days: days,
      periods: periods,
      updatedAt: serverTimestamp()
    });
    toast("Tutor availability saved.");
  } catch (err) { fail(err); }
}

async function removeMember(uid) {
  if (uid === me.uid) return;
  if (!confirm("Remove this member and their tutor listing?")) return;
  try {
    const tref = doc(db, "tutors", uid);
    const tsnap = await getDoc(tref);
    if (tsnap.exists()) await deleteDoc(tref);
    await deleteDoc(doc(db, "members", uid));
    toast("Member removed.");
  } catch (err) { fail(err); }
}

function go(view) {
  if (view === "admin" && me.role !== "admin") return;
  if (view === "profile" && !me.isTutor) return;
  if (view !== "profile" && $("tutorForm")) delete $("tutorForm").dataset.dirty;
  document.querySelectorAll(".view").forEach((x) => x.classList.toggle("active", x.id === "v-" + view));
  document.querySelectorAll(".tab").forEach((x) => x.classList.toggle("active", x.dataset.view === view));
  window.scrollTo(0, 0);
}

/* ------------------------------------------------------------------ */
/* Boot                                                                */
/* ------------------------------------------------------------------ */

function bindStaticEvents() {
  $("google").addEventListener("click", () => doSignIn(false));
  $("redirectBtn").addEventListener("click", () => doSignIn(true));
  $("retryLoad").addEventListener("click", () => location.reload());
  $("pendingSignout").addEventListener("click", () => { $("authError").textContent = ""; signOut(auth); });
  $("deniedSignout").addEventListener("click", () => { $("authError").textContent = ""; signOut(auth); });
  $("logout").addEventListener("click", () => { $("authError").textContent = ""; signOut(auth); });
  document.querySelectorAll(".tab").forEach((b) => b.addEventListener("click", () => go(b.dataset.view)));
  document.querySelectorAll("[data-goto]").forEach((b) => b.addEventListener("click", () => go(b.dataset.goto)));
  ["search", "fs", "fp"].forEach((id) => $(id).addEventListener(id === "search" ? "input" : "change", renderTutors));
  $("studentForm").addEventListener("submit", submitRequest);
  $("tutorForm").addEventListener("submit", saveTutorProfile);
  $("tutorForm").addEventListener("input", () => { $("tutorForm").dataset.dirty = "1"; });
  $("myRequests").addEventListener("click", (e) => {
    if (e.target.closest("[data-clear-filters]")) {
      reqFilters.subject = "";
      reqFilters.day = "";
      reqFilters.period = "";
      reqFilters.onlyMatch = false;
      renderRequests();
      return;
    }
    const btn = e.target.closest("[data-accept],[data-pass],[data-close]");
    if (!btn) return;
    if (btn.dataset.accept) acceptRequest(btn.dataset.accept);
    if (btn.dataset.pass) passRequest(btn.dataset.pass);
    if (btn.dataset.close) closeRequest(btn.dataset.close);
  });
  $("myRequests").addEventListener("change", (e) => {
    const ctrl = e.target.closest("[data-rf]");
    if (!ctrl) return;
    const key = ctrl.dataset.rf;
    reqFilters[key] = key === "onlyMatch" ? !!ctrl.checked : ctrl.value;
    renderRequests();
  });
  $("v-admin").addEventListener("change", onAdminChange);
  $("v-admin").addEventListener("click", onAdminClick);
}

function init() {
  window.GTN_APP_READY = true;
  if (!configured) {
    show("setup");
    return;
  }
  startLoadWatch();
  app = initializeApp(cfg);
  auth = getAuth(app);
  db = getFirestore(app);
  provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: "select_account" });

  bindStaticEvents();

  getRedirectResult(auth).catch((err) => {
    $("authError").textContent = authMessage(err);
  });

  onAuthStateChanged(auth, (user) => {
    if (!user) onSignedOut();
    else onSignedIn(user);
  });
}

init();
