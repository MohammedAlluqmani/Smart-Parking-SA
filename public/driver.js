import { initializeApp } from "https://www.gstatic.com/firebasejs/11.0.2/firebase-app.js";
import { getAuth, onAuthStateChanged, signInAnonymously, connectAuthEmulator } from "https://www.gstatic.com/firebasejs/11.0.2/firebase-auth.js";
import {
  getFirestore, collection, doc, getDoc, setDoc, updateDoc, deleteDoc, onSnapshot, query, where, orderBy, limit,
  writeBatch, Timestamp, serverTimestamp, increment, connectFirestoreEmulator,
} from "https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js";
import { RULES, MIN, parkedMinutes, amountFor, priceOf, money, duration } from "./billing.js";

const $ = id => document.getElementById(id);

const app = initializeApp(await (await fetch("/__/firebase/init.json")).json());
const auth = getAuth(app);
const db = getFirestore(app);
const LOCAL = location.hostname === "localhost" || location.hostname === "127.0.0.1";
if (LOCAL) {
  connectAuthEmulator(auth, "http://127.0.0.1:9099", { disableWarnings: true });
  connectFirestoreEmulator(db, "127.0.0.1", 8080);
}

function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const c of children.flat()) if (c != null && c !== false) el.append(c.nodeType ? c : String(c));
  return el;
}

function icon(name, cls = "i") {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("class", cls);
  svg.setAttribute("aria-hidden", "true");
  const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
  use.setAttribute("href", "#i-" + name);
  svg.append(use);
  return svg;
}

const TZ = "Asia/Riyadh";
const clock = new Intl.DateTimeFormat("ar-SA-u-nu-latn", { timeZone: TZ, hour: "numeric", minute: "2-digit", hour12: true });
const dayTime = new Intl.DateTimeFormat("ar-SA-u-nu-latn", {
  timeZone: TZ, weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true,
});
const toDate = t => (t?.toDate ? t.toDate() : t ? new Date(t) : null);
const fmtClock = t => (t ? clock.format(toDate(t)) : "-");
const fmtDay = t => (t ? dayTime.format(toDate(t)) : "-");
const fmtMoney = n => money.format(n || 0);

function ago(t) {
  const m = Math.round((Date.now() - toDate(t)) / MIN);
  if (m < 1) return "الحين";
  if (m < 60) return `قبل ${m} دقيقة`;
  if (m < 1440) return `قبل ${Math.round(m / 60)} ساعة`;
  return fmtDay(t);
}

function hms(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const p = n => String(n).padStart(2, "0");
  return `${p(Math.floor(s / 3600))}:${p(Math.floor(s / 60) % 60)}:${p(s % 60)}`;
}

let toastTimer;
function toast(text) {
  const t = $("toast");
  t.textContent = text;
  t.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("show"), 3500);
}

const AR_TO_EN = {
  "ا": "A", "أ": "A", "إ": "A", "آ": "A", "ب": "B", "ح": "J", "د": "D", "ر": "R", "س": "S", "ص": "X",
  "ط": "T", "ع": "E", "ق": "G", "ك": "K", "ل": "L", "م": "Z", "ن": "N", "ه": "H", "ة": "H", "و": "U",
  "ى": "V", "ي": "V",
};
const EN_TO_AR = { A: "ا", B: "ب", J: "ح", D: "د", R: "ر", S: "س", X: "ص", T: "ط", E: "ع", G: "ق", K: "ك",
  L: "ل", Z: "م", N: "ن", H: "هـ", U: "و", V: "ى" };
const AR_DIGITS = "٠١٢٣٤٥٦٧٨٩";

function normLetters(text) {
  let out = "";
  let arabic = false;
  for (const ch of String(text || "").toUpperCase()) {
    if (AR_TO_EN[ch]) { out += AR_TO_EN[ch]; arabic = true; }
    else if (EN_TO_AR[ch]) out += ch;
  }
  if (arabic) out = [...out].reverse().join("");
  return out.slice(0, 3);
}
function normDigits(text) {
  return String(text || "").replace(/[٠-٩]/g, d => AR_DIGITS.indexOf(d)).replace(/\D/g, "").slice(0, 4);
}

function splitPlate(plate) {
  const s = String(plate || "").toUpperCase();
  return { digits: (s.match(/\d+/g) || []).join(""), letters: (s.match(/[A-Z]+/g) || []).join("") };
}

function plateEl(plate) {
  const { digits, letters } = splitPlate(plate);

  const toAr = d => [...d].map(x => AR_DIGITS[+x]).join("");
  return h("span", { class: "plate", role: "img", "aria-label": "لوحة " + plate },
    h("span", { class: "d ar top-row" }, toAr(digits)),
    h("span", { class: "ar top-row" }, [...letters].reverse().map(l => EN_TO_AR[l] || l).join(" ")),
    h("span", { class: "d" }, digits),
    h("span", {}, letters));
}

const CAR_TYPES = {
  private: "خصوصي", temporary: "مؤقت", transport: "نقل", taxi: "أجرة", diplomatic: "دبلوماسي", motorcycle: "دراجة نارية",
};
const REASONS = {
  two_slots: "الوقوف على موقفين", on_line: "الوقوف على الخط", repeat: "تكرار الوقوف الغلط", overtime: "تجاوز وقت الوقوف",
};
const WRONG = { two_slots: "سيارتك واقفة على موقفين", on_line: "سيارتك واقفة على الخط" };

const state = {
  user: null, profile: null, sessions: [], vehicles: [], lots: [], notes: [], violations: [], txs: [],
  billFilter: "all", firstNotes: true,
};
let unsubs = [];

function listen(ref, onData) {
  unsubs.push(onSnapshot(ref, onData, err => console.error(err)));
}

function startListening(uid) {
  const mine = name => query(collection(db, name), where("owner_uid", "==", uid));
  listen(doc(db, "users", uid), d => {
    state.profile = d.data() || null;
    renderProfile();
  });
  listen(mine("sessions"), snap => {
    state.sessions = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    renderNow();
    renderBills();
  });
  listen(mine("vehicles"), snap => {
    state.vehicles = snap.docs.map(d => ({ id: d.id, ...d.data() }))
      .sort((a, b) => (toDate(a.created_at) || 0) - (toDate(b.created_at) || 0));
    renderCars();
    renderNow();
  });
  listen(mine("violations"), snap => {
    state.violations = snap.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => toDate(b.time) - toDate(a.time));
    renderBills();
  });
  listen(mine("notifications"), snap => {
    const before = new Set(state.notes.map(n => n.id));
    state.notes = snap.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => toDate(b.time) - toDate(a.time));
    if (!state.firstNotes) {
      const fresh = state.notes.find(n => !before.has(n.id) && !n.read);
      if (fresh) toast(fresh.title + ": " + fresh.body);
    }
    state.firstNotes = false;
    renderNotes();
  });
  listen(query(collection(db, "users", uid, "wallet"), orderBy("time", "desc"), limit(30)), snap => {
    state.txs = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    renderTxs();
  });
  listen(collection(db, "lots"), snap => {
    state.lots = snap.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => a.name.localeCompare(b.name, "ar"));
    renderLots();
    renderNow();
  });
}

function stopListening() {
  unsubs.forEach(u => u());
  unsubs = [];
  Object.assign(state, { profile: null, sessions: [], vehicles: [], lots: [], notes: [], violations: [], txs: [], firstNotes: true });
}

async function ensureProfile(user) {
  const ref = doc(db, "users", user.uid);
  const snap = await getDoc(ref);
  if (snap.exists()) return;
  await setDoc(ref, {
    name: "سائق",
    email: "", phone: "", balance: 0, created_at: serverTimestamp(),
  });
}

onAuthStateChanged(auth, async user => {
  stopListening();
  state.user = user;
  $("boot").hidden = true;
  if (!user) {
    try {
      await signInAnonymously(auth);
    } catch (err) {
      console.error(err);
      $("boot").hidden = false;
      $("boot").textContent = "⚠ ما قدرنا نفتح التطبيق، حدّث الصفحة وحاول مرة ثانية";
    }
    return;
  }
  try {
    await ensureProfile(user);
  } catch (err) {
    console.error(err);
  }
  $("shell").hidden = false;
  startListening(user.uid);
  route();
});

const VIEWS = ["map", "now", "cars", "bills", "more"];

function route() {
  if (!state.user) return;
  let name = location.hash.slice(1);
  if (!VIEWS.includes(name)) name = "now";
  for (const v of VIEWS) $("v-" + v).hidden = v !== name;
  document.querySelectorAll(".bottom a").forEach(a =>
    a.getAttribute("href") === "#" + name ? a.setAttribute("aria-current", "page") : a.removeAttribute("aria-current"));
  $("view-title").textContent = $("v-" + name).dataset.title;
  document.title = $("v-" + name).dataset.title + " - مواقف ذكية";
  if (name === "map") showMap();
  window.scrollTo(0, 0);
}
window.addEventListener("hashchange", route);

function openDialog(id) {
  const d = $(id);
  if (!d.open) d.showModal();
}
document.querySelectorAll("dialog").forEach(d => {
  d.addEventListener("click", e => {
    if (e.target.closest("[data-close]")) d.close();
    else if (e.target === d) d.close();
  });
});
document.querySelectorAll("[data-open]").forEach(b => b.addEventListener("click", () => {
  openDialog(b.dataset.open);
  if (b.dataset.open === "dlg-notes") markNotesRead();
}));
$("bell").addEventListener("click", () => {
  openDialog("dlg-notes");
  markNotesRead();
});

let confirmHandler = null;
function confirmAction(title, text, onYes, yesText = "نعم") {
  $("confirm-title").textContent = title;
  $("confirm-text").textContent = text;
  $("confirm-yes").textContent = yesText;
  confirmHandler = onYes;
  openDialog("dlg-confirm");
}
$("confirm-yes").addEventListener("click", async () => {
  $("dlg-confirm").close();
  const fn = confirmHandler;
  confirmHandler = null;
  if (fn) await fn();
});

let map = null, markers = null, myPos = null;
const RIYADH = [24.7136, 46.6753];

function showMap() {
  if (!window.L) {
    $("map").textContent = "ما قدرنا نحمّل الخريطة. تقدر تشوف المواقف تحت.";
    return;
  }
  if (!map) {
    map = L.map("map", { zoomControl: true, attributionControl: true }).setView(RIYADH, 12);
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19, attribution: "© OpenStreetMap",
    }).addTo(map);
    markers = L.layerGroup().addTo(map);
    renderLots(true);
  }
  setTimeout(() => map.invalidateSize(), 50);
}

function directions(lot) {
  return `https://www.google.com/maps/dir/?api=1&destination=${lot.lat},${lot.lng}`;
}

function distanceKm(a, b) {
  const R = 6371, rad = x => (x * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
}

let fitted = false;
function renderLots(refit = false) {
  const lots = state.lots.filter(l => typeof l.lat === "number" && typeof l.lng === "number");
  if (myPos) lots.sort((a, b) => distanceKm(myPos, a) - distanceKm(myPos, b));

  $("no-lots").hidden = lots.length > 0;
  $("lots-list").replaceChildren(...lots.map(l => {
    const full = !(l.free > 0);
    const dist = myPos ? ` · ${distanceKm(myPos, l).toFixed(1)} كم` : "";
    return h("li", { class: "item" },
      h("span", { class: "chip-icon" + (full ? " bad" : "") }, icon("map")),
      h("div", { class: "grow" },
        h("div", { class: "title" }, l.name),
        h("div", { class: "meta" },
          h("span", { class: "free-count" + (full ? " full" : "") }, full ? "ممتلئ" : `${l.free} فاضي`),
          ` من ${l.total ?? "-"}${dist}`),
        h("div", { class: "meta" }, `${fmtMoney(priceOf(l))} / ساعة · أول ${RULES.freeMinutes} دقيقة مجانية`),
        l.updated_at ? h("div", { class: "meta small" }, "آخر تحديث من الكاميرا " + ago(l.updated_at)) : null),
      h("a", { class: "btn ghost small", href: directions(l), target: "_blank", rel: "noopener" }, icon("route"), "الاتجاهات"));
  }));

  if (!map) return;
  markers.clearLayers();
  for (const l of lots) {
    const full = !(l.free > 0);
    const pin = L.divIcon({
      className: "", iconSize: [42, 42], iconAnchor: [4, 42], popupAnchor: [17, -40],
      html: `<div class="lot-pin${full ? " full" : ""}"><b>${full ? "×" : Math.min(+l.free, 999)}</b></div>`,
    });
    const popup = h("div", {},
      h("b", {}, l.name), h("br"),
      full ? "ممتلئ الحين" : `${l.free} مكان فاضي من ${l.total}`, h("br"),
      `${fmtMoney(priceOf(l))} / ساعة`, h("br"),
      h("a", { href: directions(l), target: "_blank", rel: "noopener" }, "الاتجاهات في خرائط Google"));
    L.marker([l.lat, l.lng], { icon: pin, title: l.name, alt: l.name }).bindPopup(popup).addTo(markers);
  }
  if (lots.length && (!fitted || refit)) {
    map.fitBounds(L.latLngBounds(lots.map(l => [l.lat, l.lng])).pad(0.3), { maxZoom: 16 });
    fitted = true;
  }
}

$("locate").addEventListener("click", () => {
  if (!navigator.geolocation) return toast("جهازك ما يدعم تحديد الموقع");
  navigator.geolocation.getCurrentPosition(p => {
    myPos = { lat: p.coords.latitude, lng: p.coords.longitude };
    if (map) {
      map.setView([myPos.lat, myPos.lng], 15);
      L.circleMarker([myPos.lat, myPos.lng], { radius: 8, color: "#fff", weight: 3, fillColor: "#2563eb", fillOpacity: 1 }).addTo(markers);
    }
    renderLots();
  }, () => toast("ما قدرنا نحدد موقعك. تأكد إن الموقع مسموح للمتصفح"), { enableHighAccuracy: true, timeout: 10000 });
});

const lotName = id => state.lots.find(l => l.id === id)?.name;

function renderNow() {
  const active = state.sessions.filter(s => s.status === "active").sort((a, b) => toDate(b.start) - toDate(a.start));
  $("live-dot").hidden = active.length === 0;
  $("now-empty").hidden = active.length > 0;
  $("go-cars").hidden = state.vehicles.length > 0;
  $("how-price").textContent =
    `أول ${RULES.freeMinutes} دقيقة مجانية، وبعدها سعر الساعة حسب الموقف (تشوفه في الخريطة). الحد ${RULES.allowedHours} ساعات وتقدر تمدد.`;
  $("now-list").replaceChildren(...active.map(liveCard));
  tick();
}

function liveCard(s) {
  const used = s.extensions || 0;
  const where = [lotName(s.lot_id), s.slot ? `الموقف رقم ${s.slot}` : null].filter(Boolean).join(" · ") || "موقف";
  const card = h("article", { class: "card live-card", "data-session": s.id },
    h("div", { class: "live-head" },
      h("div", {}, h("div", { class: "where" }, where), h("div", { class: "sub" }, "دخلت " + fmtClock(s.start))),
      plateEl(s.plate)),
    h("div", { class: "timer" },
      h("div", { class: "muted small" }, "مدة الوقوف"),
      h("div", { class: "clock num", "data-t": "elapsed" }, "00:00:00"),
      h("div", { class: "cost", "data-t": "cost" })),
    h("div", { class: "bar", "data-t": "bar", role: "progressbar", "aria-label": "الوقت المسموح", "aria-valuemin": "0", "aria-valuemax": "100" }, h("i")),
    h("div", { class: "facts" },
      h("div", { class: "fact" }, h("span", {}, "ينتهي وقتك"), h("b", { class: "num" }, fmtClock(s.end))),
      h("div", { class: "fact" }, h("span", {}, "المتبقي"), h("b", { class: "num", "data-t": "left" })),
      h("div", { class: "fact" }, h("span", {}, "التمديدات"), h("b", {}, `${used} من ${RULES.maxExtensions}`)),
      h("div", { class: "fact" }, h("span", {}, "السعر"), h("b", {}, `${fmtMoney(priceOf(s))} / ساعة`))),
    s.wrong_since ? h("div", { class: "banner warn", role: "alert" },
      h("b", {}, "⚠ " + (WRONG[s.wrong_reason] || "وقوفك غير صحيح")), h("br"),
      `عدّل وقوفك قبل ${fmtClock(new Date(+toDate(s.wrong_since) + RULES.fixMin * MIN))} عشان ما تنسجل مخالفة.`) : null,
    h("div", { class: "banner bad", "data-t": "late", hidden: true }),
    h("div", { class: "live-actions" },
      h("button", { type: "button", class: "btn block", "data-t": "extend", onclick: () => extend(s) },
        icon("plus"), "مدّد ساعة"),
      h("p", { class: "muted small", style: "margin-top:10px;text-align:center" },
        "الفاتورة توصلك تلقائيًا أول ما تطلع من الموقف.")));
  return card;
}

function tick() {
  const now = Date.now();
  document.querySelectorAll("[data-session]").forEach(card => {
    const s = state.sessions.find(x => x.id === card.dataset.session);
    if (!s) return;
    const start = toDate(s.start), end = toDate(s.end);
    const get = n => card.querySelector(`[data-t="${n}"]`);
    get("elapsed").textContent = hms(now - start);
    const mins = parkedMinutes(start, now);
    const cost = amountFor(start, now, priceOf(s));
    get("cost").textContent = mins <= RULES.freeMinutes
      ? `مجاني حتى ${fmtClock(new Date(+start + RULES.freeMinutes * MIN))}`
      : `المبلغ للحين ${fmtMoney(cost)}`;
    const total = end - start, pct = Math.min(100, Math.max(0, ((now - start) / total) * 100));
    const bar = get("bar");
    bar.firstChild.style.width = pct + "%";
    bar.setAttribute("aria-valuenow", Math.round(pct));
    bar.classList.toggle("late", now > end);
    const left = end - now;
    get("left").textContent = left > 0 ? duration(Math.ceil(left / MIN)) : "انتهى";
    const graceEnd = +end + RULES.graceMin * MIN;
    const late = get("late");
    late.hidden = now <= +end;
    if (now > +end) {
      late.textContent = now < graceEnd
        ? `انتهى وقتك. مدّد قبل ${fmtClock(new Date(graceEnd))} أو اطلع، وإلا تنسجل مخالفة تجاوز الوقت.`
        : "انتهى الوقت ومدة السماح.";
    }
    const btn = get("extend");
    const used = s.extensions || 0;
    btn.disabled = used >= RULES.maxExtensions || now >= graceEnd || btn.dataset.busy === "1";
    btn.title = used >= RULES.maxExtensions ? "استخدمت كل التمديدات" : "";
  });
}
setInterval(tick, 1000);

async function extend(s) {
  const card = document.querySelector(`[data-session="${s.id}"]`);
  const btn = card?.querySelector('[data-t="extend"]');
  if (btn) { btn.dataset.busy = "1"; btn.disabled = true; }
  try {
    const fresh = state.sessions.find(x => x.id === s.id) || s;
    await updateDoc(doc(db, "sessions", s.id), {
      end: Timestamp.fromMillis(fresh.end.toMillis() + 60 * MIN),
      extensions: (fresh.extensions || 0) + 1,
      extended_at: serverTimestamp(),
      reminder_sent: false,
    });
    toast("✓ تم التمديد ساعة");
  } catch (err) {
    console.error(err);
    toast("⚠ ما قدرنا نمدد. يمكن انتهت مدة السماح أو التمديدات");
  } finally {
    if (btn) btn.dataset.busy = "";
  }
}

$("car-type").replaceChildren(...Object.entries(CAR_TYPES).map(([k, v]) => new Option(v, k)));

function carPreview() {
  const letters = normLetters($("car-letters").value), digits = normDigits($("car-digits").value);
  $("car-preview").replaceChildren(letters || digits ? plateEl(`${digits} ${letters}`) : h("span", { class: "muted small" }, "-"));
}
$("car-letters").addEventListener("input", carPreview);
$("car-digits").addEventListener("input", carPreview);
carPreview();

function carMessage(text, cls = "") {
  $("car-msg").className = "msg " + cls;
  $("car-msg").textContent = text;
}

$("car-form").addEventListener("submit", async e => {
  e.preventDefault();
  const letters = normLetters($("car-letters").value), digits = normDigits($("car-digits").value);
  if (letters.length < 1 || digits.length < 1) return carMessage("⚠ اكتب حروف اللوحة وأرقامها", "error");
  const plate = `${digits} ${letters}`, key = digits + letters;
  if (state.vehicles.some(v => v.id === key)) return carMessage("⚠ هذي اللوحة مسجلة عندك من قبل", "error");
  carMessage("جاري الإضافة...");
  try {
    await setDoc(doc(db, "vehicles", key), {
      owner_uid: state.user.uid, plate, plate_key: key, type: $("car-type").value,
      nickname: $("car-nick").value.trim().slice(0, 40), created_at: serverTimestamp(),
    });
    e.target.reset();
    carPreview();
    carMessage("✓ تمت إضافة اللوحة. الكاميرا بتتعرف عليها من الحين.", "ok");
  } catch (err) {
    console.error(err);
    carMessage(err.code === "permission-denied"
      ? "⚠ هذي اللوحة مسجلة في حساب ثاني. إذا هي سيارتك، تواصل مع إدارة المواقف."
      : "⚠ ما قدرنا نضيف اللوحة، حاول مرة ثانية", "error");
  }
});

function renderCars() {
  $("no-cars").hidden = state.vehicles.length > 0;
  $("cars-list").replaceChildren(...state.vehicles.map(v => h("li", { class: "item" },
    plateEl(v.plate),
    h("div", { class: "grow" },
      h("div", { class: "title" }, v.nickname || CAR_TYPES[v.type] || "مركبة"),
      h("div", { class: "meta" }, CAR_TYPES[v.type] || "")),
    h("button", {
      type: "button", class: "btn danger small", "aria-label": "حذف اللوحة " + v.plate,
      onclick: () => confirmAction("حذف المركبة", `تبغى تحذف اللوحة ${v.plate}؟ الكاميرا ما راح تربطها بحسابك بعدها.`, async () => {
        try {
          await deleteDoc(doc(db, "vehicles", v.id));
          toast("تم حذف اللوحة");
        } catch {
          toast("⚠ ما قدرنا نحذف اللوحة");
        }
      }, "حذف"),
    }, icon("trash")))));
}

document.querySelectorAll("[data-filter]").forEach(b => b.addEventListener("click", () => {
  state.billFilter = b.dataset.filter;
  document.querySelectorAll("[data-filter]").forEach(x => x.setAttribute("aria-pressed", x === b));
  renderBills();
}));

const unpaid = s => s.status === "closed" && s.paid === false && s.amount > 0;

function renderBills() {
  const closed = state.sessions.filter(s => s.status === "closed").sort((a, b) => toDate(b.closed_at) - toDate(a.closed_at));
  const due = closed.filter(unpaid);
  const dueTotal = due.reduce((t, s) => t + s.amount, 0);
  $("due-card").hidden = due.length === 0;
  $("due-total").textContent = fmtMoney(dueTotal);
  $("due-count").textContent = due.length === 1 ? "فاتورة وحدة" : `${due.length} فواتير`;

  const shown = state.billFilter === "unpaid" ? due : closed;
  $("no-bills").hidden = shown.length > 0;
  $("no-bills").querySelector("h2").textContent = state.billFilter === "unpaid" ? "ما عليك فواتير" : "ما فيه فواتير";
  $("bills-list").replaceChildren(...shown.map(s => h("li", {},
    h("button", { type: "button", class: "item", onclick: () => showInvoice(s.id) },
      h("span", { class: "chip-icon" + (unpaid(s) ? " bad" : " ok") }, icon(unpaid(s) ? "receipt" : "check")),
      h("div", { class: "grow" },
        h("div", { class: "title" }, [lotName(s.lot_id), s.slot ? `موقف ${s.slot}` : null].filter(Boolean).join(" · ") || "وقوف"),
        h("div", { class: "meta" }, `${fmtDay(s.closed_at)} · ${duration(s.minutes ?? parkedMinutes(toDate(s.start), toDate(s.closed_at)))}`),
        h("div", { class: "meta ltr", style: "text-align:right" }, s.plate)),
      h("div", { class: "end" },
        h("div", { class: "amount num" }, s.amount ? fmtMoney(s.amount) : "مجاني"),
        statusBadge(s))))));

  $("no-viol").hidden = state.violations.length > 0;
  $("viol-list").replaceChildren(...state.violations.map(v => h("li", {},
    h("button", { type: "button", class: "item", onclick: () => showViolation(v) },
      h("span", { class: "chip-icon" + (v.status === "active" ? " bad" : "") }, icon("alert")),
      h("div", { class: "grow" },
        h("div", { class: "title" }, REASONS[v.reason] || "مخالفة"),
        h("div", { class: "meta" }, `${fmtDay(v.time)}${v.slot ? " · موقف " + v.slot : ""}`)),
      h("span", { class: "badge " + (v.status === "active" ? "bad" : "info") }, v.status === "active" ? "مسجلة" : "ملغاة")))));
}

function statusBadge(s) {
  if (!s.amount) return h("span", { class: "badge info" }, "بدون رسوم");
  return s.paid ? h("span", { class: "badge ok" }, "مدفوعة") : h("span", { class: "badge bad" }, "غير مدفوعة");
}

let invoiceId = null;
function showInvoice(id) {
  invoiceId = id;
  renderInvoice();
  openDialog("dlg-invoice");
}

function renderInvoice() {
  const s = state.sessions.find(x => x.id === invoiceId);
  if (!s) return;
  const start = toDate(s.start), end = toDate(s.closed_at);
  const minutes = s.minutes ?? parkedMinutes(start, end);
  const paidMinutes = Math.max(0, minutes - RULES.freeMinutes);
  const hours = Math.ceil(paidMinutes / 60);
  const balance = state.profile?.balance || 0;
  $("inv-title").textContent = "فاتورة وقوف";
  const body = [
    h("div", { style: "text-align:center" }, plateEl(s.plate)),
    h("dl", { class: "kv" },
      h("dt", {}, "الموقف"), h("dd", {}, [lotName(s.lot_id), s.slot ? `رقم ${s.slot}` : null].filter(Boolean).join(" · ") || "-"),
      h("dt", {}, "الدخول"), h("dd", {}, fmtDay(start)),
      h("dt", {}, "الخروج"), h("dd", {}, fmtDay(end)),
      h("dt", {}, "المدة"), h("dd", {}, duration(minutes)),
      h("dt", {}, "مجاني"), h("dd", {}, `أول ${RULES.freeMinutes} دقيقة`),
      h("dt", {}, "ساعات محسوبة"), h("dd", { class: "num" }, `${hours} × ${fmtMoney(priceOf(s))}`),
      h("dt", {}, "الحالة"), h("dd", {}, statusBadge(s))),
    h("div", { class: "total-row" }, h("span", {}, "الإجمالي"), h("span", { class: "num" }, s.amount ? fmtMoney(s.amount) : "مجاني")),
  ];
  if (s.paid && s.amount) body.push(h("p", { class: "muted small" }, "انخصمت من المحفظة " + fmtDay(s.paid_at)));
  if (unpaid(s)) {
    const enough = balance >= s.amount;
    body.push(
      h("p", { class: "muted small" }, `رصيد محفظتك ${fmtMoney(balance)}` + (enough ? "" : ". اشحن المحفظة من تبويب المزيد.")),
      h("button", { type: "button", class: "btn block", id: "pay-btn", disabled: !enough, onclick: () => pay(s) }, "ادفع من المحفظة " + fmtMoney(s.amount)),
      h("div", { class: "msg", id: "pay-msg", role: "status" }));
  }
  $("inv-body").replaceChildren(...body);
}

async function pay(s) {
  const btn = $("pay-btn");
  btn.disabled = true;
  $("pay-msg").textContent = "جاري الدفع...";
  try {
    const uid = state.user.uid, userRef = doc(db, "users", uid);
    const balance = (await getDoc(userRef)).data()?.balance || 0;
    if (balance < s.amount) throw new Error("low balance");
    const batch = writeBatch(db);
    batch.update(userRef, { balance: balance - s.amount });
    batch.set(doc(collection(db, "users", uid, "wallet")), {
      type: "payment", amount: -s.amount, session_id: s.id, plate: s.plate, time: serverTimestamp(), by: "driver",
    });
    batch.update(doc(db, "sessions", s.id), { paid: true, paid_at: serverTimestamp() });
    await batch.commit();
    toast("✓ تم دفع الفاتورة");
    $("dlg-invoice").close();
  } catch (err) {
    console.error(err);
    $("pay-msg").className = "msg error";
    $("pay-msg").textContent = "⚠ ما قدرنا ندفع. تأكد من رصيد المحفظة وحاول مرة ثانية";
    btn.disabled = false;
  }
}

function showViolation(v) {
  $("inv-title").textContent = "مخالفة وقوف";
  invoiceId = null;
  const photo = typeof v.photo === "string" && v.photo.startsWith("data:image/") ? v.photo : null;
  $("inv-body").replaceChildren(
    h("div", { style: "text-align:center" }, plateEl(v.plate)),
    h("dl", { class: "kv" },
      h("dt", {}, "السبب"), h("dd", {}, REASONS[v.reason] || "-"),
      h("dt", {}, "الوقت"), h("dd", {}, fmtDay(v.time)),
      h("dt", {}, "الموقف"), h("dd", {}, [lotName(v.lot_id), v.slot ? `رقم ${v.slot}` : null].filter(Boolean).join(" · ") || "-"),
      h("dt", {}, "الحالة"), h("dd", {}, h("span", { class: "badge " + (v.status === "active" ? "bad" : "info") }, v.status === "active" ? "مسجلة" : "ملغاة"))),
    photo ? h("img", { class: "evidence", src: photo, alt: "صورة الكاميرا وقت المخالفة" }) : null,
    h("p", { class: "muted small" }, "عندك اعتراض؟ تواصل مع إدارة المواقف، وتقدر تلغي المخالفة إذا ثبت الخطأ."));
  openDialog("dlg-invoice");
}

function renderProfile() {
  const p = state.profile || {};
  const name = p.name || state.user?.displayName || "سائق";
  $("p-name").textContent = name;
  $("p-email").textContent = p.email || state.user?.email || "";
  $("avatar").textContent = name.trim().charAt(0) || "؟";
  $("balance").textContent = state.profile ? fmtMoney(p.balance) : "-";
  if ($("dlg-invoice").open && invoiceId) renderInvoice();
}

$("edit-profile").addEventListener("click", () => {
  $("pf-name").value = state.profile?.name || "";
  $("pf-phone").value = state.profile?.phone || "";
  $("pf-email").value = state.profile?.email || "";
  $("pf-msg").textContent = "";
  openDialog("dlg-profile");
});

$("profile-form").addEventListener("submit", async e => {
  e.preventDefault();
  const phone = $("pf-phone").value.trim();
  if (phone && !/^\+?[0-9 ]{8,15}$/.test(phone)) {
    $("pf-msg").className = "msg error";
    return ($("pf-msg").textContent = "⚠ رقم الجوال غير صحيح");
  }
  const email = $("pf-email").value.trim().toLowerCase();
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
    $("pf-msg").className = "msg error";
    return ($("pf-msg").textContent = "⚠ الإيميل غير صحيح");
  }
  try {
    await updateDoc(doc(db, "users", state.user.uid), { name: $("pf-name").value.trim().slice(0, 100), phone, email: email.slice(0, 120) });
    $("dlg-profile").close();
    toast("✓ تم الحفظ");
  } catch {
    $("pf-msg").className = "msg error";
    $("pf-msg").textContent = "⚠ ما قدرنا نحفظ، حاول مرة ثانية";
  }
});

document.querySelectorAll("[data-topup]").forEach(b => b.addEventListener("click", async () => {
  const amount = Number(b.dataset.topup);
  const buttons = document.querySelectorAll("[data-topup]");
  buttons.forEach(x => (x.disabled = true));
  try {
    const uid = state.user.uid;
    const batch = writeBatch(db);
    batch.update(doc(db, "users", uid), { balance: increment(amount) });
    batch.set(doc(collection(db, "users", uid, "wallet")), {
      type: "topup", amount, session_id: null, plate: null, time: serverTimestamp(), by: "driver",
    });
    await batch.commit();
    toast(`✓ تم شحن ${fmtMoney(amount)}`);
  } catch (err) {
    console.error(err);
    toast("⚠ ما قدرنا نشحن المحفظة");
  } finally {
    buttons.forEach(x => (x.disabled = false));
  }
}));

function renderTxs() {
  $("no-tx").hidden = state.txs.length > 0;
  $("tx-list").replaceChildren(...state.txs.map(t => h("li", { class: "item" },
    h("span", { class: "chip-icon" + (t.amount > 0 ? " ok" : "") }, icon(t.amount > 0 ? "plus" : "receipt")),
    h("div", { class: "grow" },
      h("div", { class: "title" }, t.type === "topup" ? "شحن المحفظة" : "دفع فاتورة وقوف"),
      h("div", { class: "meta" }, fmtDay(t.time) + (t.by === "auto" ? " · خصم تلقائي" : "") + (t.plate ? " · " + t.plate : ""))),
    h("div", { class: "amount num", style: "color:" + (t.amount > 0 ? "var(--ok)" : "var(--text)") },
      (t.amount > 0 ? "+" : "−") + fmtMoney(Math.abs(t.amount))))));
}

function renderNotes() {
  const unread = state.notes.filter(n => !n.read).length;
  $("bell-count").hidden = unread === 0;
  $("bell-count").textContent = unread > 9 ? "9+" : unread;
  $("bell").setAttribute("aria-label", unread ? `الإشعارات، ${unread} جديدة` : "الإشعارات");
  $("more-unread").hidden = unread === 0;
  $("more-unread").textContent = `${unread} جديد`;
  $("no-notes").hidden = state.notes.length > 0;
  const icons = { start: "timer", warning: "alert", violation: "alert", reminder: "timer", ended: "receipt" };
  $("notes-list").replaceChildren(...state.notes.slice(0, 50).map(n => h("li", { class: "item note-item" + (n.read ? "" : " unread") },
    h("span", { class: "chip-icon" + (n.type === "violation" || n.type === "warning" ? " bad" : "") }, icon(icons[n.type] || "bell")),
    h("div", { class: "grow" },
      h("div", { class: "title" }, n.title),
      h("p", { class: "small" }, n.body),
      h("div", { class: "meta small" }, ago(n.time))))));
}

async function markNotesRead() {
  const fresh = state.notes.filter(n => !n.read);
  if (!fresh.length) return;

  const batch = writeBatch(db);
  fresh.slice(0, 400).forEach(n => batch.update(doc(db, "notifications", n.id), { read: true }));
  try {
    await batch.commit();
  } catch (err) {
    console.error(err);
  }
}

$("rules-list").replaceChildren(...[
  `أول ${RULES.freeMinutes} دقيقة مجانية.`,
  `بعدها سعر الساعة حسب الموقف (يظهر في الخريطة، والافتراضي ${fmtMoney(RULES.pricePerHour)})، والساعة اللي تبدأ تنحسب كاملة. السعر ينحسب على سعر الموقف وقت دخولك.`,
  `أقصى مدة ${RULES.allowedHours} ساعات. قبل النهاية بـ ${RULES.reminderMin} دقيقة يوصلك تنبيه للتمديد، وتقدر تمدد ${RULES.maxExtensions} مرات (ساعة كل مرة).`,
  `بعد نهاية الوقت فيه ${RULES.graceMin} دقائق سماح، وبعدها تنسجل مخالفة تجاوز الوقت.`,
  `إذا وقفت على الخط أو على موقفين يوصلك تنبيه، وعندك ${RULES.fixMin} دقائق تعدّل قبل ما تنسجل مخالفة.`,
  `إذا تكرر الوقوف الغلط ${RULES.warningsPerMonth} مرات في نفس الشهر، اللي بعدها مخالفة مباشرة.`,
  "الفاتورة توصلك أول ما تطلع، وتنخصم من المحفظة تلقائيًا إذا الرصيد يكفي.",
].map(t => h("li", {}, t)));

if (LOCAL) window.__driver = { state, normLetters, normDigits };
