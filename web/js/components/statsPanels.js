// Summary Statistics (navy) and Volume Analysis (red) panels, as in the workbook.
import { h } from "../lib/dom.js";
import { cents, int, mediumDate } from "../lib/format.js";

function panel(title, tone, rows, caption) {
  return h("section", { class: `stat-panel stat-${tone}` },
    h("header", {}, h("h2", {}, title), caption ? h("span", { class: "panel-caption" }, caption) : null),
    h("dl", {}, rows.map(([label, value, note]) => h("div", { class: "stat-row" },
      h("dt", {}, label),
      h("dd", {}, note ? h("small", {}, note) : null, value)))));
}

export function statsPanels(st, rangeText) {
  if (!st) return h("div", { class: "stats-grid" }, h("div", { class: "stat-panel skeleton" }), h("div", { class: "stat-panel skeleton" }));
  const caption = `${rangeText} · ${mediumDate(st.from)} – ${mediumDate(st.to)}`;
  return h("div", { class: "stats-grid" },
    panel("Summary Statistics", "navy", [
      ["Average Price (US¢)", cents(st.average)],
      ["Median Price (US¢)", cents(st.median)],
      ["Standard Deviation", cents(st.stdDev)],
      ["Price Range (US¢)", cents(st.range)],
      ["Volatility (%)", `${(st.volatility * 100).toFixed(2)}%`, "SD ÷ average price"],
      ["Trading Days", int(st.tradingDays)],
    ], caption),
    panel("Volume Analysis", "red", [
      ["Total Volume Traded", int(st.totalVolume)],
      ["Average Daily Volume", int(st.avgDailyVolume), "days with trades"],
      ["Highest Volume Day", int(st.highestVolume), mediumDate(st.highestVolumeDate)],
      ["Lowest Volume Day", int(st.lowestVolume), mediumDate(st.lowestVolumeDate)],
      ["Total Value Traded (US¢)", int(st.totalValue)],
      ["Avg Daily Value (US¢)", int(st.avgDailyValue)],
    ], caption));
}
