// Key metrics strip: the eight workbook KPIs, always as of the latest trading day.
import { h } from "../lib/dom.js";
import { cents, int, mediumDate, monthYear, pct, signed, trendClass } from "../lib/format.js";

const ARROW = { up: "▲", down: "▼", flat: "■" };

function card({ label, value, sub, tone, accent, extra, title }) {
  return h("article", { class: `kpi${accent ? ` kpi-${accent}` : ""}`, title },
    h("h3", { class: "kpi-label" }, label),
    h("div", { class: `kpi-value ${tone || ""}` }, value),
    sub ? h("div", { class: "kpi-sub" }, sub) : null,
    extra || null);
}

export function kpiStrip(k, { hiLo }) {
  if (!k) return h("div", { class: "kpi-grid" }, Array.from({ length: 8 }, () => h("div", { class: "kpi skeleton" })));
  const dir = trendClass(k.pct);
  const progress = Math.max(0, Math.min(1, k.price / k.target));
  const windowLabel = hiLo === "30d" ? "30-Day" : "Period";
  return h("section", { class: "kpi-grid", "aria-label": "Key metrics" },
    card({
      label: "Current Price (US¢)", value: cents(k.price), accent: "brand",
      sub: k.gap >= 0 ? `${cents(k.gap)}¢ below ${cents(k.target)}¢ target`
                      : `${cents(-k.gap)}¢ above ${cents(k.target)}¢ target`,
      extra: h("div", { class: "meter", role: "meter", "aria-label": "Price as share of target",
        "aria-valuemin": "0", "aria-valuemax": "100", "aria-valuenow": String(Math.round(progress * 100)) },
        h("span", { style: { width: `${progress * 100}%` } })),
    }),
    card({
      label: "Daily % Change", tone: dir,
      value: h("span", {}, h("span", { class: "arrow", "aria-hidden": "true" }, ARROW[dir]), " ", pct(k.pct)),
      sub: k.change == null ? "First recorded close" : `${signed(k.change)}¢ vs previous close`,
    }),
    card({ label: "Volume Traded", value: int(k.volume), sub: mediumDate(k.asOf) }),
    card({ label: "MTD Volume Traded", value: int(k.mtd), sub: monthYear(k.asOf) }),
    card({ label: "YTD Volume Traded", value: int(k.ytd), sub: `Since 1 Jan ${k.asOf.slice(0, 4)}` }),
    card({ label: `${windowLabel} High (US¢)`, value: cents(k.high), tone: "up", sub: mediumDate(k.highDate) }),
    card({ label: `${windowLabel} Low (US¢)`, value: cents(k.low), tone: "down", sub: mediumDate(k.lowDate) }),
    card({
      label: "Period Return", value: pct(k.periodReturn), tone: trendClass(k.periodReturn), accent: "navy",
      sub: `Since ${mediumDate(k.firstDate)}`,
    }));
}
