// App bootstrap: state, actions, hash routing, settings persistence.
import { debounce, h, mount } from "./lib/dom.js";
import { buildDays } from "./lib/metrics.js";
import { createStore } from "./lib/store.js";
import { toast } from "./lib/toast.js";
import { api } from "./services/api.js";
import { defaultSettings, loadUiState, saveUiState } from "./services/storage.js";
import { mountHeader, TABS } from "./components/header.js";
import { mountDashboard } from "./components/dashboardView.js";
import { mountDataTable } from "./components/dataTable.js";
import { mountSchedule } from "./components/scheduleView.js";
import { mountRecipients } from "./components/recipientsView.js";
import { mountEmail } from "./components/emailView.js";

const ui = loadUiState();
const store = createStore({
  mode: "demo", loading: true, error: null,
  company: "InfraCo", symbol: "INFR.vx", target: 33, days: [], lastRun: null, emailLog: [],
  range: ui.range || "ALL", hiLo: ui.hiLo || "30d", volumeMode: ui.volumeMode || "daily",
  view: "dashboard",
  settings: defaultSettings(), saveState: "idle", password: "", passwordInEnv: false, passwordSavedFor: null,
  sync: { status: "idle", at: null },
  scheduler: null,          // /api/scheduler: last runs, next send/sync, background task state
});

// ------------------------------------------------------------------ settings persistence
const persist = debounce(async () => {
  store.set({ saveState: "saving" });
  const res = await api.saveSettings(store.get().settings);
  store.set({ saveState: res.ok ? (res.local ? "local" : "saved") : "error" });
  if (!res.ok) toast(res.error || "Could not save settings", "error", { title: "Settings not saved" });
}, 600);

const actions = {
  setRange: (range) => store.set({ range }),
  setHiLo: (hiLo) => store.set({ hiLo }),
  setVolumeMode: (volumeMode) => store.set({ volumeMode }),
  updateSettings(fn) {
    const next = fn(structuredClone(store.get().settings));
    store.set({ settings: next, saveState: "dirty" });
    persist();
  },
  async loadPrices() {
    try {
      const res = await api.getPrices();
      store.set({
        days: buildDays(res.rows), target: res.target, company: res.company, symbol: res.symbol,
        lastRun: res.lastRun, emailLog: res.emailLog || [], loading: false, error: null,
      });
    } catch (err) {
      store.set({ loading: false, error: err.message });
      toast(err.message, "error", { title: "Could not load prices" });
    }
  },
  /** Poll the background scheduler; when it has run something new, reload the prices and say so. */
  async refreshScheduler({ announce = true } = {}) {
    const sch = await api.getScheduler();
    if (!sch) return;
    const prev = store.get().scheduler;
    store.set({ scheduler: sch, passwordSavedFor: sch.passwordSavedFor ?? null });
    const latest = sch.events?.[0];
    if (!latest || !prev || latest.at === prev.events?.[0]?.at) return;
    await actions.loadPrices();
    if (!announce || latest.trigger.startsWith("manual")) return;
    if (latest.kind === "send") {
      toast(latest.message, latest.ok ? (latest.emailed ? "success" : "info") : "error",
        { title: latest.ok ? (latest.emailed ? "Scheduled email sent" : "Scheduled run: nothing new to email") : "Scheduled run failed", timeout: 10000 });
    } else if (!latest.ok) {
      toast(latest.message, "error", { title: "Automatic sync failed" });
    }
  },
  async sync() {
    if (store.get().sync.status === "running") return;
    store.set({ sync: { status: "running", at: null } });
    const before = store.get().days.at(-1)?.date;
    const res = await api.sync();
    store.set({ sync: { status: res.ok ? "ok" : "error", at: Date.now() } });
    actions.refreshScheduler({ announce: false });
    if (res.ok) {
      await actions.loadPrices();
      const after = store.get().days.at(-1)?.date;
      toast(res.summary || "Sync finished", "success",
        { title: after !== before ? `New trading day: ${after}` : "Sync complete — no new trading day yet" });
    } else {
      toast(res.error || (res.log || []).slice(-1)[0] || "Sync failed", res.demo ? "info" : "error",
        { title: res.demo ? "Sync unavailable" : "Sync failed" });
    }
  },
};

// UI preferences survive reloads.
store.subscribe(["range", "hiLo", "volumeMode"], (st) => saveUiState({ range: st.range, hiLo: st.hiLo, volumeMode: st.volumeMode }));

// ------------------------------------------------------------------ routing
const VIEWS = { dashboard: mountDashboard, data: mountDataTable, schedule: mountSchedule, recipients: mountRecipients, email: mountEmail };
const main = document.getElementById("main");
const saveChip = document.getElementById("save-state");
let unmount = null;

function route() {
  const id = location.hash.replace(/^#\/?/, "") || "dashboard";
  const view = VIEWS[id] ? id : "dashboard";
  if (unmount) unmount();
  const host = h("div", { class: "view", "data-view": view });
  mount(main, host);
  store.set({ view });
  unmount = VIEWS[view](host, store, actions);
  document.title = `${TABS.find((t) => t.id === view).label} · InfraCo Share Price Dashboard`;
  main.focus({ preventScroll: true });
}

store.subscribe(["saveState", "view", "mode"], (st) => {
  const settingsView = ["schedule", "recipients", "email"].includes(st.view);
  saveChip.hidden = !settingsView;
  const text = { idle: st.mode === "live" ? "Settings synced with server" : "Settings stored in this browser",
    dirty: "Unsaved changes…", saving: "Saving…", saved: "✓ Saved — the daily job will use these settings",
    local: "✓ Saved in this browser (demo mode)", error: "⚠ Not saved" }[st.saveState];
  saveChip.textContent = text;
  saveChip.className = `save-chip ${st.saveState}`;
});

// ------------------------------------------------------------------ start
async function start() {
  mountHeader(document.getElementById("header"), store, actions);
  window.addEventListener("hashchange", route);
  route();
  const mode = await api.init();
  store.set({ mode });
  const [{ settings, passwordInEnv, passwordSavedFor }] = await Promise.all([api.getSettings(), actions.loadPrices()]);
  store.set({ settings, passwordInEnv, passwordSavedFor });
  if (mode === "live") {
    await actions.refreshScheduler({ announce: false });
    setInterval(() => actions.refreshScheduler(), 20000);
  }
  if (mode === "demo") {
    toast("Showing the seed history. Run  py web_server.py  for live data, syncing and email.", "info", { title: "Demo mode", timeout: 7000 });
  }
}

start().catch((err) => {
  console.error(err);
  toast(String(err.message || err), "error", { title: "Startup failed" });
});
