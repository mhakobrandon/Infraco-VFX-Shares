// Shared chart plumbing: responsive sizing, axis ticks, crosshair/tooltip and keyboard hover.
import { h, s } from "../lib/dom.js";
import { parseISO, shortDate } from "../lib/format.js";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function niceStep(span, target = 5) {
  const raw = span / target;
  const p = 10 ** Math.floor(Math.log10(raw || 1));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= raw) return m * p;
  return 10 * p;
}

/** Category (trading-day) x ticks: month starts for long spans, every k-th day for short ones. */
/** Date ticks for a chart, always ending on the last trading date. */
export function xTicks(days, plotW) {
  const ticks = baseTicks(days, plotW);
  const last = days.length - 1;
  if (last > 0 && ticks.length && ticks.at(-1).i !== last) {
    const minGap = (64 / plotW) * days.length;          // ~64 px between labels
    if (ticks.length > 1 && last - ticks.at(-1).i < minGap) ticks.pop();
    ticks.push({ i: last, label: shortDate(days[last].date), end: true });
  }
  return ticks;
}

function baseTicks(days, plotW) {
  if (!days.length) return [];
  const maxTicks = Math.max(2, Math.floor(plotW / 64));
  const spanDays = (parseISO(days[days.length - 1].date) - parseISO(days[0].date)) / 864e5;
  if (spanDays > 75) {
    const starts = [];
    days.forEach((d, i) => { if (i === 0 || d.date.slice(0, 7) !== days[i - 1].date.slice(0, 7)) starts.push(i); });
    // A partial first month (e.g. data starting 30 Mar) would crowd the next month's label: drop it.
    const minGap = (56 / plotW) * days.length;
    if (starts.length > 1 && starts[1] - starts[0] < minGap) starts.shift();
    const every = Math.ceil(starts.length / maxTicks);
    return starts.filter((_, k) => k % every === 0).map((i, k) => {
      const dt = parseISO(days[i].date);
      return { i, label: dt.getMonth() === 0 || k === 0 ? `${MONTHS[dt.getMonth()]} ${dt.getFullYear()}` : MONTHS[dt.getMonth()] };
    });
  }
  const every = Math.max(1, Math.ceil(days.length / maxTicks));
  const out = [];
  for (let i = 0; i < days.length; i += every) out.push({ i, label: shortDate(days[i].date) });
  return out;
}

/**
 * Wire a responsive SVG chart into `host`. draw({width, height}) must return
 * { svg, xToIndex(px), indexToX(i), onHover(i|null) }. Redraws on resize.
 */
export function responsiveChart(host, { height, draw, label }) {
  const wrap = h("div", { class: "chart-wrap", tabindex: "0", role: "img", "aria-label": label });
  const tip = h("div", { class: "chart-tip", "aria-hidden": "true" });
  host.replaceChildren(wrap);
  let api = null, hoverIndex = null, lastW = 0;

  function render() {
    const width = Math.max(280, Math.floor(wrap.clientWidth || host.clientWidth || 600));
    lastW = width;
    api = draw({ width, height });
    wrap.replaceChildren(api.svg, tip);
    if (hoverIndex != null) hover(hoverIndex);
  }

  function hover(i) {
    hoverIndex = i;
    if (!api) return;
    const content = api.onHover(i);
    if (i == null || !content) { tip.classList.remove("show"); return; }
    tip.replaceChildren(content);
    tip.classList.add("show");
    const x = api.indexToX(i);
    const tw = tip.offsetWidth || 180;
    const left = x + 14 + tw > lastW ? x - 14 - tw : x + 14;
    tip.style.left = `${Math.max(0, left)}px`;
    tip.style.top = `${api.tipY ? api.tipY(i) : 12}px`;
  }

  wrap.addEventListener("pointermove", (e) => {
    const rect = wrap.getBoundingClientRect();
    const i = api?.xToIndex(e.clientX - rect.left);
    hover(i == null ? null : i);
  });
  wrap.addEventListener("pointerleave", () => hover(null));
  wrap.addEventListener("blur", () => hover(null));
  wrap.addEventListener("keydown", (e) => {
    if (!api || !["ArrowLeft", "ArrowRight", "Home", "End", "Escape"].includes(e.key)) return;
    e.preventDefault();
    const n = api.count;
    if (e.key === "Escape") return hover(null);
    let i = hoverIndex ?? n - 1;
    if (e.key === "ArrowLeft") i = Math.max(0, i - 1);
    if (e.key === "ArrowRight") i = Math.min(n - 1, i + 1);
    if (e.key === "Home") i = 0;
    if (e.key === "End") i = n - 1;
    hover(i);
  });

  const ro = new ResizeObserver(() => {
    const w = Math.floor(wrap.clientWidth);
    if (w && Math.abs(w - lastW) > 2) render();
  });
  ro.observe(wrap);
  render();
  return { destroy: () => ro.disconnect(), rerender: render };
}

/** Horizontal gridlines + y labels. */
export function yAxis(ticks, y, x0, x1, fmt) {
  return s("g", { class: "axis axis-y" }, ticks.map((t) => [
    s("line", { x1: x0, x2: x1, y1: y(t), y2: y(t), class: "grid" }),
    s("text", { x: x0 - 8, y: y(t), dy: "0.32em", "text-anchor": "end" }, fmt(t)),
  ]));
}

export function xAxis(ticks, x, yPos) {
  return s("g", { class: "axis axis-x" }, ticks.map((t) =>
    s("text", { x: x(t.i), y: yPos + 18, "text-anchor": t.end ? "end" : "middle", class: t.end ? "tick-last" : null }, t.label)));
}

export function emptyChart(host, message) {
  host.replaceChildren(h("div", { class: "empty-state" }, message));
}
