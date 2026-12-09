import { initializeApp } from "https://www.gstatic.com/firebasejs/11.0.2/firebase-app.js";
import {
  getFirestore, collection, doc, addDoc, setDoc, updateDoc, deleteDoc, getDoc, getDocs,
  Timestamp, writeBatch, query, where, orderBy, limit, serverTimestamp, connectFirestoreEmulator,
} from "https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js";
import { analyzeImage, loadModels, plateKey, plateArabicTokens } from "./detector.js";
import { RULES, MIN, parkedMinutes, amountFor, priceOf, money, duration } from "./billing.js";

const CONFIG = window.APP_CONFIG || {};
const $ = id => document.getElementById(id);

const firebaseConfig = await (await fetch("/__/firebase/init.json")).json();
const app = initializeApp(firebaseConfig);
const db = getFirestore(app);

const LOCAL = location.hostname === "localhost" || location.hostname === "127.0.0.1";
if (LOCAL) {
  connectFirestoreEmulator(db, "127.0.0.1", 8080);
}

function plateCell(plate) {
  const td = cell(plate, "plate");
  const tokens = plateArabicTokens(plate);
  if (tokens.length) {
    const div = document.createElement("div");
    div.dir = "ltr";
    div.style.unicodeBidi = "bidi-override";
    div.textContent = tokens.join(" ");
    td.appendChild(div);
  }
  return td;
}

function cell(text, cls) {
  const td = document.createElement("td");
  td.textContent = text == null || text === "" ? "-" : text;
  if (cls) td.className = cls;
  return td;
}

function badge(yes, yesText, noText) {
  const td = document.createElement("td");
  const span = document.createElement("span");
  span.className = "badge " + (yes ? "yes" : "no");
  span.textContent = yes ? yesText : noText;
  td.appendChild(span);
  return td;
}

const timeFormat = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Riyadh", year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", hour12: false,
});

const clockFormat = new Intl.DateTimeFormat("ar-SA-u-nu-latn", {
  timeZone: "Asia/Riyadh", hour: "numeric", minute: "2-digit", hour12: true,
});
const formatClock = date => clockFormat.format(date);

function formatTime(date) {
  return date ? timeFormat.format(date).replace(",", "") : "";
}

const tabs = [...document.querySelectorAll('[role="tab"]')];

function selectTab(tab, focus = false) {
  for (const t of tabs) {
    const on = t === tab;
    t.setAttribute("aria-selected", on);
    t.tabIndex = on ? 0 : -1;
    $(t.dataset.tab).hidden = !on;
  }
  if (focus) tab.focus();
  if (tab.dataset.tab === "tab-people") loadPeopleTab();
  if (tab.dataset.tab === "tab-parking") loadParkingTab().catch(err => console.error(err));
}

tabs.forEach((tab, i) => {
  tab.addEventListener("click", () => selectTab(tab));
  tab.addEventListener("keydown", e => {

    const step = { ArrowLeft: 1, ArrowRight: -1 }[e.key];
    if (step) {
      e.preventDefault();
      selectTab(tabs[(i + step + tabs.length) % tabs.length], true);
    } else if (e.key === "Home" || e.key === "End") {
      e.preventDefault();
      selectTab(e.key === "Home" ? tabs[0] : tabs[tabs.length - 1], true);
    }
  });
});

const WRONG_TEXT = { two_slots: "على موقفين", on_line: "على الخط" };

async function findOwner(key) {
  if (!key) return null;
  const vehicle = await getDoc(doc(db, "vehicles", key));
  if (vehicle.exists()) {
    const v = vehicle.data();
    const user = await getDoc(doc(db, "users", v.owner_uid));
    const u = user.exists() ? user.data() : {};
    return { kind: "driver", uid: v.owner_uid, name: u.name || u.email || "سائق", email: u.email || "", plate: v.plate };
  }
  const snap = await getDocs(query(collection(db, "people"), where("plate_key", "==", key), limit(1)));
  return snap.empty ? null : { kind: "person", id: snap.docs[0].id, ...snap.docs[0].data() };
}

async function activeSession(key) {
  const snap = await getDocs(query(collection(db, "sessions"),
    where("plate_key", "==", key), where("status", "==", "active"), limit(1)));
  return snap.empty ? null : { id: snap.docs[0].id, ...snap.docs[0].data() };
}

const hasOwner = s => !!(s.person_id || s.owner_uid);

async function mail(type, sessionId, violationId = null) {
  if (!CONFIG.mailUrl) return false;
  try {
    const res = await fetch(CONFIG.mailUrl, {
      method: "POST",

      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify({ key: CONFIG.mailKey, type, session_id: sessionId, violation_id: violationId }),
    });
    return (await res.json()).ok === true;
  } catch {
    return false;
  }
}

async function notify(session, type, title, body, time) {
  if (!session.owner_uid) return;
  await addDoc(collection(db, "notifications"), {
    owner_uid: session.owner_uid, type, title, body,
    session_id: session.id, time: Timestamp.fromDate(time), read: false,
  });
}

function tell(session, type, title, body, time, violationId = null) {
  if (!hasOwner(session)) return Promise.resolve();
  mail(type, session.id, violationId);
  return notify(session, type, title, body, time);
}

async function warningsThisMonth(key, time) {
  const monthStart = new Date(time.getFullYear(), time.getMonth(), 1);
  const snap = await getDocs(query(collection(db, "warnings"), where("plate_key", "==", key)));
  return snap.docs.filter(d => d.data().time?.toDate() >= monthStart).length;
}

const REASON_LONG = {
  two_slots: "السيارة واقفة على موقفين", on_line: "السيارة واقفة على الخط",
  repeat: "تكرار الوقوف الغلط", overtime: "انتهى وقت الوقوف بدون تمديد",
};

async function addViolation(session, reason, time, photo) {
  const ref = await addDoc(collection(db, "violations"), {
    session_id: session.id, plate: session.plate, plate_key: session.plate_key,
    person_id: session.person_id || null, owner_uid: session.owner_uid || null,
    reason, slot: session.slot ?? null, lot_id: session.lot_id || null,
    time: Timestamp.fromDate(time), status: "active", photo: photo || null,
  });
  await tell(session, "violation", "تم تسجيل مخالفة", REASON_LONG[reason] || "", time, ref.id);
  return ref.id;
}

function evidencePhoto(canvas) {
  const w = Math.min(640, canvas.width);
  const c = document.createElement("canvas");
  c.width = w;
  c.height = Math.round(canvas.height * (w / canvas.width));
  c.getContext("2d").drawImage(canvas, 0, 0, c.width, c.height);
  return c.toDataURL("image/jpeg", 0.6);
}

async function checkParking(p, session, time, photo) {
  const ref = doc(db, "sessions", session.id);
  if (!p.wrong) {
    if (session.wrong_since) await updateDoc(ref, { wrong_since: null, wrong_reason: null, wrong_violation: false });
    return null;
  }
  if (!session.wrong_since) {
    const repeat = (await warningsThisMonth(session.plate_key, time)) >= RULES.warningsPerMonth;
    await updateDoc(ref, { wrong_since: Timestamp.fromDate(time), wrong_reason: p.wrong, wrong_violation: repeat });
    if (repeat) {
      await addViolation({ ...session, slot: p.slot }, "repeat", time, photo);
      return "violation";
    }
    await addDoc(collection(db, "warnings"), {
      session_id: session.id, plate: session.plate, plate_key: session.plate_key,
      person_id: session.person_id || null, owner_uid: session.owner_uid || null,
      reason: p.wrong, slot: p.slot ?? null, time: Timestamp.fromDate(time),
    });
    await tell(session, "warning", "تنبيه: وقوفك غير صحيح",
      `${REASON_LONG[p.wrong]}. عدّل وقوفك خلال ${RULES.fixMin} دقائق وإلا تنسجل مخالفة.`, time);
    return "warning";
  }
  const since = session.wrong_since.toDate();
  if (!session.wrong_violation && time - since >= RULES.fixMin * MIN) {
    await updateDoc(ref, { wrong_violation: true });
    await addViolation({ ...session, slot: p.slot }, p.wrong, time, photo);
    return "violation";
  }
  return session.wrong_violation ? "violation" : "warning";
}

async function checkTime(session, time, photo) {
  const end = session.end.toDate();
  const ref = doc(db, "sessions", session.id);
  if (!session.reminder_sent && (session.extensions || 0) < RULES.maxExtensions &&
      time >= new Date(end - RULES.reminderMin * MIN) && time < end) {
    await updateDoc(ref, { reminder_sent: true });
    await tell(session, "reminder", "وقتك قرب يخلص",
      `ينتهي وقتك الساعة ${formatClock(end)}. تقدر تمدد ساعة من التطبيق أو من الإيميل.`, time);
  }
  if (!session.overtime && time >= new Date(+end + RULES.graceMin * MIN)) {
    await updateDoc(ref, { overtime: true });
    await addViolation(session, "overtime", time, photo);
    return "overtime";
  }
  return null;
}

async function closeSession(session, time) {
  const start = session.start.toDate();
  const minutes = parkedMinutes(start, time);
  const amount = amountFor(start, time, priceOf(session));
  const ref = doc(db, "sessions", session.id);
  const closing = { status: "closed", closed_at: Timestamp.fromDate(time), minutes, amount };

  let paid = amount === 0;
  if (!paid && session.owner_uid) {
    const userRef = doc(db, "users", session.owner_uid);
    const user = await getDoc(userRef);
    const balance = user.exists() ? user.data().balance || 0 : 0;
    if (balance >= amount) {
      const batch = writeBatch(db);
      batch.update(userRef, { balance: balance - amount });
      batch.set(doc(collection(db, "users", session.owner_uid, "wallet")), {
        type: "payment", amount: -amount, session_id: session.id, plate: session.plate,
        time: Timestamp.fromDate(time), by: "auto",
      });
      batch.update(ref, { ...closing, paid: true, paid_at: Timestamp.fromDate(time) });
      await batch.commit();
      paid = true;
    }
  }
  if (!paid || amount === 0) await updateDoc(ref, { ...closing, paid, paid_at: paid ? Timestamp.fromDate(time) : null });

  const total = amount ? money.format(amount) : "مجاني";
  await tell(session, "ended", "تم إنهاء وقوفك",
    `المدة ${duration(minutes)}. المبلغ ${total}` +
    (amount && paid ? "، وانخصم من محفظتك." : amount ? "، وما يكفي رصيد المحفظة. ادفعها من الفواتير." : "."), time);
  return { minutes, amount, paid };
}

async function updateLot(lotId, summary, time) {
  if (!lotId || !summary.total_slots) return;
  await updateDoc(doc(db, "lots", lotId), {
    total: summary.total_slots, free: summary.empty, updated_at: Timestamp.fromDate(time),
  });
}

function editDistance(a, b) {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const keep = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = keep;
    }
  }
  return row[b.length];
}

async function processSnapshot(result, time, simulated, lotId = null) {
  const photo = evidencePhoto(result.annotated);
  const seen = new Set();

  let price = RULES.pricePerHour;
  if (lotId) {
    const lot = await getDoc(doc(db, "lots", lotId));
    if (lot.exists()) price = priceOf(lot.data());
  }

  const activeHere = (await getDocs(query(collection(db, "sessions"), where("status", "==", "active"))))
    .docs.map(d => ({ id: d.id, ...d.data() })).filter(s => (s.lot_id || null) === lotId);

  for (const p of result.plates) {
    p.person = null;
    p.action = null;
    if (!p.plate_key || p.plate_key.length < 3) continue;

    let owner = await findOwner(p.plate_key);
    let session = await activeSession(p.plate_key);
    if (!session && !owner) {
      session = activeHere.find(s => !seen.has(s.id) && s.plate_key && editDistance(s.plate_key, p.plate_key) <= 1 &&
        (p.slot == null || s.slot == null || s.slot === p.slot)) || null;
      if (session) {
        p.plate = session.plate;
        p.plate_key = session.plate_key;
        owner = await findOwner(p.plate_key);
      }
    }
    if (!session && !owner && p.valid_format === false) continue;
    p.person = owner;

    if (!session) {
      const data = {
        plate: owner?.plate || p.plate, plate_key: p.plate_key,
        person_id: owner?.kind === "person" ? owner.id : null,
        owner_uid: owner?.kind === "driver" ? owner.uid : null,
        registered: !!owner, slot: p.slot ?? null, lot_id: lotId, price,
        start: Timestamp.fromDate(time),
        end: Timestamp.fromDate(new Date(+time + RULES.allowedHours * 60 * MIN)),
        last_seen: Timestamp.fromDate(time), extensions: 0, status: "active",
        wrong_since: null, wrong_reason: null, wrong_violation: false,
        reminder_sent: false, overtime: false, simulated, closed_at: null,
      };
      const ref = await addDoc(collection(db, "sessions"), data);
      session = { id: ref.id, ...data };
      await tell(session, "start", "بدأ احتساب وقت الوقوف",
        `أول ${RULES.freeMinutes} دقيقة مجانية، وبعدها ${money.format(price)} للساعة. أقصى مدة حتى ${formatClock(data.end.toDate())}.`, time);
      p.action = "start";
    } else {
      await updateDoc(doc(db, "sessions", session.id), { last_seen: Timestamp.fromDate(time), slot: p.slot ?? session.slot ?? null });
      p.action = "ongoing";
    }
    seen.add(session.id);

    const parking = await checkParking(p, session, time, photo);
    if (parking) p.action = parking;

    session = { id: session.id, ...(await getDoc(doc(db, "sessions", session.id))).data() };
    if (await checkTime(session, time, photo)) p.action = "overtime";
    p.session = session;
  }

  const active = await getDocs(query(collection(db, "sessions"), where("status", "==", "active")));
  for (const d of active.docs) {
    if (seen.has(d.id)) continue;
    const session = { id: d.id, ...d.data() };
    if ((session.lot_id || null) !== lotId) continue;
    const slot = session.slot && result.slots.find(s => s.id === session.slot);
    if (slot && slot.status === "empty" && time >= session.start.toDate()) {
      await closeSession(session, time);
    } else {
      await checkTime(session, time, photo);
    }
  }
  await updateLot(lotId, result.summary, time);
}

const fileInput = $("file");
const analyzeBtn = $("analyze");
const msg = $("msg");
const progress = $("progress");

fileInput.addEventListener("change", () => {
  const file = fileInput.files[0];
  if (!file) return;
  $("preview").src = URL.createObjectURL(file);
  $("preview").classList.remove("hidden");
  $("upload-text").textContent = file.name;
  analyzeBtn.disabled = false;
  $("results").classList.add("hidden");
  msg.textContent = "";
});

analyzeBtn.addEventListener("click", async () => {
  if (!fileInput.files[0]) return;
  analyzeBtn.disabled = true;
  progress.hidden = false;
  msg.className = "msg";
  const say = text => (msg.textContent = text);
  try {
    const img = $("preview");
    await img.decode();
    const result = await analyzeImage(img, say);
    const picked = $("snap-time").value;
    const time = picked ? new Date(picked) : new Date();
    say("تطبيق المعيار وإرسال الإيميلات...");
    await processSnapshot(result, time, !!picked, $("lot").value || null);
    showResults(result);
    say("");
  } catch (err) {
    console.error(err);
    msg.className = "msg error";
    say("⚠ صار خطأ: " + err.message);
  } finally {
    progress.hidden = true;
    analyzeBtn.disabled = false;
  }
});

function showResults(data) {
  const s = data.summary;
  $("total").textContent = s.total_slots;
  $("occupied").textContent = s.occupied;
  $("empty").textContent = s.empty;
  $("cars").textContent = s.cars_detected;
  $("result-img").src = data.annotated.toDataURL("image/jpeg", 0.85);

  const tbody = $("plates");
  tbody.innerHTML = "";
  const ACTION = {
    start: ["بدأ الوقت", "yes"], ongoing: ["مستمر", "no"], warning: ["إنذار", "warn"],
    violation: ["مخالفة", "bad"], overtime: ["مخالفة تأخير", "bad"],
  };
  data.plates.forEach(p => {
    const tr = document.createElement("tr");
    tr.appendChild(cell(p.car));
    tr.appendChild(plateCell(p.plate));
    tr.appendChild(cell(p.slot));
    tr.appendChild(p.slot == null && !p.wrong ? cell("-")
      : p.wrong ? statusCell(WRONG_TEXT[p.wrong], "warn") : statusCell("صحيح", "yes"));
    tr.appendChild(p.person ? cell(p.person.name) : badge(false, "", "غير مسجل"));
    tr.appendChild(p.action ? statusCell(...ACTION[p.action]) : cell("-"));
    tbody.appendChild(tr);
  });
  $("no-plates").classList.toggle("hidden", data.plates.length > 0);

  const matches = $("matches");
  matches.innerHTML = "";
  const lines = data.plates.filter(p => p.action).map(p => {
    const who = p.person ? p.person.name : "سيارة غير مسجلة";
    const end = p.session ? formatTime(toDate(p.session.end)) : "";
    return {
      start: `⁦${p.plate}⁩ (${who}): بدأ الوقت، وينتهي ${end}.`,
      ongoing: `⁦${p.plate}⁩ (${who}): واقف من قبل، وينتهي وقته ${end}.`,
      warning: `⁦${p.plate}⁩ (${who}): وقوف غلط (${WRONG_TEXT[p.wrong] || ""})، انرسل له إنذار.`,
      violation: `⁦${p.plate}⁩ (${who}): انسجلت عليه مخالفة وقوف غلط.`,
      overtime: `⁦${p.plate}⁩ (${who}): انتهى وقته بدون تمديد، وانسجلت عليه مخالفة.`,
    }[p.action];
  });
  lines.forEach(text => {
    const div = document.createElement("div");
    div.className = "match";
    div.textContent = text;
    matches.appendChild(div);
  });

  $("results").classList.remove("hidden");
  $("results").scrollIntoView({ behavior: "smooth" });
}

const FIELDS = ["name", "plate", "phone", "email"];
const personForm = $("person-form");
const formMsg = $("form-msg");
let editingId = null;
let people = [];

function setFormMsg(text, cls = "") {
  formMsg.className = "msg " + cls;
  formMsg.textContent = text;
}

function resetForm() {
  editingId = null;
  personForm.reset();
  $("form-title").textContent = "إضافة شخص";
  $("save").textContent = "حفظ";
  $("cancel-edit").classList.add("hidden");
}

function startEdit(person) {
  editingId = person.id;
  FIELDS.forEach(f => (personForm.elements[f].value = person[f] || ""));
  $("form-title").textContent = "تعديل بيانات " + person.name;
  $("save").textContent = "حفظ التعديل";
  $("cancel-edit").classList.remove("hidden");
  setFormMsg("");
  personForm.scrollIntoView({ behavior: "smooth" });
}

$("cancel-edit").addEventListener("click", () => { resetForm(); setFormMsg(""); });

function cleanPerson(form) {
  const p = Object.fromEntries(FIELDS.map(f => [f, String(form.get(f) || "").trim()]));
  p.plate = p.plate.toUpperCase().replace(/\s+/g, " ");
  p.plate_key = plateKey(p.plate);
  return p;
}

personForm.addEventListener("submit", async e => {
  e.preventDefault();
  const person = cleanPerson(new FormData(personForm));
  if (!person.plate_key) return setFormMsg("⚠ رقم اللوحة مطلوب", "error");
  if (people.some(p => p.plate_key === person.plate_key && p.id !== editingId)) {
    return setFormMsg("⚠ هذه اللوحة مسجلة لشخص آخر", "error");
  }

  $("save").disabled = true;
  setFormMsg("جاري الحفظ...");
  try {
    person.updated_at = serverTimestamp();
    if (editingId) {
      await updateDoc(doc(db, "people", editingId), person);
    } else {
      person.created_at = serverTimestamp();
      await addDoc(collection(db, "people"), person);
    }
    resetForm();
    setFormMsg("✓ تم الحفظ", "ok");
    loadPeople();
  } catch (err) {
    setFormMsg("⚠ صار خطأ: " + err.message, "error");
  } finally {
    $("save").disabled = false;
  }
});

const confirmDialog = $("confirm-delete");

function askDelete(person) {
  $("confirm-text").textContent = `راح ينحذف ${person.name} من قاعدة البيانات.`;
  confirmDialog.returnValue = "";
  confirmDialog.onclose = () => {
    const choice = confirmDialog.returnValue;
    confirmDialog.returnValue = "";
    if (choice === "delete") deletePerson(person);
  };
  confirmDialog.showModal();
}

async function deletePerson(person) {
  try {
    await deleteDoc(doc(db, "people", person.id));
    if (editingId === person.id) resetForm();
    loadPeople();
  } catch (err) {
    setFormMsg("⚠ صار خطأ: " + err.message, "error");
  }
}

async function loadPeople() {
  try {
    const snap = await getDocs(query(collection(db, "people"), orderBy("name")));
    people = snap.docs.map(d => ({ id: d.id, ...d.data() }));
  } catch (err) {
    setFormMsg("⚠ ما قدرت أجيب البيانات: " + err.message, "error");
    return;
  }
  const tbody = $("people");
  tbody.innerHTML = "";
  people.forEach(p => {
    const tr = document.createElement("tr");
    tr.appendChild(cell(p.name));
    tr.appendChild(plateCell(p.plate));
    tr.appendChild(cell(p.phone, "ltr"));
    tr.appendChild(cell(p.email, "ltr"));
    const actions = document.createElement("td");
    const edit = document.createElement("button");
    edit.type = "button";
    edit.className = "small";
    edit.textContent = "تعديل";
    edit.onclick = () => startEdit(p);
    const del = document.createElement("button");
    del.type = "button";
    del.className = "small danger";
    del.textContent = "حذف";
    del.onclick = () => askDelete(p);
    actions.append(edit, del);
    tr.appendChild(actions);
    tbody.appendChild(tr);
  });
  $("no-people").classList.toggle("hidden", people.length > 0);
}

const REASON_TEXT = {
  two_slots: "على موقفين", on_line: "على الخط",
  repeat: "تكرار الوقوف الغلط", overtime: "انتهى الوقت",
};

function actionCell(text, onClick, danger = false) {
  const td = document.createElement("td");
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "small" + (danger ? " danger" : "");
  btn.textContent = text;
  btn.addEventListener("click", onClick);
  td.appendChild(btn);
  return td;
}

function statusCell(text, kind) {
  const td = document.createElement("td");
  const span = document.createElement("span");
  span.className = "badge " + kind;
  span.textContent = text;
  td.appendChild(span);
  return td;
}

function fill(tbodyId, emptyId, rows) {
  $(tbodyId).replaceChildren(...rows);
  $(emptyId).classList.toggle("hidden", rows.length > 0);
}

const toDate = t => (t && t.toDate ? t.toDate() : null);

async function loadParkingTab() {
  let names = {}, drivers = {};
  try {
    (await getDocs(collection(db, "people"))).forEach(d => (names[d.id] = d.data().name));
    (await getDocs(collection(db, "users"))).forEach(d => (drivers[d.id] = d.data().name || d.data().email));
  } catch {}
  const who = x => (x.owner_uid && drivers[x.owner_uid]) ? cell(drivers[x.owner_uid] + " (التطبيق)")
    : (x.person_id && names[x.person_id]) ? cell(names[x.person_id]) : badge(false, "", "غير مسجل");

  const sessions = (await getDocs(query(collection(db, "sessions"), orderBy("start", "desc"), limit(100))))
    .docs.map(d => ({ id: d.id, ...d.data() }));

  fill("active-sessions", "no-active", sessions.filter(x => x.status === "active").map(x => {
    const tr = document.createElement("tr");
    tr.append(cell(x.plate, "plate"), who(x), cell(x.slot), cell(formatTime(toDate(x.start)), "ltr"),
      cell(formatTime(toDate(x.end)), "ltr"), cell(`${x.extensions || 0} من ${RULES.maxExtensions}`));
    if (x.overtime) tr.append(statusCell("متأخر", "bad"));
    else if (x.wrong_since) tr.append(statusCell("وقوف غلط", "warn"));
    else tr.append(statusCell("نظامي", "yes"));
    tr.append(actionCell("إنهاء", async () => {
      await closeSession(x, new Date());
      loadParkingTab();
    }));
    return tr;
  }));

  fill("history", "no-history", sessions.filter(x => x.status === "closed").slice(0, 50).map(x => {
    const tr = document.createElement("tr");
    const mins = x.minutes ?? (toDate(x.closed_at) && toDate(x.start) ? parkedMinutes(toDate(x.start), toDate(x.closed_at)) : null);
    tr.append(cell(x.plate, "plate"), who(x), cell(x.slot), cell(formatTime(toDate(x.start)), "ltr"),
      cell(formatTime(toDate(x.closed_at)), "ltr"), cell(mins == null ? "" : duration(mins)),
      cell(x.amount ? money.format(x.amount) : "مجاني"),
      !x.amount ? cell("-") : x.paid ? statusCell("مدفوعة", "yes") : statusCell("غير مدفوعة", "warn"));
    return tr;
  }));

  const violations = (await getDocs(query(collection(db, "violations"), orderBy("time", "desc"), limit(50))))
    .docs.map(d => ({ id: d.id, ...d.data() }));
  fill("violations", "no-violations", violations.map(v => {
    const tr = document.createElement("tr");
    if (v.status === "cancelled") tr.className = "cancelled";
    const photo = document.createElement("td");
    if (v.photo) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "thumb-btn";
      btn.setAttribute("aria-label", "عرض صورة المخالفة");
      const img = document.createElement("img");
      img.className = "thumb";
      img.src = v.photo;
      img.alt = "";
      btn.appendChild(img);
      btn.addEventListener("click", () => {
        $("photo-full").src = v.photo;
        $("photo-dialog").showModal();
      });
      photo.appendChild(btn);
    } else photo.textContent = "-";
    tr.append(cell(formatTime(toDate(v.time)), "ltr"), cell(v.plate, "plate"), who(v),
      cell(REASON_TEXT[v.reason] || v.reason), cell(v.slot), photo);
    if (v.status === "cancelled") {
      tr.append(statusCell("ملغاة", "no"), cell(""));
    } else {
      tr.append(statusCell("قائمة", "bad"), actionCell("إلغاء", async () => {
        await updateDoc(doc(db, "violations", v.id), {
          status: "cancelled", cancelled_by: "", cancelled_at: serverTimestamp(),
        });
        loadParkingTab();
      }, true));
    }
    return tr;
  }));

  const warnings = (await getDocs(query(collection(db, "warnings"), orderBy("time", "desc"), limit(50))))
    .docs.map(d => d.data());
  fill("warnings", "no-warnings", warnings.map(w => {
    const tr = document.createElement("tr");
    tr.append(cell(formatTime(toDate(w.time)), "ltr"), cell(w.plate, "plate"), who(w),
      cell(REASON_TEXT[w.reason] || w.reason), cell(w.slot));
    return tr;
  }));
}

function loadPeopleTab() {
  loadPeople();
  loadAdmins();
  loadLots();
}

async function loadLots() {
  let lots = [];
  try {
    lots = (await getDocs(query(collection(db, "lots"), orderBy("name")))).docs.map(d => ({ id: d.id, ...d.data() }));
  } catch {
    return;
  }
  const select = $("lot");
  const chosen = select.value;
  select.replaceChildren(new Option("بدون تحديد", ""), ...lots.map(l => new Option(l.name, l.id)));
  select.value = lots.some(l => l.id === chosen) ? chosen : (lots[0]?.id || "");

  fill("lots", "no-lots", lots.map(l => {
    const tr = document.createElement("tr");
    tr.append(cell(l.name), priceCell(l), cell(l.total), cell(l.free ?? "-"), cell(formatTime(toDate(l.updated_at)), "ltr"),
      actionCell("حذف", async () => {
        await deleteDoc(doc(db, "lots", l.id));
        loadLots();
      }, true));
    return tr;
  }));
}

function priceCell(lot) {
  const td = document.createElement("td");
  const form = document.createElement("form");
  form.className = "price-edit";
  const input = document.createElement("input");
  Object.assign(input, { type: "number", min: 0, max: 1000, step: "0.5", required: true, value: priceOf(lot) });
  input.setAttribute("aria-label", "سعر الساعة في " + lot.name);
  input.inputMode = "decimal";
  const save = document.createElement("button");
  save.type = "submit";
  save.className = "btn btn-small";
  save.textContent = "حفظ";
  form.append(input, save);
  form.addEventListener("submit", async e => {
    e.preventDefault();
    const price = Number(input.value);
    if (!(price >= 0 && price <= 1000)) return;
    save.disabled = true;
    try {
      await updateDoc(doc(db, "lots", lot.id), { price });
      save.textContent = "✓";
    } catch {
      save.textContent = "⚠";
    }
    setTimeout(() => { save.textContent = "حفظ"; save.disabled = false; }, 1500);
  });
  td.append(form);
  return td;
}

$("lot-form").addEventListener("submit", async e => {
  e.preventDefault();
  const form = new FormData(e.target);
  const [lat, lng] = String(form.get("coords")).split(",").map(x => Number(x.trim()));
  const lotMsg = $("lot-msg");
  if (!(Math.abs(lat) <= 90 && Math.abs(lng) <= 180)) {
    lotMsg.className = "msg error";
    lotMsg.textContent = "⚠ الإحداثيات غير صحيحة";
    return;
  }
  const price = Number(form.get("price"));
  if (!(price >= 0 && price <= 1000)) {
    lotMsg.className = "msg error";
    lotMsg.textContent = "⚠ سعر الساعة غير صحيح";
    return;
  }
  try {
    await addDoc(collection(db, "lots"), {
      name: String(form.get("name")).trim(), lat, lng, price,
      total: Number(form.get("total")), free: Number(form.get("total")), updated_at: serverTimestamp(),
    });
    lotMsg.className = "msg ok";
    lotMsg.textContent = "✓ تمت إضافة الموقف";
    e.target.reset();
    loadLots();
  } catch {
    lotMsg.className = "msg error";
    lotMsg.textContent = "⚠ ما قدرنا نضيف الموقف";
  }
});

async function loadAdmins() {
  const list = $("admins");
  try {
    const snap = await getDocs(collection(db, "admin_emails"));
    list.replaceChildren(...snap.docs.map(d => {
      const li = document.createElement("li");
      const email = document.createElement("bdi");
      email.className = "ltr";
      email.textContent = d.id;
      li.appendChild(email);
      if (d.id !== ("").toLowerCase()) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "small danger";
        btn.textContent = "إزالة";
        btn.addEventListener("click", async () => {
          await deleteDoc(doc(db, "admin_emails", d.id));
          loadAdmins();
        });
        li.appendChild(btn);
      }
      return li;
    }));
  } catch {
    list.replaceChildren();
  }
}

$("admin-form").addEventListener("submit", async e => {
  e.preventDefault();
  const msg = $("admin-msg");
  const email = new FormData(e.target).get("email").trim().toLowerCase();
  try {
    await setDoc(doc(db, "admin_emails", email), {
      email, added_by: "", added_at: serverTimestamp(),
    });
    msg.className = "msg ok";
    msg.textContent = "✓ تمت إضافة " + email;
    e.target.reset();
    loadAdmins();
  } catch {
    msg.className = "msg error";
    msg.textContent = "⚠ ما قدرنا نضيف المشرف";
  }
});

if (LOCAL) window.__test = { processSnapshot, loadParkingTab, loadLots };

$("tabs").hidden = false;
loadLots();
selectTab(tabs.find(t => t.getAttribute("aria-selected") === "true") || tabs[0]);
loadModels().catch(() => {});
