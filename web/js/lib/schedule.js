// Schedule maths in an arbitrary IANA time zone, using only Intl (no date library).

export const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
export const DAY_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

const PINNED = ["Africa/Harare", "Africa/Johannesburg", "Africa/Lusaka", "Africa/Nairobi", "Africa/Lagos",
  "Europe/London", "UTC", "America/New_York", "Asia/Dubai"];

const fmtCache = new Map();
function partsIn(date, tz) {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "numeric",
      day: "numeric", hour: "numeric", minute: "numeric", second: "numeric", weekday: "short" });
    fmtCache.set(tz, f);
  }
  const p = Object.fromEntries(f.formatToParts(date).map((x) => [x.type, x.value]));
  return { y: +p.year, m: +p.month, d: +p.day, h: +p.hour % 24, mi: +p.minute, s: +p.second,
           wd: DAY_SHORT.indexOf(p.weekday) };
}

/** Milliseconds the zone is ahead of UTC at instant `date`. */
export function offsetMs(date, tz) {
  const p = partsIn(date, tz);
  return Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi, p.s) - Math.floor(date.getTime() / 1000) * 1000;
}

/** Wall-clock time in tz -> Date (exact instant). */
export function zonedToDate(y, m, d, h, mi, tz) {
  const guess = Date.UTC(y, m - 1, d, h, mi);
  let t = guess - offsetMs(new Date(guess), tz);
  const off2 = offsetMs(new Date(t), tz);
  if (guess - off2 !== t) t = guess - off2;     // crossed a DST boundary
  return new Date(t);
}

export function offsetLabel(tz, at = new Date()) {
  try {
    const mins = Math.round(offsetMs(at, tz) / 60000);
    const sign = mins < 0 ? "−" : "+";
    const a = Math.abs(mins);
    return `UTC${sign}${Math.floor(a / 60)}${a % 60 ? ":" + String(a % 60).padStart(2, "0") : ""}`;
  } catch { return ""; }
}

export function timezoneOptions() {
  let all = [];
  try { all = Intl.supportedValuesOf("timeZone"); } catch { /* older browsers */ }
  const rest = all.filter((z) => !PINNED.includes(z));
  return [...PINNED, ...rest];
}

export function tzLabel(tz) {
  if (tz === "Africa/Harare") return `Africa/Harare (CAT, ${offsetLabel(tz)})`;
  return `${tz.replace(/_/g, " ")} (${offsetLabel(tz)})`;
}

export function activeDays(schedule) {
  if (schedule.frequency === "daily") return [0, 1, 2, 3, 4, 5, 6];
  if (schedule.frequency === "custom") return [...(schedule.days || [])].sort();
  return [1, 2, 3, 4, 5];
}

/** Next `count` run instants after `now`. */
export function nextRuns(schedule, now = new Date(), count = 5) {
  const tz = schedule.timezone || "Africa/Harare";
  const days = new Set(activeDays(schedule));
  const times = [...new Set(schedule.times || [])].filter((t) => /^\d{2}:\d{2}$/.test(t)).sort();
  if (!days.size || !times.length) return [];
  const today = partsIn(now, tz);
  const out = [];
  for (let i = 0; i < 21 && out.length < count; i++) {
    const cal = new Date(Date.UTC(today.y, today.m - 1, today.d + i));
    if (!days.has(cal.getUTCDay())) continue;
    for (const t of times) {
      const [hh, mm] = t.split(":").map(Number);
      const at = zonedToDate(cal.getUTCFullYear(), cal.getUTCMonth() + 1, cal.getUTCDate(), hh, mm, tz);
      if (at > now) out.push(at);
      if (out.length >= count) break;
    }
  }
  return out;
}

export function cronLines(schedule) {
  const days = activeDays(schedule);
  const dow = days.length === 7 ? "*" : days.join(",") === "1,2,3,4,5" ? "1-5" : days.join(",");
  return [...new Set(schedule.times || [])].sort().map((t) => {
    const [hh, mm] = t.split(":").map(Number);
    return `${mm} ${hh} * * ${dow}`;
  });
}


export function formatInZone(date, tz, opts = {}) {
  return new Intl.DateTimeFormat("en-GB", { timeZone: tz, weekday: "short", day: "2-digit", month: "short",
    year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23", ...opts }).format(date);
}
