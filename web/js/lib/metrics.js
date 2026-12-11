// Derived series and summary statistics. Mirrors vfex/metrics.py so the web view, the Excel
// workbook and the email all show the same numbers:
//   Volatility           = sample standard deviation / average price
//   Total value traded   = sum(price x volume), US cents
//   Average daily volume = total volume / days on which shares traded
//   Average daily value  = total value / all trading days
import { parseISO, toISO } from "./format.js";

/** rows: [[iso, price, volume], ...] sorted by date -> day objects with change, MTD/YTD volume. */
export function buildDays(rows) {
  const days = [];
  let prev = null;
  for (const [date, price, rawVolume] of rows) {
    const volume = Math.round(rawVolume || 0);
    const sameMonth = prev && prev.date.slice(0, 7) === date.slice(0, 7);
    const sameYear = prev && prev.date.slice(0, 4) === date.slice(0, 4);
    const day = {
      date, price, volume,
      change: prev ? Math.round((price - prev.price) * 1e4) / 1e4 : null,
      pct: prev && prev.price ? price / prev.price - 1 : null,
      mtd: (sameMonth ? prev.mtd : 0) + volume,
      ytd: (sameYear ? prev.ytd : 0) + volume,
      value: price * volume,
    };
    days.push(day);
    prev = day;
  }
  return days;
}

const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
function median(xs) {
  const s = [...xs].sort((a, b) => a - b), m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
function stdev(xs) {
  if (xs.length < 2) return 0;
  const mu = mean(xs);
  return Math.sqrt(xs.reduce((a, x) => a + (x - mu) ** 2, 0) / (xs.length - 1));
}

/** Calendar-day window ending at the last day: the rolling "30-day" high/low. */
export function lastNDays(days, n) {
  if (!days.length) return [];
  const end = parseISO(days[days.length - 1].date);
  const start = new Date(end); start.setDate(start.getDate() - n);
  const startIso = toISO(start);
  return days.filter((d) => d.date > startIso);
}

/** Headline KPIs: always as of the latest trading day, over the full history. */
export function headline(days, target, { hiLoWindow = "30d" } = {}) {
  if (!days.length) return null;
  const last = days[days.length - 1], first = days[0];
  const win = hiLoWindow === "30d" ? lastNDays(days, 30) : days;
  const hi = win.reduce((a, d) => (d.price > a.price ? d : a));
  const lo = win.reduce((a, d) => (d.price < a.price ? d : a));
  return {
    asOf: last.date, firstDate: first.date, price: last.price,
    change: last.change, pct: last.pct, volume: last.volume, mtd: last.mtd, ytd: last.ytd,
    high: hi.price, highDate: hi.date, low: lo.price, lowDate: lo.date,
    periodReturn: last.price / first.price - 1,
    target, gap: target - last.price, gapPct: last.price / target - 1,
  };
}

/** Summary Statistics + Volume Analysis panels over any slice of days. */
export function stats(days) {
  if (!days.length) return null;
  const prices = days.map((d) => d.price);
  const traded = days.filter((d) => d.volume > 0);
  const tradedOrAll = traded.length ? traded : days;
  const mu = mean(prices), sd = stdev(prices);
  const totalVolume = days.reduce((a, d) => a + d.volume, 0);
  const totalValue = days.reduce((a, d) => a + d.value, 0);
  const volHi = tradedOrAll.reduce((a, d) => (d.volume > a.volume ? d : a));
  const volLo = tradedOrAll.reduce((a, d) => (d.volume < a.volume ? d : a));
  return {
    average: mu, median: median(prices), stdDev: sd,
    range: Math.max(...prices) - Math.min(...prices),
    volatility: mu ? sd / mu : 0,
    tradingDays: days.length,
    totalVolume, avgDailyVolume: totalVolume / tradedOrAll.length,
    highestVolume: volHi.volume, highestVolumeDate: volHi.date,
    lowestVolume: volLo.volume, lowestVolumeDate: volLo.date,
    totalValue, avgDailyValue: totalValue / days.length,
    from: days[0].date, to: days[days.length - 1].date,
  };
}

export const RANGES = [
  { id: "1M", label: "1M", title: "Last month" },
  { id: "3M", label: "3M", title: "Last 3 months" },
  { id: "YTD", label: "YTD", title: "Year to date" },
  { id: "ALL", label: "All", title: "Full history" },
];

/** Slice days for a range id, or a {from, to} custom range. */
export function sliceRange(days, range) {
  if (!days.length) return days;
  if (range && typeof range === "object") {
    return days.filter((d) => (!range.from || d.date >= range.from) && (!range.to || d.date <= range.to));
  }
  const last = parseISO(days[days.length - 1].date);
  const start = new Date(last);
  if (range === "1M") start.setMonth(start.getMonth() - 1);
  else if (range === "3M") start.setMonth(start.getMonth() - 3);
  else if (range === "YTD") { start.setMonth(0); start.setDate(0); }
  else return days;
  const iso = toISO(start);
  return days.filter((d) => d.date > iso);
}

/** Round up to 1/2/2.5/5 x 10^n: used for axis maxima. */
export function niceCeil(v) {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= v) return m * p;
  return 10 * p;
}

export function percentile(xs, q) {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const i = (s.length - 1) * q, lo = Math.floor(i), hi = Math.ceil(i);
  return s[lo] + (s[hi] - s[lo]) * (i - lo);
}
