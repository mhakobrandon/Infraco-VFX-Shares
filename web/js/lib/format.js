// Number and date formatting shared by every view (matches the Excel workbook's formats).

const intFmt = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTHS_LONG = ["January", "February", "March", "April", "May", "June", "July", "August",
  "September", "October", "November", "December"];
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

export const cents = (v) => (v == null || Number.isNaN(v) ? "—" : v.toFixed(2));
export const int = (v) => (v == null || Number.isNaN(v) ? "—" : intFmt.format(Math.round(v)));
export const pct = (frac, digits = 2) =>
  frac == null || Number.isNaN(frac) ? "n/a" : `${frac > 0 ? "+" : frac < 0 ? "−" : ""}${Math.abs(frac * 100).toFixed(digits)}%`;
export const signed = (v, digits = 2) =>
  v == null || Number.isNaN(v) ? "—" : `${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(v).toFixed(digits)}`;

/** 171,772,266 -> "171.8M", 29,751 -> "29.8K" (axis ticks and callouts only). */
export function compact(v) {
  const a = Math.abs(v);
  if (a >= 1e9) return `${+(v / 1e9).toFixed(1)}B`;
  if (a >= 1e6) return `${+(v / 1e6).toFixed(1)}M`;
  if (a >= 1e3) return `${+(v / 1e3).toFixed(a >= 1e4 ? 0 : 1)}K`;
  return String(Math.round(v));
}

/** "2026-12-08" -> Date at local midnight (never parse ISO dates with new Date(str): that is UTC). */
export function parseISO(iso) {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, m - 1, d);
}
export const toISO = (dt) =>
  `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}-${String(dt.getDate()).padStart(2, "0")}`;

export const shortDate = (iso) => { const d = parseISO(iso); return `${String(d.getDate()).padStart(2, "0")} ${MONTHS[d.getMonth()]}`; };
export const mediumDate = (iso) => { const d = parseISO(iso); return `${String(d.getDate()).padStart(2, "0")} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`; };
export const longDate = (iso) => { const d = parseISO(iso); return `${String(d.getDate()).padStart(2, "0")} ${MONTHS_LONG[d.getMonth()]} ${d.getFullYear()}`; };
export const weekdayDate = (iso) => { const d = parseISO(iso); return `${WEEKDAYS[d.getDay()]} ${longDate(iso)}`; };
export const monthYear = (iso) => { const d = parseISO(iso); return `${MONTHS[d.getMonth()]} ${d.getFullYear()}`; };

export function relativeTime(ms) {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60), h = Math.floor(m / 60), d = Math.floor(h / 24);
  if (d > 0) return `${d}d ${h % 24}h`;
  if (h > 0) return `${h}h ${m % 60}m`;
  return `${m}m ${s % 60}s`;
}

export function trendClass(v) {
  if (v == null || Math.abs(v) < 1e-12) return "flat";
  return v > 0 ? "up" : "down";
}
