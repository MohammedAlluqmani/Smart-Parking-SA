export const RULES = {
  freeMinutes: 15,
  pricePerHour: 30,
  allowedHours: 3,
  reminderMin: 15,
  graceMin: 10,
  fixMin: 10,
  maxExtensions: 2,
  warningsPerMonth: 3,
};

export const MIN = 60 * 1000;

export function parkedMinutes(start, end) {
  return Math.max(0, Math.ceil((end - start) / MIN));
}

export function priceOf(x) {
  return typeof x?.price === "number" && x.price >= 0 ? x.price : RULES.pricePerHour;
}

export function amountFor(start, end, pricePerHour = RULES.pricePerHour) {
  const paid = parkedMinutes(start, end) - RULES.freeMinutes;
  return paid <= 0 ? 0 : Math.ceil(paid / 60) * pricePerHour;
}

const number = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });
export const money = { format: n => `${number.format(n || 0)} ريال` };

function count(n, one, two, few, many) {
  if (n === 1) return one;
  if (n === 2) return two;
  return n >= 3 && n <= 10 ? `${n} ${few}` : `${n} ${many}`;
}

export function duration(minutes) {
  const h = Math.floor(minutes / 60), m = minutes % 60;
  const hours = count(h, "ساعة", "ساعتين", "ساعات", "ساعة");
  const mins = count(m, "دقيقة", "دقيقتين", "دقائق", "دقيقة");
  if (!h) return m === 1 ? "دقيقة" : mins;
  return m ? `${hours} و${mins}` : hours;
}
