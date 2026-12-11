// Historical Data tab: the workbook's Data sheet, searchable, sortable, paged and exportable.
import { download, h, mount } from "../lib/dom.js";
import { cents, int, mediumDate, pct, signed, trendClass } from "../lib/format.js";
import { sliceRange } from "../lib/metrics.js";
import { filterBar, rangeLabel } from "./filters.js";

const COLUMNS = [
  { key: "date", label: "Trading Date", fmt: (d) => mediumDate(d.date), cls: "" },
  { key: "price", label: "Share Price (US¢)", fmt: (d) => cents(d.price), cls: "num" },
  { key: "volume", label: "Volume Traded", fmt: (d) => int(d.volume), cls: "num" },
  { key: "mtd", label: "MTD Volume Traded", fmt: (d) => int(d.mtd), cls: "num" },
  { key: "ytd", label: "YTD Volume Traded", fmt: (d) => int(d.ytd), cls: "num" },
  { key: "change", label: "Daily Change (US¢)", fmt: (d) => signed(d.change), cls: "num", tone: (d) => trendClass(d.change) },
  { key: "pct", label: "Daily Change (%)", fmt: (d) => pct(d.pct), cls: "num", tone: (d) => trendClass(d.pct) },
  { key: "target", label: "Target Line (US¢)", fmt: (_, t) => cents(t), cls: "num muted" },
];
const PAGE = 25;

export function mountDataTable(root, store, actions) {
  const local = { q: "", sort: "date", dir: -1, page: 0 };
  const search = h("input", { type: "search", class: "input", placeholder: "Search date (e.g. Dec, 2026-11) or price…",
    "aria-label": "Search rows" });
  search.addEventListener("input", () => { local.q = search.value.trim().toLowerCase(); local.page = 0; drawTable(); });
  const tableHost = h("div", {});

  function rows() {
    const st = store.get();
    let out = sliceRange(st.days, st.range);
    if (local.q) {
      out = out.filter((d) => [d.date, mediumDate(d.date), cents(d.price), int(d.volume)]
        .some((v) => v.toLowerCase().includes(local.q)));
    }
    const k = local.sort;
    return [...out].sort((a, b) => {
      const av = k === "target" ? 0 : a[k], bv = k === "target" ? 0 : b[k];
      if (av == null) return 1;
      if (bv == null) return -1;
      return (av < bv ? -1 : av > bv ? 1 : 0) * local.dir;
    });
  }

  function exportCsv() {
    const st = store.get();
    const lines = [COLUMNS.map((c) => c.label).join(",")];
    for (const d of rows()) {
      lines.push([d.date, d.price.toFixed(2), d.volume, d.mtd, d.ytd, d.change ?? "",
        d.pct == null ? "" : (d.pct * 100).toFixed(2), st.target].join(","));
    }
    download(`INFRACO_share_prices_${new Date().toISOString().slice(0, 10)}.csv`, "﻿" + lines.join("\n"), "text/csv");
  }

  function drawTable() {
    const st = store.get();
    const all = rows();
    const pages = Math.max(1, Math.ceil(all.length / PAGE));
    local.page = Math.min(local.page, pages - 1);
    const pageRows = all.slice(local.page * PAGE, (local.page + 1) * PAGE);
    const total = sliceRange(st.days, st.range).length;

    mount(tableHost,
      h("div", { class: "table-meta" },
        h("span", {}, `Showing ${all.length ? local.page * PAGE + 1 : 0}–${local.page * PAGE + pageRows.length} of ${all.length}`,
          all.length !== total ? ` (filtered from ${total})` : "", ` · ${rangeLabel(st.range)}`),
        h("div", { class: "pager" },
          h("button", { type: "button", class: "btn btn-ghost sm", disabled: local.page === 0,
            onclick: () => { local.page--; drawTable(); } }, "‹ Prev"),
          h("span", {}, `Page ${local.page + 1} / ${pages}`),
          h("button", { type: "button", class: "btn btn-ghost sm", disabled: local.page >= pages - 1,
            onclick: () => { local.page++; drawTable(); } }, "Next ›"))),
      h("div", { class: "table-scroll" },
        h("table", { class: "data-table" },
          h("thead", {}, h("tr", {}, COLUMNS.map((c) => {
            const active = local.sort === c.key;
            return h("th", { scope: "col", class: c.cls, "aria-sort": active ? (local.dir > 0 ? "ascending" : "descending") : "none" },
              h("button", { type: "button", class: "sort-btn", onclick: () => {
                if (local.sort === c.key) local.dir *= -1; else { local.sort = c.key; local.dir = c.key === "date" ? -1 : -1; }
                drawTable();
              } }, c.label, h("span", { class: "sort-ind", "aria-hidden": "true" }, active ? (local.dir > 0 ? "▲" : "▼") : "↕")));
          }))),
          h("tbody", {}, pageRows.length
            ? pageRows.map((d) => h("tr", {}, COLUMNS.map((c) =>
                h("td", { class: `${c.cls} ${c.tone ? c.tone(d) : ""}` }, c.fmt(d, st.target)))))
            : h("tr", {}, h("td", { colspan: COLUMNS.length, class: "empty-cell" },
                st.loading ? "Loading…" : "No rows match your search."))))));
  }

  function draw(st) {
    mount(root,
      filterBar(st, actions),
      h("section", { class: "card" },
        h("header", { class: "card-head" },
          h("div", {}, h("h2", {}, "Historical Data"), h("p", { class: "card-sub" }, "Data sheet · one row per trading day")),
          h("div", { class: "toolbar" }, search,
            h("button", { type: "button", class: "btn btn-ghost", onclick: exportCsv }, "⤓ Export CSV"))),
        tableHost));
    drawTable();
  }

  const unsub = store.subscribe(["days", "range", "target", "loading"], draw);
  draw(store.get());
  return unsub;
}
