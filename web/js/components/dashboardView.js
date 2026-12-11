// Dashboard tab: filters, KPI strip, price + volume charts, statistics panels, recent days.
import { h, mount } from "../lib/dom.js";
import { cents, compact, int, mediumDate, pct, trendClass } from "../lib/format.js";
import { headline, sliceRange, stats } from "../lib/metrics.js";
import { filterBar, rangeLabel } from "./filters.js";
import { kpiStrip } from "./kpis.js";
import { renderPriceChart } from "./priceChart.js";
import { statsPanels } from "./statsPanels.js";
import { dailyCap, renderVolumeChart, VOLUME_MODES } from "./volumeChart.js";

export function mountDashboard(root, store, actions) {
  let charts = [];

  function draw(st) {
    charts.forEach((c) => c?.destroy?.());
    charts = [];
    if (st.error && !st.days.length) {
      return mount(root, h("div", { class: "empty-state error" }, h("strong", {}, "Could not load prices"), h("p", {}, st.error)));
    }
    const k = st.days.length ? headline(st.days, st.target, { hiLoWindow: st.hiLo }) : null;
    const slice = sliceRange(st.days, st.range);
    const rangeText = rangeLabel(st.range);
    const priceHost = h("div", { class: "chart-host", style: { minHeight: "330px" } });
    const volHost = h("div", { class: "chart-host", style: { minHeight: "300px" } });

    const hiLoToggle = h("div", { class: "segmented small", role: "group", "aria-label": "High / low window" },
      [["30d", "30-day high/low"], ["period", "Full-period high/low"]].map(([id, label]) =>
        h("button", { type: "button", class: st.hiLo === id ? "on" : "", "aria-pressed": String(st.hiLo === id),
          onclick: () => actions.setHiLo(id) }, label)));

    const volModes = h("div", { class: "segmented small", role: "group", "aria-label": "Volume measure" },
      VOLUME_MODES.map((v) => h("button", { type: "button", title: v.title, class: st.volumeMode === v.id ? "on" : "",
        "aria-pressed": String(st.volumeMode === v.id), onclick: () => actions.setVolumeMode(v.id) }, v.label)));

    let volCaption = VOLUME_MODES.find((v) => v.id === st.volumeMode).title;
    if (st.volumeMode === "daily" && slice.length) {
      const cap = dailyCap(slice);
      const over = slice.filter((d) => d.volume > cap).sort((a, b) => b.volume - a.volume);
      if (over.length) {
        volCaption = `Axis capped at ${compact(cap)} shares so normal days stay readable. Block trades above it: ` +
          over.slice(0, 4).map((d) => `${mediumDate(d.date)} ${compact(d.volume)}`).join(" · ") +
          (over.length > 4 ? ` · +${over.length - 4} more` : "");
      }
    }

    const recent = st.days.slice(-10).reverse();

    mount(root,
      filterBar(st, actions, { extra: hiLoToggle }),
      kpiStrip(k, { hiLo: st.hiLo }),
      h("div", { class: "grid-2-1" },
        h("section", { class: "card" },
          h("header", { class: "card-head" },
            h("div", {}, h("h2", {}, "Share Price Trend"),
              h("p", { class: "card-sub" }, `US$ cents · ${rangeText} · dashed line = ${cents(st.target)}¢ target`))),
          priceHost),
        h("section", { class: "card recent" },
          h("header", { class: "card-head" }, h("div", {}, h("h2", {}, "Last 10 Trading Days"), h("p", { class: "card-sub" }, "Newest first"))),
          recent.length ? h("table", { class: "mini-table" },
            h("thead", {}, h("tr", {}, h("th", { scope: "col" }, "Date"), h("th", { scope: "col", class: "num" }, "Price"),
              h("th", { scope: "col", class: "num" }, "Change"), h("th", { scope: "col", class: "num" }, "Volume"))),
            h("tbody", {}, recent.map((d) => h("tr", {},
              h("td", {}, mediumDate(d.date)), h("td", { class: "num" }, cents(d.price)),
              h("td", { class: `num ${trendClass(d.pct)}` }, pct(d.pct)), h("td", { class: "num" }, int(d.volume))))))
            : h("div", { class: "empty-state" }, "No data yet."))),
      h("section", { class: "card" },
        h("header", { class: "card-head" },
          h("div", {}, h("h2", {}, "Trading Volume Analysis"), h("p", { class: "card-sub" }, `Shares traded · ${rangeText}`)),
          volModes),
        volHost,
        h("p", { class: "chart-caption" }, volCaption)),
      statsPanels(slice.length ? stats(slice) : null, rangeText));

    if (st.loading && !st.days.length) {
      priceHost.append(h("div", { class: "skeleton chart-skeleton" }));
      volHost.append(h("div", { class: "skeleton chart-skeleton" }));
      return;
    }
    charts.push(renderPriceChart(priceHost, slice, st.target));
    charts.push(renderVolumeChart(volHost, slice, st.volumeMode));
  }

  const unsub = store.subscribe(["days", "range", "hiLo", "volumeMode", "target", "loading", "error"], draw);
  draw(store.get());
  return () => { unsub(); charts.forEach((c) => c?.destroy?.()); };
}
