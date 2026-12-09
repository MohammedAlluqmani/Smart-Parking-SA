const ORT_VERSION = "1.20.1";
const INPUT_SIZE = 640;

const SLOT_CONF = 0.25;
const CAR_CONF = 0.30;
const PLATE_CONF = 0.25;
const IOU = 0.45;
const OVERLAP_THRESHOLD = 0.25;
const SLOT_COVER = 0.3;
const SLOT_HINT_CONF = 0.4;
const OCCUPIED_SLOT_CLASSES = [1, 4];
const VEHICLE_CLASSES = [2, 3, 5, 7];

const DIGITS = "0123456789";
const SAUDI_LETTERS = "ABJDRSXTEGKLZNHUV";
const OCR_HEIGHTS = [160, 220];
const OCR_MODES = ["otsu", "adaptive", "strict"];
const OCR_ANGLES = [0, -4, 4];

let sessions = null;
let ocrChars = null;
let digitIdx = null;
let letterIdx = null;

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = src;
    s.onload = resolve;
    s.onerror = () => reject(new Error("Could not load " + src));
    document.head.appendChild(s);
  });
}

export async function loadModels(onProgress = () => {}) {
  if (sessions) return sessions;
  if (!window.ort) {
    await loadScript(`https://cdn.jsdelivr.net/npm/onnxruntime-web@${ORT_VERSION}/dist/ort.min.js`);
    ort.env.wasm.wasmPaths = `https://cdn.jsdelivr.net/npm/onnxruntime-web@${ORT_VERSION}/dist/`;
  }
  const opts = { executionProviders: ["wasm"], graphOptimizationLevel: "all" };
  onProgress("تحميل نموذج المواقف...");
  const slot = await ort.InferenceSession.create("models/slots.onnx", opts);
  onProgress("تحميل نموذج السيارات...");
  const car = await ort.InferenceSession.create("models/cars.onnx", opts);
  onProgress("تحميل نموذج اللوحات...");
  const plate = await ort.InferenceSession.create("models/plates.onnx", opts);
  onProgress("تحميل قارئ الحروف...");
  const ocr = await ort.InferenceSession.create("models/ocr.onnx", opts);
  ocrChars = await (await fetch("models/ocr_chars.json")).json();
  digitIdx = [0, ...[...DIGITS].map(c => ocrChars.indexOf(c) + 1)];
  letterIdx = [0, ...[...SAUDI_LETTERS].map(c => ocrChars.indexOf(c) + 1)];
  sessions = { slot, car, plate, ocr };
  return sessions;
}

function canvasFrom(source, sx = 0, sy = 0,
                    sw = source.naturalWidth || source.width,
                    sh = source.naturalHeight || source.height) {
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(sw));
  c.height = Math.max(1, Math.round(sh));
  c.getContext("2d").drawImage(source, sx, sy, sw, sh, 0, 0, c.width, c.height);
  return c;
}

function letterbox(source) {
  const scale = Math.min(INPUT_SIZE / source.width, INPUT_SIZE / source.height);
  const w = Math.round(source.width * scale);
  const h = Math.round(source.height * scale);
  const padX = Math.floor((INPUT_SIZE - w) / 2);
  const padY = Math.floor((INPUT_SIZE - h) / 2);

  const c = document.createElement("canvas");
  c.width = c.height = INPUT_SIZE;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.fillStyle = "rgb(114,114,114)";
  ctx.fillRect(0, 0, INPUT_SIZE, INPUT_SIZE);
  ctx.drawImage(source, padX, padY, w, h);

  const { data } = ctx.getImageData(0, 0, INPUT_SIZE, INPUT_SIZE);
  const area = INPUT_SIZE * INPUT_SIZE;
  const input = new Float32Array(3 * area);
  for (let i = 0; i < area; i++) {
    input[i] = data[i * 4] / 255;
    input[i + area] = data[i * 4 + 1] / 255;
    input[i + 2 * area] = data[i * 4 + 2] / 255;
  }
  return { input, scale, padX, padY };
}

function iou(a, b) {
  const x1 = Math.max(a[0], b[0]), y1 = Math.max(a[1], b[1]);
  const x2 = Math.min(a[2], b[2]), y2 = Math.min(a[3], b[3]);
  const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  const areaA = (a[2] - a[0]) * (a[3] - a[1]);
  const areaB = (b[2] - b[0]) * (b[3] - b[1]);
  return inter / (areaA + areaB - inter + 1e-9);
}

function nms(dets, threshold) {
  dets.sort((a, b) => b.score - a.score);
  const keep = [];
  for (const d of dets) {
    if (keep.every(k => iou(k.box, d.box) < threshold)) keep.push(d);
  }
  return keep;
}

async function detect(session, source, { conf, classes = null }) {
  const { input, scale, padX, padY } = letterbox(source);
  const tensor = new ort.Tensor("float32", input, [1, 3, INPUT_SIZE, INPUT_SIZE]);
  const out = await session.run({ [session.inputNames[0]]: tensor });
  const output = out[session.outputNames[0]];
  const [, rows, count] = output.dims;
  const d = output.data;
  const W = source.naturalWidth || source.width, H = source.naturalHeight || source.height;

  const dets = [];
  for (let i = 0; i < count; i++) {
    let best = 0, cls = -1;
    for (let c = 4; c < rows; c++) {
      if (classes && !classes.includes(c - 4)) continue;
      const s = d[c * count + i];
      if (s > best) { best = s; cls = c - 4; }
    }
    if (best < conf) continue;
    const cx = d[i], cy = d[count + i], w = d[2 * count + i], h = d[3 * count + i];
    const box = [
      Math.max(0, Math.round((cx - w / 2 - padX) / scale)),
      Math.max(0, Math.round((cy - h / 2 - padY) / scale)),
      Math.min(W, Math.round((cx + w / 2 - padX) / scale)),
      Math.min(H, Math.round((cy + h / 2 - padY) / scale)),
    ];
    if (box[2] - box[0] < 2 || box[3] - box[1] < 2) continue;
    dets.push({ cls, score: best, box });
  }
  return nms(dets, IOU);
}

function dropNested(dets, threshold = 0.6) {
  const keep = [];
  for (const d of [...dets].sort((a, b) => b.score - a.score)) {
    if (keep.every(k => intersection(k.box, d.box) / Math.min(area(k.box), area(d.box)) < threshold)) keep.push(d);
  }
  return keep;
}

function intersection([ax1, ay1, ax2, ay2], [bx1, by1, bx2, by2]) {
  const w = Math.min(ax2, bx2) - Math.max(ax1, bx1);
  const h = Math.min(ay2, by2) - Math.max(ay1, by1);
  return w > 0 && h > 0 ? w * h : 0;
}

const area = ([x1, y1, x2, y2]) => Math.max(1, (x2 - x1) * (y2 - y1));
const center = ([x1, y1, x2, y2]) => [(x1 + x2) / 2, (y1 + y2) / 2];
const inside = ([x, y], [x1, y1, x2, y2]) => x1 <= x && x <= x2 && y1 <= y && y <= y2;

function carInSlot(slot, carBox) {
  if (!intersection(slot, carBox)) return false;
  const overlap = intersection(slot, carBox) / area(slot);
  const bottom = [(carBox[0] + carBox[2]) / 2, carBox[3]];
  return inside(bottom, slot) || overlap >= OVERLAP_THRESHOLD;
}

function orderSlots(dets) {
  if (!dets.length) return dets;
  const heights = dets.map(d => d.box[3] - d.box[1]).sort((a, b) => a - b);
  const rowH = Math.max(1, heights[Math.floor(heights.length / 2)]);
  const key = d => [Math.round((d.box[1] + d.box[3]) / 2 / rowH), (d.box[0] + d.box[2]) / 2];
  return [...dets].sort((a, b) => {
    const [ra, xa] = key(a), [rb, xb] = key(b);
    return ra - rb || xa - xb;
  });
}

export function placeCar(carBox, slots) {
  if (!slots.length) return { slot: null, wrong: null };
  const bottom = [(carBox[0] + carBox[2]) / 2, carBox[3]];
  const scored = slots.map(s => ({
    id: s.id,
    cover: intersection(carBox, s.box) / area(s.box),
    contains: inside(bottom, s.box),
  })).sort((a, b) => b.cover - a.cover);

  const home = scored.find(s => s.contains) || (scored[0].cover >= SLOT_COVER ? scored[0] : null);
  const taken = scored.filter(s => s.cover >= SLOT_COVER);
  if (taken.length >= 2) return { slot: (home || taken[0]).id, wrong: "two_slots" };
  if (home) return { slot: home.id, wrong: null };
  if (scored[0].cover > 0) return { slot: scored[0].id, wrong: "on_line" };
  return { slot: null, wrong: null };
}

function slotForPlate(plateBox, slots) {
  const c = center(plateBox);
  const hit = slots.find(s => inside(c, s.box));
  if (hit) return hit.id;
  const below = slots
    .filter(s => s.box[0] <= c[0] && c[0] <= s.box[2])
    .sort((a, b) => Math.abs(center(a.box)[1] - c[1]) - Math.abs(center(b.box)[1] - c[1]));
  return below.length ? below[0].id : null;
}

const AR_LETTERS = { A: "ا", B: "ب", J: "ح", D: "د", R: "ر", S: "س", X: "ص", T: "ط", E: "ع", G: "ق", K: "ك", L: "ل", Z: "م", N: "ن", H: "هـ", U: "و", V: "ى" };
const AR_DIGITS = "٠١٢٣٤٥٦٧٨٩";

export function plateArabic(plate) {
  const m = /^(\d{1,4})(?: ([A-Z]{1,3}))?$/.exec((plate || "").trim());
  if (!m) return "";
  const digits = [...m[1]].map(d => AR_DIGITS[+d]).join("");
  const letters = m[2] ? [...m[2]].reverse().map(c => AR_LETTERS[c]) : [];
  if (letters.some(c => !c)) return "";
  return letters.length ? `${letters.join(" ")} ${digits}` : digits;
}

export function plateArabicTokens(plate) {
  const ar = plateArabic(plate);
  if (!ar) return [];
  const parts = ar.split(" ");
  const digits = parts.pop();
  return [digits, ...parts.reverse()];
}

export function plateKey(text) {
  return (text || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
}

export function cleanPlateText(pieces) {
  const digitGroups = [], letterGroups = [];
  for (const piece of pieces) {
    const compact = piece.toUpperCase().replace(/[^A-Z0-9]/g, "");
    digitGroups.push(...(compact.match(/\d+/g) || []));
    letterGroups.push(...(compact.match(/[A-Z]+/g) || []));
  }
  const digits = digitGroups.reduce((a, b) => (b.length > a.length ? b : a), "").slice(0, 4);
  if (!digits) return { plate: "", valid: false };

  let letters = "";
  for (const group of [...letterGroups].reverse()) {
    const valid = [...group].filter(ch => SAUDI_LETTERS.includes(ch)).join("");
    if (valid.length === 3) { letters = valid; break; }
  }
  if (!letters) {
    const joined = [...letterGroups.join("")].filter(ch => SAUDI_LETTERS.includes(ch)).join("");
    if (joined.length === 3) letters = joined;
  }
  if (!letters && letterGroups.length) {
    letters = letterGroups.reduce((a, b) => (b.length > a.length ? b : a), "").slice(0, 3);
  }

  const plate = `${digits} ${letters}`.trim();
  return { plate, valid: isSaudiPlate(plate) };
}

function isSaudiPlate(plate) {
  const m = /^(\d{1,4}) ([A-Z]{3})$/.exec(plate);
  return !!m && [...m[2]].every(ch => SAUDI_LETTERS.includes(ch));
}

function greyOf(canvas) {
  const { width: w, height: h } = canvas;
  const px = canvas.getContext("2d", { willReadFrequently: true }).getImageData(0, 0, w, h).data;
  const g = new Uint8Array(w * h);
  for (let i = 0; i < g.length; i++) {
    g[i] = Math.round(0.299 * px[i * 4] + 0.587 * px[i * 4 + 1] + 0.114 * px[i * 4 + 2]);
  }
  return g;
}

function otsu(grey) {
  const hist = new Array(256).fill(0);
  for (const v of grey) hist[v]++;
  let sum = 0;
  for (let i = 0; i < 256; i++) sum += i * hist[i];
  let sumB = 0, wB = 0, best = 0, threshold = 127;
  for (let t = 0; t < 256; t++) {
    wB += hist[t];
    if (!wB) continue;
    const wF = grey.length - wB;
    if (!wF) break;
    sumB += t * hist[t];
    const mB = sumB / wB, mF = (sum - sumB) / wF;
    const between = wB * wF * (mB - mF) ** 2;
    if (between > best) { best = between; threshold = t; }
  }
  return threshold;
}

function adaptive(grey, w, h, size, c) {
  const W1 = w + 1;
  const integral = new Float64Array(W1 * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) {
      row += grey[y * w + x];
      integral[(y + 1) * W1 + x + 1] = integral[y * W1 + x + 1] + row;
    }
  }
  const r = size >> 1;
  const black = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const y1 = Math.max(0, y - r), y2 = Math.min(h - 1, y + r);
    for (let x = 0; x < w; x++) {
      const x1 = Math.max(0, x - r), x2 = Math.min(w - 1, x + r);
      const n = (x2 - x1 + 1) * (y2 - y1 + 1);
      const s = integral[(y2 + 1) * W1 + x2 + 1] - integral[y1 * W1 + x2 + 1]
              - integral[(y2 + 1) * W1 + x1] + integral[y1 * W1 + x1];
      black[y * w + x] = grey[y * w + x] <= s / n - c ? 1 : 0;
    }
  }
  return black;
}

function binarize(source, targetH, mode) {
  const scale = targetH / Math.max(1, source.height);
  const w = Math.max(1, Math.round(source.width * scale)), h = targetH;
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(source, 0, 0, w, h);
  const grey = greyOf(c);

  let black;
  if (mode === "otsu") {
    const t = otsu(grey);
    black = new Uint8Array(w * h);
    for (let i = 0; i < grey.length; i++) black[i] = grey[i] > t ? 0 : 1;
  } else if (mode === "strict") {
    black = adaptive(grey, w, h, (Math.floor(h / 6)) | 1, 22);
  } else {
    black = adaptive(grey, w, h, (Math.floor(h / 4)) | 1, 10);
  }
  let dark = 0;
  for (const v of black) dark += v;
  if (dark / black.length > 0.6) for (let i = 0; i < black.length; i++) black[i] ^= 1;

  const pad = 20, W = w + 2 * pad, H = h + 2 * pad;
  const mask = new Uint8Array(W * H);
  for (let y = 0; y < h; y++) mask.set(black.subarray(y * w, (y + 1) * w), (y + pad) * W + pad);
  return { mask, W, H };
}

function findBlobs({ mask, W, H }) {
  const label = new Int32Array(W * H);
  const blobs = [];
  const stack = [];
  for (let start = 0; start < W * H; start++) {
    if (!mask[start] || label[start]) continue;
    const b = { x1: W, y1: H, x2: 0, y2: 0, n: 0, id: blobs.length + 1 };
    label[start] = b.id;
    stack.push(start);
    while (stack.length) {
      const i = stack.pop();
      const x = i % W, y = (i - x) / W;
      b.n++;
      if (x < b.x1) b.x1 = x;
      if (x > b.x2) b.x2 = x;
      if (y < b.y1) b.y1 = y;
      if (y > b.y2) b.y2 = y;
      if (x > 0 && mask[i - 1] && !label[i - 1]) { label[i - 1] = b.id; stack.push(i - 1); }
      if (x < W - 1 && mask[i + 1] && !label[i + 1]) { label[i + 1] = b.id; stack.push(i + 1); }
      if (y > 0 && mask[i - W] && !label[i - W]) { label[i - W] = b.id; stack.push(i - W); }
      if (y < H - 1 && mask[i + W] && !label[i + W]) { label[i + W] = b.id; stack.push(i + W); }
    }
    blobs.push(b);
  }
  const chars = [], bars = [];
  for (const b of blobs) {
    const w = b.x2 - b.x1 + 1, h = b.y2 - b.y1 + 1;
    const fill = b.n / (w * h);
    if (!(h > H * 0.12 && h < H * 0.8 && w < W * 0.2)) continue;
    if (h / w > 0.3 && h / w < 8 && fill > 0.1 && fill < 0.95) chars.push(b);
    else if (h / w >= 2.5 && fill >= 0.5 && w >= 2) bars.push(b);
  }
  return { chars, bars, label, W, H };
}

const median = values => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

function alignedBars(items, bars) {
  if (!items.length) return [];
  const mh = median(items.map(c => c.y2 - c.y1));
  const top = median(items.map(c => c.y1)), bottom = median(items.map(c => c.y2));
  return bars.filter(c => Math.abs(c.y1 - top) <= 0.2 * mh && Math.abs(c.y2 - bottom) <= 0.2 * mh);
}

function textRow(chars, bars = []) {
  const sorted = [...chars].sort((a, b) => (a.y1 + a.y2) - (b.y1 + b.y2));
  const rows = [];
  for (const c of sorted) {
    const cy = (c.y1 + c.y2) / 2, ch = c.y2 - c.y1;
    const row = rows.find(r => Math.abs(r.cy - cy) < ch * 0.4);
    if (row) {
      row.items.push(c);
      row.cy = row.items.reduce((s, i) => s + (i.y1 + i.y2) / 2, 0) / row.items.length;
    } else {
      rows.push({ cy, items: [c] });
    }
  }
  for (const r of rows) r.n = r.items.length + alignedBars(r.items, bars).length;
  const usable = rows.filter(r => r.n >= 2);
  if (!usable.length) return null;
  usable.sort((a, b) => b.n - a.n || b.cy - a.cy);
  return usable[0].items;
}

function splitGroups(row, bars = []) {
  const mh = median(row.map(c => c.y2 - c.y1));
  const kept = row.filter(c => {
    const h = c.y2 - c.y1;
    return h >= 0.55 * mh && h <= 1.5 * mh;
  });
  if (!kept.length) return [];
  kept.push(...alignedBars(kept, bars));
  kept.sort((a, b) => a.x1 - b.x1);
  const gaps = kept.slice(1).map((c, i) => c.x1 - kept[i].x2);
  const limit = Math.max(0.75 * mh, Math.min(1.3 * mh, 2.2 * (gaps.length ? median(gaps) : 0)));
  const groups = [];
  for (const c of kept) {
    const last = groups[groups.length - 1];
    if (last && c.x1 - last[last.length - 1].x2 <= limit) last.push(c);
    else groups.push([c]);
  }
  return groups;
}

function drawGroup(group, { label, W }) {
  const ids = new Set(group.map(c => c.id));
  const x1 = Math.min(...group.map(c => c.x1)), x2 = Math.max(...group.map(c => c.x2));
  const y1 = Math.min(...group.map(c => c.y1)), y2 = Math.max(...group.map(c => c.y2));
  const pad = Math.max(4, Math.round((y2 - y1) * 0.25));
  const out = document.createElement("canvas");
  out.width = x2 - x1 + 1 + 2 * pad;
  out.height = y2 - y1 + 1 + 2 * pad;
  const ctx = out.getContext("2d");
  const img = ctx.createImageData(out.width, out.height);
  img.data.fill(255);
  for (let y = y1; y <= y2; y++) {
    for (let x = x1; x <= x2; x++) {
      if (ids.has(label[y * W + x])) {
        const k = ((y - y1 + pad) * out.width + (x - x1 + pad)) * 4;
        img.data[k] = img.data[k + 1] = img.data[k + 2] = 0;
      }
    }
  }
  ctx.putImageData(img, 0, 0);
  return out;
}

async function recognize(canvas, allowed = null) {
  const h = 64;
  const w = Math.min(1600, Math.max(32, Math.ceil(h * canvas.width / canvas.height)));
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(canvas, 0, 0, w, h);
  const grey = greyOf(c);
  const input = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) input[i] = (grey[i] / 255 - 0.5) / 0.5;

  const out = await sessions.ocr.run({ image: new ort.Tensor("float32", input, [1, 1, h, w]) });
  const probs = out.probs;
  const [, steps, classes] = probs.dims;
  const candidates = allowed || [...Array(classes).keys()];
  let text = "", prev = 0, confSum = 0, count = 0;
  const confs = [];
  for (let t = 0; t < steps; t++) {
    let best = -1, idx = 0, total = 0;
    for (const k of candidates) {
      const p = probs.data[t * classes + k];
      total += p;
      if (p > best) { best = p; idx = k; }
    }
    if (idx !== prev && idx !== 0) {
      text += ocrChars[idx - 1];
      const p = allowed ? best / (total + 1e-9) : best;
      confSum += p;
      confs.push(p);
      count++;
    }
    prev = idx;
  }
  return { text: text.trim(), conf: count ? confSum / count : 0, confs };
}

function inkRange({ label, W }, c, fromFrac, toFrac) {
  const h = c.y2 - c.y1 + 1;
  let lo = Infinity, hi = -Infinity;
  for (let y = c.y1 + Math.floor(h * fromFrac); y <= c.y1 + Math.ceil(h * toFrac) - 1; y++) {
    for (let x = c.x1; x <= c.x2; x++) {
      if (label[y * W + x] === c.id) { if (x < lo) lo = x; if (x > hi) hi = x; }
    }
  }
  return hi >= lo ? [lo, hi] : null;
}

function strokeShape(c, blobs) {
  if (blobs.bars.includes(c)) return "one";
  const w = c.x2 - c.x1 + 1, h = c.y2 - c.y1 + 1;
  if (w / h < 0.3) return "one";
  const top = inkRange(blobs, c, 0, 0.2), bottom = inkRange(blobs, c, 0.75, 1);
  if (!top || !bottom) return "";
  const bottomNarrow = bottom[1] - bottom[0] + 1 <= 0.5 * w;
  const reach = (top[1] - bottom[1]) / w;
  if (bottomNarrow && reach >= 0.3) return "seven";
  if (bottomNarrow && reach <= 0.1) return "one";
  return "";
}

async function fixOnesAndSevens(read, group, blobs, allowed) {
  if (allowed !== digitIdx || read.text.length !== group.length || !/[17]/.test(read.text)) return read;
  const sorted = [...group].sort((a, b) => a.x1 - b.x1);
  const noOne = allowed.filter(k => ocrChars[k - 1] !== "1");
  let text = "";
  for (let i = 0; i < sorted.length; i++) {
    const ch = read.text[i], c = sorted[i];
    const shape = ch === "1" || ch === "7" ? strokeShape(c, blobs) : "";
    if (ch === "7" && shape === "one") { text += "1"; continue; }
    if (ch === "1" && shape === "seven") {
      const alt = await recognize(drawGroup([c], blobs), noOne);
      if (alt.text === "7") { text += "7"; continue; }
    }
    text += ch;
  }
  return { text, conf: read.conf };
}

async function readGroup(group, blobs, allowed, expected) {
  return fixOnesAndSevens(await readGroupRaw(group, blobs, allowed, expected), group, blobs, allowed);
}

async function readGroupRaw(group, blobs, allowed, expected) {
  const whole = await recognize(drawGroup(group, blobs), allowed);
  const hasBar = group.some(c => blobs.bars.includes(c));
  if (whole.text.length === expected && !hasBar && allowed === letterIdx && group.length === expected) {
    const sorted = [...group].sort((a, b) => a.x1 - b.x1);
    let text = "", conf = 0;
    for (let i = 0; i < sorted.length; i++) {
      const one = await recognize(drawGroup([sorted[i]], blobs), allowed);
      const keep = one.text.length !== 1 || one.text === whole.text[i] || one.conf <= (whole.confs[i] ?? 0);
      text += keep ? whole.text[i] : one.text;
      conf += keep ? (whole.confs[i] ?? whole.conf) : one.conf;
    }
    return { text, conf: conf / sorted.length };
  }
  if ((whole.text.length === expected && !hasBar) || group.length !== expected) return whole;
  const singles = [];
  for (const c of group) singles.push(await recognize(drawGroup([c], blobs), allowed));
  if (!singles.every(s => s.text.length === 1)) return whole;
  return { text: singles.map(s => s.text).join(""), conf: singles.reduce((a, s) => a + s.conf, 0) / singles.length };
}

const digitScore = d => d.conf * (1 + 0.3 * (d.text.length - 1));

async function readParts(source, targetH, mode) {
  const blobs = findBlobs(binarize(source, targetH, mode));
  const row = textRow(blobs.chars, blobs.bars);
  if (!row) return null;
  const groups = splitGroups(row, blobs.bars);
  const skew = rowSkew(row);
  let digits = null, letters = null;
  for (let i = 0; i < groups.length; i++) {
    if (groups[i].length > 5) continue;
    const d = await readGroup(groups[i], blobs, digitIdx, Math.min(4, groups[i].length));
    if (!d.text || d.text.length > 4) continue;
    let pairFound = false;
    for (const g of groups.slice(i + 1)) {
      if (g.length > 5) continue;
      const l = await readGroup(g, blobs, letterIdx, 3);
      if (l.text.length !== 3) continue;
      pairFound = true;
      if (!letters || digitScore(d) + l.conf > digitScore(digits) + letters.conf) { digits = d; letters = l; }
    }
    if (!pairFound && !letters && (!digits || digitScore(d) > digitScore(digits))) digits = d;
  }
  if (!letters) {
    for (const g of groups) {
      if (g.length < 4 || g.length > 7) continue;
      const d = await readGroup(g.slice(0, g.length - 3), blobs, digitIdx, g.length - 3);
      const l = await readGroup(g.slice(-3), blobs, letterIdx, 3);
      if (!d.text || d.text.length > 4 || l.text.length !== 3) continue;
      if (!letters || digitScore(d) + l.conf > digitScore(digits) + letters.conf) { digits = d; letters = l; }
    }
  }
  return { digits, letters, skew };
}

function rowSkew(row) {
  if (row.length < 3) return 0;
  const xs = row.map(c => (c.x1 + c.x2) / 2), ys = row.map(c => c.y2);
  const mx = xs.reduce((a, b) => a + b, 0) / xs.length, my = ys.reduce((a, b) => a + b, 0) / ys.length;
  let num = 0, den = 0;
  for (let i = 0; i < xs.length; i++) { num += (xs[i] - mx) * (ys[i] - my); den += (xs[i] - mx) ** 2; }
  return den ? -Math.atan(num / den) * 180 / Math.PI : 0;
}

function rotated(source, deg) {
  const c = document.createElement("canvas");
  c.width = source.width;
  c.height = source.height;
  const ctx = c.getContext("2d");
  ctx.drawImage(source, 0, 0);
  ctx.translate(c.width / 2, c.height / 2);
  ctx.rotate(deg * Math.PI / 180);
  ctx.drawImage(source, -c.width / 2, -c.height / 2);
  return c;
}

function scaledGrey(source, targetH) {
  const scale = targetH / Math.max(1, source.height);
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(source.width * scale));
  c.height = targetH;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(source, 0, 0, c.width, c.height);
  return { canvas: c, grey: greyOf(c), w: c.width, h: c.height };
}

function estimateSkew(source) {
  const { grey, w, h } = scaledGrey(source, 120);
  const pts = [];
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const gy = grey[(y + 1) * w + x] - grey[(y - 1) * w + x];
      const gx = grey[y * w + x + 1] - grey[y * w + x - 1];
      if (Math.abs(gy) > 30 && Math.abs(gy) > 1.5 * Math.abs(gx)) pts.push(x, y);
    }
  }
  if (pts.length < 40) return 0;
  let bestDeg = 0, bestScore = -1;
  for (let deg = -12; deg <= 12; deg += 0.5) {
    const m = Math.tan(deg * Math.PI / 180);
    const bins = new Float64Array(h * 3);
    for (let i = 0; i < pts.length; i += 2) {
      const b = Math.round(pts[i + 1] - pts[i] * m + h);
      if (b >= 0 && b < bins.length) bins[b]++;
    }
    let score = 0;
    for (const v of bins) score += v * v;
    if (score > bestScore) { bestScore = score; bestDeg = deg; }
  }
  return -bestDeg;
}

function solveHomography(src, dst) {
  const A = [], b = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = src[i], [u, v] = dst[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v);
  }
  for (let c = 0; c < 8; c++) {
    let p = c;
    for (let r = c + 1; r < 8; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    [A[c], A[p]] = [A[p], A[c]]; [b[c], b[p]] = [b[p], b[c]];
    if (Math.abs(A[c][c]) < 1e-9) return null;
    for (let r = 0; r < 8; r++) {
      if (r === c) continue;
      const f = A[r][c] / A[c][c];
      for (let k = c; k < 8; k++) A[r][k] -= f * A[c][k];
      b[r] -= f * b[c];
    }
  }
  return [...b.map((v, i) => v / A[i][i]), 1];
}

function rectify(plate) {
  const { grey, w, h } = scaledGrey(plate, 120);
  const t = otsu(grey);
  const seen = new Uint8Array(w * h);
  let best = null;
  for (let s = 0; s < w * h; s++) {
    if (seen[s] || grey[s] <= t) continue;
    const comp = { n: 0, tl: [0, 0, Infinity], br: [0, 0, -Infinity], tr: [0, 0, -Infinity], bl: [0, 0, Infinity], x1: w, x2: 0, y1: h, y2: 0 };
    const stack = [s];
    seen[s] = 1;
    while (stack.length) {
      const i = stack.pop(), x = i % w, y = (i - x) / w;
      comp.n++;
      if (x + y < comp.tl[2]) comp.tl = [x, y, x + y];
      if (x + y > comp.br[2]) comp.br = [x, y, x + y];
      if (x - y > comp.tr[2]) comp.tr = [x, y, x - y];
      if (x - y < comp.bl[2]) comp.bl = [x, y, x - y];
      if (x < comp.x1) comp.x1 = x; if (x > comp.x2) comp.x2 = x;
      if (y < comp.y1) comp.y1 = y; if (y > comp.y2) comp.y2 = y;
      for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < h - 1 ? i + w : -1]) {
        if (j >= 0 && !seen[j] && grey[j] > t) { seen[j] = 1; stack.push(j); }
      }
    }
    if (!best || comp.n > best.n) best = comp;
  }
  if (!best || (best.x2 - best.x1) * (best.y2 - best.y1) < 0.3 * w * h) return null;
  if (best.x1 <= 0 && best.y1 <= 0 && best.x2 >= w - 1 && best.y2 >= h - 1) return null;
  const quad = [best.tl, best.tr, best.br, best.bl].map(([x, y]) => [x, y]);
  const len = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  const top = len(quad[0], quad[1]), bottom = len(quad[3], quad[2]);
  const left = len(quad[0], quad[3]), right = len(quad[1], quad[2]);
  if (Math.min(top, bottom) < 0.5 * Math.max(top, bottom) || Math.min(left, right) < 0.5 * Math.max(left, right)) return null;
  const aspect = (top + bottom) / (left + right);
  if (aspect < 1.4 || aspect > 6) return null;
  const off = Math.max(Math.abs(left - right) / Math.max(left, right), Math.abs(quad[0][1] - quad[1][1]) / h, Math.abs(quad[3][1] - quad[2][1]) / h);
  if (off < 0.04) return null;
  const k = plate.height / h;
  const outH = Math.max(40, Math.round(Math.max(left, right) * k)), outW = Math.round(outH * aspect);
  const Hm = solveHomography([[0, 0], [outW, 0], [outW, outH], [0, outH]], quad.map(([x, y]) => [x * k, y * k]));
  if (!Hm) return null;
  const sw = plate.width, sh = plate.height;
  const src = plate.getContext("2d", { willReadFrequently: true }).getImageData(0, 0, sw, sh).data;
  const out = document.createElement("canvas");
  out.width = outW; out.height = outH;
  const ctx = out.getContext("2d");
  const img = ctx.createImageData(outW, outH);
  for (let y = 0; y < outH; y++) {
    for (let x = 0; x < outW; x++) {
      const d = Hm[6] * x + Hm[7] * y + Hm[8];
      const u = (Hm[0] * x + Hm[1] * y + Hm[2]) / d, v = (Hm[3] * x + Hm[4] * y + Hm[5]) / d;
      const x0 = Math.max(0, Math.min(sw - 2, Math.floor(u))), y0 = Math.max(0, Math.min(sh - 2, Math.floor(v)));
      const fx = Math.max(0, Math.min(1, u - x0)), fy = Math.max(0, Math.min(1, v - y0));
      const o = (y * outW + x) * 4;
      for (let ch = 0; ch < 3; ch++) {
        const p = (yy, xx) => src[(yy * sw + xx) * 4 + ch];
        img.data[o + ch] = (p(y0, x0) * (1 - fx) + p(y0, x0 + 1) * fx) * (1 - fy) + (p(y0 + 1, x0) * (1 - fx) + p(y0 + 1, x0 + 1) * fx) * fy;
      }
      img.data[o + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return out;
}

async function legacyRead(plateCanvas) {
  const w = plateCanvas.width, h = plateCanvas.height;
  const raws = [];
  const blobs = findBlobs(binarize(plateCanvas, 220, "otsu"));
  const row = textRow(blobs.chars, blobs.bars);
  if (row) raws.push((await recognize(drawGroup(row, blobs))).text);
  raws.push((await recognize(canvasFrom(plateCanvas, 0, Math.floor(h * 0.45), w, Math.ceil(h * 0.55)))).text);
  raws.push((await recognize(plateCanvas)).text);
  let best = { raw: "", plate: "", valid: false };
  for (const raw of raws) {
    const { plate, valid } = cleanPlateText(raw.split(" "));
    if (!plate) continue;
    if (valid) return { raw, plate, valid };
    if (!best.plate) best = { raw, plate, valid };
  }
  return best;
}

async function readPlate(plateCanvas) {
  const digitVotes = new Map(), letterVotes = new Map(), pairVotes = new Map();
  const vote = (map, key, value) => map.set(key, (map.get(key) || 0) + value);

  const skew = estimateSkew(plateCanvas);
  const angles = Math.abs(skew) > 1.5 ? [skew, ...OCR_ANGLES] : [...OCR_ANGLES];
  const flat = rectify(plateCanvas);
  if (flat) {
    for (const h of OCR_HEIGHTS) {
      for (const mode of OCR_MODES) {
        const res = await readParts(flat, h, mode);
        if (!res) continue;
        if (res.digits) vote(digitVotes, res.digits.text, digitScore(res.digits));
        if (res.letters) vote(letterVotes, res.letters.text, res.letters.conf);
        if (res.digits && res.letters) vote(pairVotes, `${res.digits.text} ${res.letters.text}`, 1);
      }
    }
  }
  const settled = () => [...pairVotes.entries()].some(([k, v]) => v >= 4 || (v >= 3 && /^\d{4} /.test(k)));
  for (let a = 0; a < angles.length; a++) {
    const angle = angles[a];
    if (a > 0 && settled()) break;
    const source = angle ? rotated(plateCanvas, angle) : plateCanvas;
    for (const h of OCR_HEIGHTS) {
      for (const mode of OCR_MODES) {
        const res = await readParts(source, h, mode);
        if (!res) continue;
        if (a === 0 && Math.abs(res.skew) > 1.5 && !angles.some(v => Math.abs(v - (angle + res.skew)) < 1)) angles.splice(1, 0, angle + res.skew);
        if (res.digits) vote(digitVotes, res.digits.text, digitScore(res.digits));
        if (res.letters) vote(letterVotes, res.letters.text, res.letters.conf);
        if (res.digits && res.letters) vote(pairVotes, `${res.digits.text} ${res.letters.text}`, 1);
      }
    }
  }

  const top = map => [...map.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || "";
  const digits = top(digitVotes), letters = top(letterVotes);
  if (digits && letters) {
    const plate = `${digits} ${letters}`;
    return { raw: plate, plate, valid: isSaudiPlate(plate) };
  }
  const legacy = await legacyRead(plateCanvas);
  if (legacy.valid || !digits) return legacy;
  return { raw: digits, plate: digits, valid: false };
}

function expandedCrop(source, [x1, y1, x2, y2], margin = 0.08) {
  const W = source.naturalWidth || source.width, H = source.naturalHeight || source.height;
  const mx = (x2 - x1) * margin, my = (y2 - y1) * margin;
  const ax = Math.max(0, x1 - mx), ay = Math.max(0, y1 - my);
  return canvasFrom(source, ax, ay, Math.min(W, x2 + mx) - ax, Math.min(H, y2 + my) - ay);
}

function drawBox(ctx, [x1, y1, x2, y2], color, label, lw, below) {
  ctx.strokeStyle = color;
  ctx.lineWidth = lw;
  ctx.strokeRect(x1, y1, x2 - x1, y2 - y1);
  if (label) {
    ctx.fillStyle = color;
    ctx.fillText(label, x1, Math.max(lw * 8, y1 - lw * 2));
  }
  if (below && below.length) {
    ctx.save();
    ctx.fillStyle = color;
    ctx.direction = "ltr";
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    const gap = ctx.measureText(" ").width;
    let x = x1;
    for (const t of below) {
      for (const ch of t) {
        ctx.fillText(ch, x, y2 + lw * 2);
        x += ctx.measureText(ch).width;
      }
      x += gap;
    }
    ctx.restore();
  }
}

const isForeground = ([x1, , x2, y2], W, H) => x2 - x1 >= 0.12 * W && y2 >= 0.45 * H && x1 > 0.01 * W && x2 < 0.99 * W;

function slidingExtreme(src, w, h, k, pickMin, horizontal) {
  const out = new Int16Array(w * h);
  const r = k >> 1;
  const n = horizontal ? w : h, lines = horizontal ? h : w;
  for (let l = 0; l < lines; l++) {
    for (let i = 0; i < n; i++) {
      let best = pickMin ? 32767 : -32768;
      const a = Math.max(0, i - r), b = Math.min(n - 1, i + r);
      for (let j = a; j <= b; j++) {
        const v = horizontal ? src[l * w + j] : src[j * w + l];
        if (pickMin ? v < best : v > best) best = v;
      }
      out[horizontal ? l * w + i : i * w + l] = best;
    }
  }
  return out;
}

function paintMask(canvas) {
  const w = canvas.width, h = canvas.height;
  const px = canvas.getContext("2d", { willReadFrequently: true }).getImageData(0, 0, w, h).data;
  const V = new Int16Array(w * h), S = new Uint8Array(w * h), Hh = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const r = px[i * 4], g = px[i * 4 + 1], b = px[i * 4 + 2];
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
    V[i] = mx;
    S[i] = mx ? Math.round(255 * d / mx) : 0;
    let hue = 0;
    if (d) {
      if (mx === r) hue = 60 * (((g - b) / d) % 6);
      else if (mx === g) hue = 60 * ((b - r) / d + 2);
      else hue = 60 * ((r - g) / d + 4);
      if (hue < 0) hue += 360;
    }
    Hh[i] = Math.round(hue / 2);
  }
  const k = Math.max(9, Math.floor(w / 45)) | 1;
  const eroded = slidingExtreme(slidingExtreme(V, w, h, k, true, true), w, h, k, true, false);
  const opened = slidingExtreme(slidingExtreme(eroded, w, h, k, false, true), w, h, k, false, false);
  const mask = new Uint8Array(w * h);
  const top = Math.floor(h * 0.4);
  for (let y = top; y < h - k; y++) {
    for (let x = k; x < w - k; x++) {
      const i = y * w + x;
      const yellow = Hh[i] >= 12 && Hh[i] <= 38 && S[i] > 80 && V[i] > 90;
      if (V[i] - opened[i] > 40 && (S[i] < 70 || yellow)) mask[i] = 1;
    }
  }
  return { mask, w, h };
}

function findDividers({ mask, w }, yref, ch, cw) {
  const pts = [];
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i]) continue;
    const y = Math.floor(i / w);
    if (y >= yref - 0.45 * ch && y <= yref + 0.45 * ch) pts.push(i % w, y);
  }
  const cands = [];
  for (let deg = -64; deg <= 64; deg += 2) {
    const t = Math.tan(deg * Math.PI / 180);
    const bins = new Map();
    for (let p = 0; p < pts.length; p += 2) {
      const x0 = pts[p] + (yref - pts[p + 1]) * t;
      if (x0 < -0.05 * w || x0 > 1.05 * w) continue;
      const b = Math.round(x0 / 3);
      bins.set(b, (bins.get(b) || 0) + 1);
    }
    for (const [b, c] of bins) if (c >= 0.45 * ch) cands.push({ votes: c / Math.sqrt(1 + t * t), x: b * 3, deg });
  }
  cands.sort((a, b) => b.votes - a.votes);
  const best = cands.length ? cands[0].votes : 0;
  const out = [];
  for (const c of cands) {
    if (c.votes < 0.2 * best) break;
    if (out.every(o => Math.abs(o.x - c.x) > 0.2 * cw)) out.push(c);
  }
  return out.map(o => o.x).sort((a, b) => a - b);
}

function lineSlots(frame, carBoxes, fg) {
  const s = 900 / Math.max(frame.width, frame.height);
  const small = document.createElement("canvas");
  small.width = Math.round(frame.width * s);
  small.height = Math.round(frame.height * s);
  const sctx = small.getContext("2d", { willReadFrequently: true });
  sctx.imageSmoothingQuality = "high";
  sctx.drawImage(frame, 0, 0, small.width, small.height);
  const pm = paintMask(small);
  for (const b of carBoxes) {
    const [x1, y1, x2, y2] = b.map(v => Math.round(v * s));
    const yEnd = y2 - Math.round((y2 - y1) * 0.04);
    for (let y = Math.max(0, y1); y < Math.min(pm.h, yEnd); y++) {
      pm.mask.fill(0, y * pm.w + Math.max(0, x1), y * pm.w + Math.min(pm.w, x2));
    }
  }
  const fgs = fg.map(b => b.map(v => v * s));
  const med = vals => [...vals].sort((a, b) => a - b)[Math.floor(vals.length / 2)];
  const cw = med(fgs.map(b => b[2] - b[0])), ch = med(fgs.map(b => b[3] - b[1])), yref = med(fgs.map(b => b[3]));
  const dx = findDividers(pm, yref, ch, cw);
  const spans = [];
  for (let i = 0; i + 1 < dx.length; i++) {
    const width = dx[i + 1] - dx[i];
    if (width >= 0.55 * cw && width <= 2.2 * cw) spans.push([dx[i], dx[i + 1]]);
  }
  for (const b of fgs) {
    const c = (b[0] + b[2]) / 2;
    if (spans.some(([l, r]) => l <= c && c <= r)) continue;
    const right = dx.filter(d => d > c), left = dx.filter(d => d < c);
    if (right.length && right[0] - c <= 1.1 * cw) {
      const r = right[0];
      spans.push([Math.max(left.length ? left[left.length - 1] : -Infinity, 2 * c - r), r]);
    } else if (left.length && c - left[left.length - 1] <= 1.1 * cw) {
      const l = left[left.length - 1];
      spans.push([l, Math.min(right.length ? right[0] : Infinity, 2 * c - l)]);
    }
  }
  const top = Math.min(...fgs.map(b => b[1]));
  const bottom = Math.min(pm.h, yref + 0.12 * ch);
  return spans.sort((a, b) => a[0] - b[0]).map(([l, r]) => ({
    cls: -1, score: 1,
    box: [Math.max(0, l), top, Math.min(pm.w, r), bottom].map(v => Math.round(v / s)),
  }));
}

function drawSummary(ctx, frame, total, occupied) {
  const fs = Math.max(16, Math.round(Math.max(frame.width, frame.height) / 34));
  const pad = Math.round(fs * 0.5);
  const lines = [[`Total Slots: ${total}`, "#ffffff"], [`Occupied: ${occupied}`, "#ef4444"], [`Empty: ${total - occupied}`, "#22c55e"]];
  ctx.font = `bold ${fs}px sans-serif`;
  const w = Math.max(...lines.map(([t]) => ctx.measureText(t).width)) + 2 * pad;
  ctx.fillStyle = "rgba(0,0,0,0.75)";
  ctx.fillRect(0, 0, w, lines.length * fs * 1.35 + pad);
  ctx.textBaseline = "top";
  lines.forEach(([t, c], i) => { ctx.fillStyle = c; ctx.fillText(t, pad, pad + i * fs * 1.35); });
}

export async function analyzeImage(image, onProgress = () => {}) {
  const m = await loadModels(onProgress);
  const frame = canvasFrom(image);
  const W = frame.width, H = frame.height;

  onProgress("كشف المواقف والسيارات...");
  const modelSlots = await detect(m.slot, frame, { conf: SLOT_CONF });
  const carBoxes = (await detect(m.car, frame, { conf: CAR_CONF, classes: VEHICLE_CLASSES })).map(d => d.box);
  const fg = carBoxes.filter(b => isForeground(b, W, H));

  let slotDets = modelSlots, slotSource = "model";
  if (fg.length && !fg.every(c => modelSlots.some(s => carInSlot(s.box, c)))) {
    const fromLines = lineSlots(frame, carBoxes, fg);
    if (fromLines.length) { slotDets = fromLines; slotSource = "lines"; }
  }
  slotDets = orderSlots(slotDets);

  const slots = slotDets.map(({ box, cls, score }, i) => {
    const byCar = carBoxes.some(c => carInSlot(box, c));
    const touched = carBoxes.some(c => intersection(box, c) > 0);
    const occupied = byCar || (!touched && OCCUPIED_SLOT_CLASSES.includes(cls) && score >= SLOT_HINT_CONF);
    return { id: i + 1, status: occupied ? "occupied" : "empty", box };
  });

  onProgress("قراءة اللوحات...");
  const plates = [];
  const add = (entry) => {
    const same = plates.find(p => p.plate_key && p.plate_key === entry.plate_key);
    if (same) {
      if (!same.valid_format && entry.valid_format) Object.assign(same, entry);
      return;
    }
    plates.push(entry);
  };
  const drawn = [];

  for (const [carIndex, carBox] of carBoxes.entries()) {
    const main = fg.includes(carBox) || !fg.length;
    const place = main ? placeCar(carBox, slots) : { slot: null, wrong: null };
    if (main) drawn.push([carBox, place.wrong]);
    const [cx1, cy1, cx2, cy2] = carBox;
    if (cx2 - cx1 < 4 || cy2 - cy1 < 4) continue;
    const carCrop = canvasFrom(frame, cx1, cy1, cx2 - cx1, cy2 - cy1);

    for (const { box: [px1, py1, px2, py2] } of dropNested(await detect(m.plate, carCrop, { conf: PLATE_CONF }))) {
      if (px2 - px1 < 4 || py2 - py1 < 4) continue;
      const { raw, plate, valid } = await readPlate(expandedCrop(carCrop, [px1, py1, px2, py2]));
      const box = [cx1 + px1, cy1 + py1, cx1 + px2, cy1 + py2];
      if (main || valid) drawn.push([box, null, plate]);
      add({ car: carIndex + 1, plate, plate_ar: plateArabic(plate), plate_key: plateKey(plate), raw_text: raw, valid_format: valid, box,
            slot: place.slot, wrong: place.wrong });
    }
  }

  const missedCars = !carBoxes.length || slots.some(s => s.status === "occupied" && !carBoxes.some(c => carInSlot(s.box, c)));
  if (missedCars) {
    for (const { box } of dropNested(await detect(m.plate, frame, { conf: PLATE_CONF }))) {
      const [x1, y1, x2, y2] = box;
      if (x2 - x1 < 4 || y2 - y1 < 4) continue;
      if (carBoxes.some(c => inside(center(box), c))) continue;
      const { raw, plate, valid } = await readPlate(expandedCrop(frame, box));
      drawn.push([box, null, plate]);
      add({ car: plates.length + 1, plate, plate_ar: plateArabic(plate), plate_key: plateKey(plate), raw_text: raw, valid_format: valid, box,
            slot: slotForPlate(box, slots), wrong: null });
    }
  }

  const annotated = canvasFrom(frame);
  const ctx = annotated.getContext("2d");
  const lw = Math.max(2, Math.round(W / 400));
  ctx.font = `bold ${Math.max(14, Math.round(Math.max(W, H) / 55))}px sans-serif`;
  ctx.textBaseline = "bottom";
  for (const s of slots) drawBox(ctx, s.box, s.status === "occupied" ? "#ef4444" : "#22c55e", `Slot ${s.id}: ${s.status === "occupied" ? "Occupied" : "Empty"}`, lw + 1);
  for (const [box, wrong, plate] of drawn) {
    if (plate !== undefined) drawBox(ctx, box, "#d946ef", plate, lw, plateArabicTokens(plate));
    else drawBox(ctx, box, wrong ? "#f59e0b" : "#2563eb", wrong ? "Wrong parking" : "", lw);
  }
  const occupied = slots.filter(s => s.status === "occupied").length;
  drawSummary(ctx, frame, slots.length, occupied);

  const summary = {
    total_slots: slots.length,
    occupied,
    empty: slots.length - occupied,
    cars_detected: Math.max(fg.length || carBoxes.length, occupied),
    slot_source: slotSource,
  };
  return { summary, slots, plates, annotated };
}
