// One row of view filters above the charts: timeframe chips + custom date range.
import { h } from "../lib/dom.js";
import { RANGES } from "../lib/metrics.js";

export function rangeLabel(range) {
  if (range && typeof range === "object") return `${range.from || "start"} → ${range.to || "latest"}`;
  return RANGES.find((r) => r.id === range)?.title || "Full history";
}

export function filterBar(st, actions, { extra } = {}) {
  const custom = typeof st.range === "object" ? st.range : null;
  const first = st.days[0]?.date, last = st.days[st.days.length - 1]?.date;
  const from = h("input", { type: "date", "aria-label": "From date", min: first, max: last, value: custom?.from || "" });
  const to = h("input", { type: "date", "aria-label": "To date", min: first, max: last, value: custom?.to || "" });
  const apply = () => {
    if (!from.value && !to.value) return actions.setRange("ALL");
    if (from.value && to.value && from.value > to.value) [from.value, to.value] = [to.value, from.value];
    actions.setRange({ from: from.value || null, to: to.value || null });
  };
  from.addEventListener("change", apply);
  to.addEventListener("change", apply);

  return h("div", { class: "filter-bar" },
    h("div", { class: "segmented", role: "group", "aria-label": "Timeframe" },
      RANGES.map((r) => h("button", {
        type: "button", title: r.title, "aria-pressed": String(st.range === r.id),
        class: st.range === r.id ? "on" : "", onclick: () => actions.setRange(r.id),
      }, r.label))),
    h("div", { class: `date-range${custom ? " on" : ""}` },
      h("span", { class: "muted" }, "Custom"), from, h("span", { class: "muted" }, "to"), to,
      custom ? h("button", { type: "button", class: "link-btn", onclick: () => actions.setRange("ALL") }, "Clear") : null),
    h("div", { class: "spacer" }),
    extra || null);
}
