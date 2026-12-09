const KEY = "CHANGE_ME";
const PROJECT = "smart-parking-ksa";
const SITE = "https://smart-parking-ksa.web.app";
const TZ = "Asia/Riyadh";
const BRAND = "مواقف ذكية";
const SENDER = "شركة المواقف الذكية";
const LOGO = SITE + "/icons/email-logo.png";
const DEFAULT_FROM = "parking@your-domain.com";

const RULES = { freeMinutes: 15, pricePerHour: 30, graceMin: 10, fixMin: 10, reminderMin: 15, maxExtensions: 2 };

const REASONS = {
  two_slots: "السيارة واقفة على موقفين",
  on_line: "السيارة واقفة على الخط",
  repeat: "تكرار الوقوف الغلط (3 إنذارات هذا الشهر)",
  overtime: "انتهى وقت الوقوف بدون تمديد",
};

function doPost(e) {
  try {
    const data = JSON.parse(e.postData.contents);
    if (data.key !== KEY) return reply({ ok: false, error: "unauthorized" });
    if (!/^[A-Za-z0-9]{10,40}$/.test(data.session_id || "")) return reply({ ok: false, error: "bad session" });
    const sent = sendForSession(data.type, data.session_id, data.violation_id);
    return reply({ ok: sent });
  } catch (err) {
    return reply({ ok: false, error: String(err) });
  }
}

function sendForSession(type, sessionId, violationId) {
  if (!TEMPLATES[type]) return false;

  const cache = CacheService.getScriptCache();
  const onceKey = [type, sessionId, violationId || ""].join(":");
  if (cache.get(onceKey)) return true;

  const session = getDoc("sessions/" + sessionId);
  if (!session) return false;

  const person = session.owner_uid ? getDoc("users/" + session.owner_uid)
    : session.person_id ? getDoc("people/" + session.person_id) : null;
  if (!person || !person.email) return false;
  const violation = violationId ? getDoc("violations/" + violationId) : null;
  const lot = session.lot_id ? getDoc("lots/" + session.lot_id) : null;

  const mail = buildEmail(type, session, person, violation, sessionId, lot);
  if (!sendMail(person.email, mail.subject + " - " + BRAND, mail.html, mail.text)) return false;
  cache.put(onceKey, "1", 21600);
  return true;
}

const TONES = {
  info: { bg: "#eaf1ff", main: "#1d4ed8", soft: "#dbe6fe" },
  warn: { bg: "#fff6e0", main: "#b45309", soft: "#fde9b8" },
  bad:  { bg: "#fdecec", main: "#b91c1c", soft: "#fbd0d0" },
  ok:   { bg: "#e7f6ec", main: "#15803d", soft: "#c9ecd5" },
};
const FONT = "Tahoma,'Segoe UI',Arial,sans-serif";

const EMAIL_CSS =
  "@keyframes rise{from{opacity:0;transform:translateY(12px)}to{opacity:1;transform:none}}" +
  "@keyframes glow{0%,100%{box-shadow:0 0 0 0 rgba(29,78,216,.40)}60%{box-shadow:0 0 0 10px rgba(29,78,216,0)}}" +
  "@keyframes slide{from{transform:scaleX(0)}to{transform:scaleX(1)}}" +
  ".card{animation:rise .7s ease-out both}" +
  ".btn-cta{animation:glow 2.6s ease-out 1s infinite}" +
  ".line{transform-origin:right;animation:slide .9s ease-out .2s both}" +
  "@media (max-width:480px){.px{padding-left:18px!important;padding-right:18px!important}.big{font-size:24px!important}}" +
  "@media (prefers-reduced-motion:reduce){.card,.btn-cta,.line{animation:none!important}}";

function detailRows(rows) {
  return rows.filter(r => r && r[1] != null && r[1] !== "").map((r, i) =>
    '<tr><td style="padding:11px 16px;font-size:14px;color:#4a5a7d;' + (i ? "border-top:1px solid #e3eafb;" : "") + '">' + r[0] + "</td>" +
    '<td align="left" style="padding:11px 16px;font-size:15px;font-weight:bold;color:#0f1f4b;' + (i ? "border-top:1px solid #e3eafb;" : "") + '">' + r[1] + "</td></tr>").join("");
}

function layout(d) {
  const tn = TONES[d.tone] || TONES.info;
  const plate = d.session && d.session.plate
    ? '<span dir="ltr" style="display:inline-block;border:2px solid #0f1f4b;border-radius:8px;background:#fff;padding:2px 12px;font-weight:bold;letter-spacing:2px;color:#0f1f4b">' + esc(d.session.plate) + "</span>" : "";
  const where = [d.lotName ? esc(d.lotName) : "", d.session && d.session.slot ? "الموقف رقم " + esc(d.session.slot) : ""].filter(Boolean).join(" · ");

  const total = d.total ?
    '<tr><td colspan="2" style="padding:14px 16px;border-top:2px dashed ' + tn.soft + '">' +
    '<table width="100%" role="presentation" cellpadding="0" cellspacing="0"><tr>' +
    '<td style="font-size:16px;font-weight:bold;color:#0f1f4b">' + d.total[0] + "</td>" +
    '<td align="left" style="font-size:26px;font-weight:bold;color:' + tn.main + '">' + d.total[1] + "</td></tr></table></td></tr>" : "";
  const rows = (d.rows && d.rows.length) || d.total
    ? '<table width="100%" role="presentation" cellpadding="0" cellspacing="0" style="background:#f6f9ff;border:1px solid #e3eafb;border-radius:14px;margin-top:22px">' +
      detailRows(d.rows || []) + total + "</table>" : "";
  const chip = d.chip
    ? '<div style="margin-top:16px"><span style="display:inline-block;padding:4px 14px;border-radius:999px;background:' + (TONES[d.chip[1]] || tn).soft + ";color:" + (TONES[d.chip[1]] || tn).main + ';font-size:13px;font-weight:bold">' + d.chip[0] + "</span></div>" : "";
  const button = d.button
    ? '<table role="presentation" cellpadding="0" cellspacing="0" style="margin:26px auto 0"><tr><td class="btn-cta" bgcolor="#1d4ed8" style="border-radius:12px;background:#1d4ed8">' +
      '<a href="' + d.button[1] + '" style="display:inline-block;padding:14px 38px;font-family:' + FONT + ';font-size:17px;font-weight:bold;color:#ffffff;text-decoration:none;border-radius:12px">' + d.button[0] + "</a></td></tr></table>" : "";
  const note = d.note
    ? '<div style="margin-top:22px;padding:12px 14px;border-radius:12px;background:' + tn.bg + ";border-right:4px solid " + tn.main + ';font-size:14px;line-height:1.8;color:#0f1f4b">' + d.note + "</div>" : "";

  return '<!DOCTYPE html><html dir="rtl" lang="ar"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light only">' +
    '<meta name="supported-color-schemes" content="light"><title>' + BRAND + "</title><style>" + EMAIL_CSS + "</style></head>" +
    '<body style="margin:0;padding:0;background:#eef3ff;font-family:' + FONT + '">' +
    '<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:#eef3ff">' + esc(d.preheader || "") + "&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;</div>" +
    '<table width="100%" role="presentation" cellpadding="0" cellspacing="0" bgcolor="#eef3ff" style="background:#eef3ff"><tr><td align="center" style="padding:24px 12px">' +
    '<table class="card" width="100%" role="presentation" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:20px;overflow:hidden;box-shadow:0 6px 24px rgba(23,43,107,.10)">' +

    '<tr><td bgcolor="#1e40af" style="background:#1e40af;background-image:linear-gradient(135deg,#2563eb,#172b6b);padding:16px 24px">' +
    '<table role="presentation" cellpadding="0" cellspacing="0" width="100%"><tr>' +
    '<td width="48" style="width:48px"><img src="' + LOGO + '" width="44" height="44" alt="" style="display:block;border-radius:12px"></td>' +
    '<td style="padding-right:12px;font-family:' + FONT + ';font-size:20px;font-weight:bold;color:#ffffff">' + BRAND + "</td>" +
    '<td align="left" style="font-size:12px;color:#c7d7ff">وقّف وانزل</td></tr></table></td></tr>' +
    '<tr><td class="line" bgcolor="' + tn.main + '" style="height:4px;line-height:4px;font-size:0;background:' + tn.main + '">&nbsp;</td></tr>' +

    '<tr><td class="px" align="center" bgcolor="' + tn.bg + '" style="background:' + tn.bg + ';padding:30px 28px 26px">' +
    '<img src="' + SITE + "/email/" + d.icon + '.gif" width="96" height="96" alt="" style="display:block;margin:0 auto;border-radius:48px">' +
    '<div class="big" style="margin-top:14px;font-size:28px;line-height:1.4;font-weight:bold;color:#0f1f4b">' + d.title + "</div>" +
    (plate || where ? '<div style="margin-top:14px;font-size:14px;color:#4a5a7d">' + plate + (where ? '<div style="margin-top:8px">' + where + "</div>" : "") + "</div>" : "") +
    "</td></tr>" +

    '<tr><td class="px" style="padding:26px 28px 30px;font-size:16px;line-height:1.9;color:#0f1f4b">' +
    "<div>مرحبًا " + esc(d.name || "") + "،</div>" +
    '<div style="margin-top:6px">' + d.lead + "</div>" + chip + rows + note + button + "</td></tr>" +

    '<tr><td bgcolor="#f6f9ff" style="background:#f6f9ff;padding:18px 28px;text-align:center;font-size:12px;line-height:1.8;color:#4a5a7d;border-top:1px solid #e3eafb">' +
    '<a href="' + SITE + '/app" style="color:#1d4ed8;text-decoration:none;font-weight:bold">افتح التطبيق</a> · ' + BRAND +
    "<br>وصلك هذا الإيميل لأن سيارتك مسجلة في نظام المواقف." +
    "</td></tr></table></td></tr></table></body></html>";
}

function buildEmail(type, s, person, v, id, lot) {
  const t = TEMPLATES[type](s, person, v, id, lot);
  t.name = person.name;
  t.session = s;
  t.lotName = lot && lot.name;
  return { subject: t.subject, html: layout(t), text: t.text };
}

const price = (s, lot) => (s.price != null ? s.price : lot && lot.price != null ? lot.price : RULES.pricePerHour);

const TEMPLATES = {
  start: (s, p, v, id, lot) => ({
    subject: "تم تسجيل وقوفك",
    tone: "info", icon: "start",
    preheader: "بدأ احتساب الوقت. أول " + RULES.freeMinutes + " دقيقة مجانية.",
    title: "تم تسجيل وقوفك",
    lead: "الكاميرا شافت سيارتك وبدأ احتساب الوقت. ما تحتاج تسوي شي.",
    rows: [["وقت الدخول", fh(s.start)], ["أقصى وقت وقوف", fh(s.end)],
           ["مجاني", "أول " + RULES.freeMinutes + " دقيقة"], ["بعدها", price(s, lot) + " ريال / ساعة"]],
    note: "بنرسل لك رابط تمديد قبل نهاية الوقت بـ " + RULES.reminderMin + " دقيقة، والفاتورة توصلك أول ما تطلع.",
    text: "تم تسجيل وقوفك. البداية " + fmt(s.start) + " وينتهي وقتك " + fmt(s.end),
  }),
  warning: s => ({
    subject: "تنبيه: وقوفك غير صحيح",
    tone: "warn", icon: "warning",
    preheader: "عدّل وقوفك خلال " + RULES.fixMin + " دقائق عشان ما تنسجل مخالفة.",
    title: "وقوفك غير صحيح",
    lead: "الكاميرا رصدت إن <b>" + esc(REASONS[s.wrong_reason] || "وقوفك غير صحيح") + "</b>.",
    rows: [["الوقت المتاح للتعديل", RULES.fixMin + " دقائق"]],
    note: "<b>عدّل وقوفك الحين</b>، وإذا بقيت السيارة غلط بعد " + RULES.fixMin + " دقائق تنسجل عليك مخالفة.",
    text: "تنبيه: " + (REASONS[s.wrong_reason] || "وقوفك غير صحيح") + ". عدّل وقوفك خلال " + RULES.fixMin + " دقائق.",
  }),
  violation: (s, p, v) => ({
    subject: "تم تسجيل مخالفة وقوف",
    tone: "bad", icon: "violation",
    preheader: (REASONS[v && v.reason] || "مخالفة وقوف") + ".",
    title: "تم تسجيل مخالفة",
    lead: "تم تسجيل مخالفة على سيارتك. معها صورة الكاميرا والوقت.",
    rows: [["السبب", esc(REASONS[v && v.reason] || "")], ["الوقت", fh(v && v.time)]],
    note: "عندك اعتراض؟ تواصل مع إدارة المواقف، وتقدر الإدارة تلغي المخالفة إذا ثبت الخطأ.",
    text: "تم تسجيل مخالفة: " + (REASONS[v && v.reason] || "") + " - " + fmt(v && v.time),
  }),
  reminder: (s, p, v, id) => {
    const link = SITE + "/extend?s=" + id;
    const left = RULES.maxExtensions - (s.extensions || 0);
    return {
      subject: "وقتك قرب يخلص",
      tone: "info", icon: "reminder",
      preheader: "ينتهي وقتك " + fmt(s.end) + ". مدّد ساعة بضغطة وحدة.",
      title: "وقتك قرب يخلص",
      lead: "وقت وقوفك ينتهي الساعة <b>" + fh(s.end) + "</b>. إذا تبغى تكمل، مدّد ساعة من الزر.",
      rows: [["ينتهي وقتك", fh(s.end)], ["التمديدات المتبقية", left + " من " + RULES.maxExtensions]],
      button: ["مدّد ساعة", link],
      note: "إذا ما مددت ولا طلعت، بعد " + RULES.graceMin + " دقائق من نهاية الوقت تنسجل مخالفة.",
      text: "وقتك ينتهي " + fmt(s.end) + ". للتمديد: " + link,
    };
  },
  ended: (s, p, v, id, lot) => {
    const amount = Number(s.amount || 0);
    const mins = s.minutes != null ? s.minutes : minutes(s.start, s.closed_at);
    const total = amount ? amount + " ريال" : "مجاني";
    const status = !amount ? ["بدون رسوم", "ok"] : s.paid ? ["مدفوعة من المحفظة", "ok"] : ["غير مدفوعة", "bad"];
    return {
      subject: "فاتورة الوقوف",
      tone: amount && !s.paid ? "warn" : "ok", icon: amount && !s.paid ? "warning" : "ended",
      preheader: "الإجمالي " + total + " · المدة " + mins + " دقيقة.",
      title: "فاتورة وقوفك",
      lead: "الكاميرا رصدت خروج سيارتك وانتهى الوقوف. هذي تفاصيل الفاتورة:",
      chip: status,
      rows: [["الدخول", fh(s.start)], ["الخروج", fh(s.closed_at)], ["المدة", mins + " دقيقة"],
             ["مجاني", "أول " + RULES.freeMinutes + " دقيقة"], amount ? ["سعر الساعة", price(s, lot) + " ريال"] : null],
      total: ["الإجمالي", total],
      button: amount && !s.paid ? ["ادفع الفاتورة", SITE + "/app#bills"] : ["افتح الفواتير", SITE + "/app#bills"],
      note: amount && !s.paid ? "المبلغ ما انخصم لأن رصيد المحفظة ما يكفي. اشحن المحفظة وادفع من تبويب الفواتير." : null,
      text: "فاتورة الوقوف: المدة " + mins + " دقيقة، الإجمالي " + total + ". " + status[0],
    };
  },
};

function installTimer() {
  ScriptApp.getProjectTriggers().forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger("checkTimers").timeBased().everyMinutes(5).create();
}

function checkTimers() {
  const now = new Date();
  activeSessions().forEach(({ id, s }) => {
    if (s.simulated) return;
    const end = new Date(s.end);
    if (!s.reminder_sent && (s.extensions || 0) < RULES.maxExtensions &&
        now >= new Date(end.getTime() - RULES.reminderMin * 60000) && now < end) {
      patchDoc("sessions/" + id, { reminder_sent: true });
      notify(s, id, "reminder", "وقتك قرب يخلص",
        "ينتهي وقتك " + fmt(s.end) + ". تقدر تمدد ساعة من صفحة وقوفي.", now);
      sendForSession("reminder", id);
    }
    if (!s.overtime && now >= new Date(end.getTime() + RULES.graceMin * 60000)) {
      patchDoc("sessions/" + id, { overtime: true });
      const vid = createDoc("violations", {
        session_id: id, plate: s.plate, plate_key: s.plate_key, person_id: s.person_id || null,
        owner_uid: s.owner_uid || null, lot_id: s.lot_id || null,
        reason: "overtime", slot: s.slot || null, time: now, status: "active",
      });
      notify(s, id, "violation", "تم تسجيل مخالفة", REASONS.overtime + ".", now);
      sendForSession("violation", id, vid);
    }
  });
}

function sendMail(to, subject, html, text) {
  const props = PropertiesService.getScriptProperties();
  const key = props.getProperty("RESEND_API_KEY");
  if (!key) {
    MailApp.sendEmail({ to: to, subject: subject, htmlBody: html, body: text, name: SENDER });
    return true;
  }
  const from = props.getProperty("MAIL_FROM") || DEFAULT_FROM;
  const res = UrlFetchApp.fetch("https://api.resend.com/emails", {
    method: "post",
    contentType: "application/json",
    headers: { Authorization: "Bearer " + key },
    payload: JSON.stringify({ from: SENDER + " <" + from + ">", to: [to], subject: subject, html: html, text: text }),
    muteHttpExceptions: true,
  });
  if (res.getResponseCode() >= 300) {
    console.error("Resend error " + res.getResponseCode() + ": " + res.getContentText());
    return false;
  }
  return true;
}

function testMail() {
  const to = DEFAULT_FROM;
  const ok = sendMail(to, "تجربة - " + BRAND,
    '<div dir="rtl" style="font-family:Tahoma,Arial,sans-serif"><p>وصلك هذا الإيميل من ' + BRAND + '. الإعداد شغال ✓</p></div>',
    "الإعداد شغال");
  console.log(ok ? "sent to " + to : "failed, see the error above");
}

function notify(s, id, type, title, body, time) {
  if (!s.owner_uid) return;
  createDoc("notifications", { owner_uid: s.owner_uid, type: type, title: title, body: body, session_id: id, time: time, read: false });
}

const BASE = "https://firestore.googleapis.com/v1/projects/" + PROJECT + "/databases/(default)/documents/";

function api(method, url, body) {
  const res = UrlFetchApp.fetch(url, {
    method: method,
    contentType: "application/json",
    headers: { Authorization: "Bearer " + ScriptApp.getOAuthToken() },
    payload: body ? JSON.stringify(body) : undefined,
    muteHttpExceptions: true,
  });
  if (res.getResponseCode() === 404) return null;
  if (res.getResponseCode() >= 300) throw new Error(res.getContentText());
  return JSON.parse(res.getContentText());
}

function getDoc(path) {
  const d = api("get", BASE + path);
  return d ? fromFields(d.fields || {}) : null;
}

function patchDoc(path, obj) {
  const mask = Object.keys(obj).map(k => "updateMask.fieldPaths=" + k).join("&");
  api("patch", BASE + path + "?" + mask, { fields: toFields(obj) });
}

function createDoc(collection, obj) {
  const d = api("post", BASE + collection, { fields: toFields(obj) });
  return d.name.split("/").pop();
}

function activeSessions() {
  const rows = api("post", BASE.replace(/\/$/, "") + ":runQuery", {
    structuredQuery: {
      from: [{ collectionId: "sessions" }],
      where: { fieldFilter: { field: { fieldPath: "status" }, op: "EQUAL", value: { stringValue: "active" } } },
    },
  }) || [];
  return rows.filter(r => r.document).map(r => ({ id: r.document.name.split("/").pop(), s: fromFields(r.document.fields) }));
}

function fromValue(v) {
  if ("stringValue" in v) return v.stringValue;
  if ("integerValue" in v) return Number(v.integerValue);
  if ("doubleValue" in v) return v.doubleValue;
  if ("booleanValue" in v) return v.booleanValue;
  if ("timestampValue" in v) return v.timestampValue;
  if ("nullValue" in v) return null;
  return null;
}

function fromFields(f) {
  const o = {};
  Object.keys(f).forEach(k => (o[k] = fromValue(f[k])));
  return o;
}

function toFields(obj) {
  const f = {};
  Object.keys(obj).forEach(k => {
    const v = obj[k];
    if (v === null || v === undefined) f[k] = { nullValue: null };
    else if (v instanceof Date) f[k] = { timestampValue: v.toISOString() };
    else if (typeof v === "boolean") f[k] = { booleanValue: v };
    else if (typeof v === "number") f[k] = Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
    else f[k] = { stringValue: String(v) };
  });
  return f;
}

function fmt(t) {
  return t ? Utilities.formatDate(new Date(t), TZ, "yyyy/MM/dd HH:mm") : "";
}

function minutes(a, b) {
  return a && b ? Math.max(0, Math.round((new Date(b) - new Date(a)) / 60000)) : 0;
}

function fh(t) {
  return t ? '<span dir="ltr">' + fmt(t) + "</span>" : "";
}

function esc(s) {
  return String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function reply(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
