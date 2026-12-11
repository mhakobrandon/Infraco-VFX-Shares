// Trading volume: daily bars (axis capped so block trades don't flatten everything, with callouts),
// or MTD / YTD cumulative totals. Each measure gets its own scale - cumulative totals run ~1000x the
// daily figures, so drawing them on one axis (or a second axis) would mislead.
import { h, s } from "../lib/dom.js";
import { compact, int, mediumDate } from "../lib/format.js";
import { niceCeil, percentile } from "../lib/metrics.js";
import { emptyChart, niceStep, responsiveChart, xAxis, xTicks, yAxis } from "./chartKit.js";

export const VOLUME_MODES = [
  { id: "daily", label: "Daily", title: "Shares traded each day" },
  { id: "mtd", label: "MTD cumulative", title: "Month-to-date running total" },
  { id: "ytd", label: "YTD cumulative", title: "Year-to-date running total" },
];

/** Daily axis cap: a nice ceiling over the 90th percentile x 1.5, used only when outliers exist. */
export function dailyCap(days) {
  const vols = days.map((d) => d.volume);
  const max = Math.max(...vols, 0);
  const cap = niceCeil(percentile(vols.filter((v) => v > 0), 0.9) * 1.5);
  return max > cap * 1.15 ? cap : niceCeil(max || 1);
}

export function renderVolumeChart(host, days, mode = "daily") {
  if (!days.length) return emptyChart(host, "No trading days in this range.");
  const key = mode === "mtd" ? "mtd" : mode === "ytd" ? "ytd" : "volume";

  return responsiveChart(host, {
    height: 300,
    label: `${VOLUME_MODES.find((v) => v.id === mode)?.title}, ${mediumDate(days[0].date)} to ${mediumDate(days[days.length - 1].date)}. Use arrow keys to inspect days.`,
    draw({ width, height }) {
      const m = { t: 26, r: 18, b: 34, l: 58 };
      const pw = width - m.l - m.r, ph = height - m.t - m.b;
      const n = days.length;
      const values = days.map((d) => d[key]);
      const top = mode === "daily" ? dailyCap(days) : niceCeil(Math.max(...values, 1));
      const step = niceStep(top, 4);
      const ticks = [];
      for (let v = 0; v <= top + 1e-9; v += step) ticks.push(v);
      const yMax = ticks[ticks.length - 1];
      const y = (v) => m.t + ph - (Math.min(v, yMax) / yMax) * ph;
      const slot = pw / n;
      const gap = slot >= 6 ? 2 : slot >= 3 ? 1 : 0;
      const bw = Math.max(1, slot - gap);
      const x = (i) => m.l + slot * i + slot / 2;
      const base = m.t + ph;
      const radius = Math.min(3, bw / 2);

      const marks = [];
      const callouts = [];
      if (mode === "ytd") {
        const line = days.map((d, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(d.ytd).toFixed(1)}`).join("");
        marks.push(s("path", { d: `${line}L${x(n - 1)},${base}L${x(0)},${base}Z`, class: "ytd-area" }),
                   s("path", { d: line, class: "ytd-line" }));
      } else {
        days.forEach((d, i) => {
          const v = d[key];
          if (!v) return;
          const top = y(v), hgt = base - top;
          const x0 = x(i) - bw / 2;
          const r = Math.min(radius, hgt / 2);
          // Rounded data-end, square at the baseline.
          marks.push(s("path", {
            class: mode === "mtd" ? "bar bar-mtd" : "bar",
            d: `M${x0},${base}V${top + r}Q${x0},${top} ${x0 + r},${top}H${x0 + bw - r}Q${x0 + bw},${top} ${x0 + bw},${top + r}V${base}Z`,
          }));
          if (mode === "daily" && v > yMax) {
            // Axis break on capped bars: two surface-coloured slashes near the top.
            marks.push(s("path", { class: "bar-break", d: `M${x0 - 2},${m.t + 10}l${bw + 4},-5M${x0 - 2},${m.t + 15}l${bw + 4},-5` }));
            callouts.push({ i, v });
          }
        });
      }

      // Label the largest capped days (at most 3) directly; the rest are listed in the caption.
      const labelled = [...callouts].sort((a, b) => b.v - a.v).slice(0, 3).sort((a, b) => a.i - b.i);
      let lastX = -Infinity;
      const calloutEls = labelled.map(({ i, v }) => {
        let lx = Math.min(Math.max(x(i), m.l + 26), m.l + pw - 26);
        if (lx - lastX < 52) lx = lastX + 52;
        lastX = lx;
        return s("text", { x: lx, y: m.t - 9, "text-anchor": "middle", class: "callout" }, `▲ ${compact(v)}`);
      });

      const cursor = s("rect", { class: "bar-hover", x: 0, y: m.t, width: Math.max(slot, 3), height: ph, visibility: "hidden" });
      const svg = s("svg", { width, height, viewBox: `0 0 ${width} ${height}`, class: "chart-svg" },
        yAxis(ticks, y, m.l, m.l + pw, compact),
        cursor, marks, calloutEls,
        s("line", { x1: m.l, x2: m.l + pw, y1: base, y2: base, class: "baseline" }),
        xAxis(xTicks(days, pw), x, base));

      return {
        svg, count: n, indexToX: x,
        tipY: () => m.t + 4,
        xToIndex(px) {
          if (px < m.l || px > m.l + pw) return null;
          return Math.max(0, Math.min(n - 1, Math.floor((px - m.l) / slot)));
        },
        onHover(i) {
          cursor.setAttribute("visibility", i == null ? "hidden" : "visible");
          if (i == null) return null;
          cursor.setAttribute("x", x(i) - Math.max(slot, 3) / 2);
          const d = days[i];
          const row = (label, value, on) => h("div", { class: `tip-row${on ? " on" : ""}` }, h("span", {}, label), h("b", {}, value));
          return h("div", {},
            h("div", { class: "tip-date" }, mediumDate(d.date)),
            row("Volume", int(d.volume), mode === "daily"),
            row("MTD volume", int(d.mtd), mode === "mtd"),
            row("YTD volume", int(d.ytd), mode === "ytd"),
            d.volume > yMax && mode === "daily" ? h("div", { class: "tip-note" }, "Bar truncated — above axis cap") : null);
        },
      };
    },
  });
}
