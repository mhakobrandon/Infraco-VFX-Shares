// Title band, meta bar (reporting date, badges, sync action) and the tab navigation.
import { h, mount } from "../lib/dom.js";
import { longDate, relativeTime } from "../lib/format.js";

export const TABS = [
  { id: "dashboard", label: "Dashboard", icon: "◧" },
  { id: "data", label: "Historical Data", icon: "▤" },
  { id: "schedule", label: "Schedule", icon: "◷" },
  { id: "recipients", label: "Recipients", icon: "✉" },
  { id: "email", label: "Email & Preview", icon: "⚙" },
];

export function mountHeader(root, store, actions) {
  const syncBtn = h("button", { type: "button", class: "btn btn-primary", onclick: () => actions.sync() });
  const syncStatus = h("span", { class: "sync-status", role: "status", "aria-live": "polite" });
  const excelLink = h("a", { class: "btn btn-ghost", href: "/api/export/xlsx", download: "" }, "⤓ Excel");
  const reportDate = h("span", {});
  const modeBadge = h("span", { class: "badge" });
  const company = h("span", {});
  const nav = h("nav", { class: "tabs", "aria-label": "Sections" });

  mount(root,
    h("div", { class: "title-band" },
      h("div", { class: "container title-row" },
        h("div", { class: "brand" },
          h("img", { class: "brand-logo", src: "img/econet-infraco.png", alt: "Econet InfraCo", width: 355, height: 122 }),
          h("div", {},
            h("h1", {}, company, h("span", { class: "sep" }, "|"), "SHARE PRICE DASHBOARD"),
            h("p", { class: "subtitle" }, "Victoria Falls Stock Exchange · automated daily tracking"))),
        h("div", { class: "title-actions" }, syncStatus, excelLink, syncBtn))),
    h("div", { class: "meta-bar" },
      h("div", { class: "container meta-row" },
        h("span", { class: "meta-date" }, h("span", { class: "dot", "aria-hidden": "true" }), reportDate),
        h("span", { class: "badge badge-vfex" }, "VFEX"),
        h("span", { class: "badge" }, "Currency: US$ Cents"),
        h("span", { class: "badge badge-outline" }, "INFR.vx"),
        modeBadge)),
    h("div", { class: "nav-bar" }, h("div", { class: "container" }, nav)));

  function draw(st) {
    company.textContent = (st.company || "InfraCo").toUpperCase();
    reportDate.textContent = st.days.length
      ? `Reporting Date: ${longDate(st.days[st.days.length - 1].date)} · latest trading day`
      : st.loading ? "Loading prices…" : "No trading data yet";
    modeBadge.className = `badge ${st.mode === "live" ? "badge-live" : "badge-demo"}`;
    modeBadge.textContent = st.mode === "live" ? "● Live database" : "● Demo data (no server)";
    modeBadge.title = st.mode === "live"
      ? "Connected to web_server.py: data comes from data/vfex.db"
      : "No backend found. Showing the seed history; run  py web_server.py  for live data, sync and email.";
    excelLink.hidden = st.mode !== "live";

    const sync = st.sync;
    syncBtn.disabled = sync.status === "running";
    syncBtn.replaceChildren(sync.status === "running" ? h("span", { class: "spinner", "aria-hidden": "true" }) : "⟳",
      sync.status === "running" ? " Syncing…" : " Sync now");
    // The most recent sync, manual or automatic, plus the auto-sync rhythm.
    const sch = st.scheduler;
    const lastEvent = sch?.events?.[0];
    const autoAt = lastEvent ? Date.parse(lastEvent.at) : null;
    const useAuto = autoAt && (!sync.at || autoAt > sync.at);
    const at = useAuto ? autoAt : sync.at;
    const ok = useAuto ? lastEvent.ok : sync.status === "ok";
    const auto = st.settings?.schedule;
    const rhythm = st.mode === "live" && auto?.autoSync ? ` · auto every ${auto.syncEveryMinutes >= 60 ? `${auto.syncEveryMinutes / 60} h` : `${auto.syncEveryMinutes} min`}` : "";
    syncStatus.className = `sync-status ${sync.status === "running" || sch?.running ? "running" : ok ? "ok" : at ? "error" : ""}`;
    if (sync.status === "running") syncStatus.textContent = "Scraping africanfinancials.com…";
    else if (sch?.running) syncStatus.textContent = "Automatic run in progress…";
    else if (at) syncStatus.textContent = `${ok ? "✓ Synced" : "⚠ Sync failed"} ${relativeTime(Math.max(0, Date.now() - at))} ago${rhythm}`;
    else if (st.lastRun) syncStatus.textContent = `Last job run: ${st.lastRun.run_at.replace("T", " ")} (${st.lastRun.status})${rhythm}`;
    else syncStatus.textContent = rhythm.replace(" · a", "A");
    syncStatus.title = useAuto ? `${lastEvent.trigger}: ${lastEvent.message}` : "";

    const recipients = st.settings?.recipients || [];
    const active = recipients.filter((r) => r.active).length;
    nav.replaceChildren(...TABS.map((t) => h("a", {
      href: `#/${t.id}`, class: `tab${st.view === t.id ? " active" : ""}`,
      "aria-current": st.view === t.id ? "page" : null,
    }, h("span", { class: "tab-icon", "aria-hidden": "true" }, t.icon), t.label,
      t.id === "recipients" ? h("span", { class: "count", title: `${active} active recipients` }, active) : null,
      t.id === "schedule" ? h("span", { class: `pill-dot ${st.settings?.schedule?.enabled ? "on" : "off"}`,
        title: st.settings?.schedule?.enabled ? "Automated dispatch on" : "Automated dispatch paused" }) : null)));
  }

  store.subscribe(["company", "days", "loading", "mode", "sync", "lastRun", "view", "settings", "scheduler"], draw);
  setInterval(() => draw(store.get()), 30000);
  draw(store.get());
}
