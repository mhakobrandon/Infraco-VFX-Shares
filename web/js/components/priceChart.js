// Share price trend: line + soft area, dashed target reference line, crosshair tooltip.
import { h, nextId, s } from "../lib/dom.js";
import { cents, int, mediumDate, pct, signed, trendClass } from "../lib/format.js";
import { emptyChart, niceStep, responsiveChart, xAxis, xTicks, yAxis } from "./chartKit.js";

export function renderPriceChart(host, days, target) {
  if (!days.length) return emptyChart(host, "No trading days in this range.");
  const gradId = nextId("price-grad");

  return responsiveChart(host, {
    height: 330,
    label: `Share price from ${mediumDate(days[0].date)} to ${mediumDate(days[days.length - 1].date)}, ` +
      `latest ${cents(days[days.length - 1].price)} US cents, target ${cents(target)} US cents. Use arrow keys to inspect days.`,
    draw({ width, height }) {
      const m = { t: 18, r: 52, b: 34, l: 46 };
      const pw = width - m.l - m.r, ph = height - m.t - m.b;
      const prices = days.map((d) => d.price);
      let lo = Math.min(...prices, target), hi = Math.max(...prices, target);
      const step = niceStep(hi - lo || 1, 5);
      lo = Math.floor(lo / step) * step - (lo % step === 0 ? step : 0);
      hi = Math.ceil(hi / step) * step;
      if (lo < 0) lo = 0;
      const n = days.length;
      const x = (i) => m.l + (n === 1 ? pw / 2 : (i / (n - 1)) * pw);
      const y = (v) => m.t + ph - ((v - lo) / (hi - lo)) * ph;
      const ticks = [];
      for (let v = lo; v <= hi + 1e-9; v += step) ticks.push(+v.toFixed(4));

      const linePath = days.map((d, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(d.price).toFixed(1)}`).join("");
      const areaPath = `${linePath}L${x(n - 1).toFixed(1)},${m.t + ph}L${x(0).toFixed(1)},${m.t + ph}Z`;
      const last = days[n - 1];
      const ty = y(target);

      const cross = s("line", { class: "crosshair", y1: m.t, y2: m.t + ph, x1: 0, x2: 0, visibility: "hidden" });
      const dot = s("circle", { class: "hover-dot", r: 5, cx: 0, cy: 0, visibility: "hidden" });

      const svg = s("svg", { width, height, viewBox: `0 0 ${width} ${height}`, class: "chart-svg" },
        s("defs", {}, s("linearGradient", { id: gradId, x1: 0, x2: 0, y1: 0, y2: 1 },
          s("stop", { offset: "0%", "stop-color": "var(--series-price)", "stop-opacity": 0.18 }),
          s("stop", { offset: "100%", "stop-color": "var(--series-price)", "stop-opacity": 0 }))),
        yAxis(ticks, y, m.l, m.l + pw, (v) => v.toFixed(step < 1 ? 1 : 0)),
        s("path", { d: areaPath, fill: `url(#${gradId})` }),
        // Target reference line, labelled directly (no legend for a single series + reference).
        s("line", { x1: m.l, x2: m.l + pw, y1: ty, y2: ty, class: "target-line" }),
        // Label sits above the line at the right end, inside the plot, so it fits on any width.
        s("text", { x: m.l + pw, y: ty - 7, "text-anchor": "end", class: "ref-label" }, `Target ${cents(target)}¢`),
        s("path", { d: linePath, class: "price-line" }),
        s("circle", { cx: x(n - 1), cy: y(last.price), r: 4.5, class: "last-dot" }),
        Math.abs(y(last.price) - ty) > 4
          ? s("text", { x: m.l + pw + 8, y: y(last.price), dy: "0.32em", class: "end-label" }, cents(last.price))
          : null,
        xAxis(xTicks(days, pw), x, m.t + ph),
        cross, dot,
        s("rect", { x: m.l, y: m.t, width: pw, height: ph, fill: "transparent" }));

      return {
        svg, count: n,
        indexToX: x,
        tipY: (i) => Math.max(4, Math.min(y(days[i].price) - 70, height - 120)),
        xToIndex(px) {
          if (px < m.l - 10 || px > m.l + pw + 10) return null;
          return Math.max(0, Math.min(n - 1, Math.round(((px - m.l) / pw) * (n - 1))));
        },
        onHover(i) {
          const vis = i == null ? "hidden" : "visible";
          cross.setAttribute("visibility", vis);
          dot.setAttribute("visibility", vis);
          if (i == null) return null;
          const d = days[i];
          cross.setAttribute("x1", x(i)); cross.setAttribute("x2", x(i));
          dot.setAttribute("cx", x(i)); dot.setAttribute("cy", y(d.price));
          return h("div", {},
            h("div", { class: "tip-date" }, mediumDate(d.date)),
            h("div", { class: "tip-row" }, h("span", {}, "Price"), h("b", {}, `${cents(d.price)}¢`)),
            h("div", { class: "tip-row" }, h("span", {}, "Change"),
              h("b", { class: trendClass(d.change) }, d.change == null ? "—" : `${signed(d.change)}¢ (${pct(d.pct)})`)),
            h("div", { class: "tip-row" }, h("span", {}, "Volume"), h("b", {}, int(d.volume))),
            h("div", { class: "tip-row muted" }, h("span", {}, "vs target"), h("b", {}, `${signed(d.price - target)}¢`)));
        },
      };
    },
  });
}
