// Schedule tab: dispatch toggle, send times, time zone, trading-day rule, upcoming runs, scheduler command.
import { h, mount, nextId } from "../lib/dom.js";
import { relativeTime } from "../lib/format.js";
import {
  activeDays, cronLines, DAY_NAMES, DAY_SHORT, formatInZone, nextRuns, offsetMs, timezoneOptions, tzLabel,
} from "../lib/schedule.js";
import { toast } from "../lib/toast.js";
import { api } from "../services/api.js";

const SYNC_EVERY = [[15, "15 minutes"], [30, "30 minutes"], [60, "hour"], [120, "2 hours"], [240, "4 hours"]];
const ago = (iso) => (iso ? `${relativeTime(Math.max(0, Date.now() - Date.parse(iso)))} ago` : "never");
const fresh = (iso, minutes) => iso && Date.now() - Date.parse(iso) < minutes * 60000;

/** Live state of the automation: is something running the schedule, can it send, what it did. */
function automationStatus(st, onInstall, installing) {
  const sch = st.scheduler;
  const tz = st.settings.schedule.timezone || "Africa/Harare";
  if (st.mode !== "live") {
    return h("div", { class: "empty-state" }, "Demo mode — start  py web_server.py  and the schedule runs by itself.");
  }
  if (!sch) return h("div", { class: "empty-state" }, "Checking the scheduler…");
  const serverOn = fresh(sch.heartbeat?.server, 2);
  const taskOn = sch.task?.installed;
  const noTask = sch.task?.supported === false;      // Linux / Docker: the server loop is the scheduler
  const backend = st.settings.email.backend;
  const pwOk = backend !== "smtp" || !st.settings.email.username || sch.passwordSavedFor || sch.passwordInEnv;
  const row = (ok, title, detail, action) => h("li", { class: `auto-row ${ok === true ? "ok" : ok === false ? "warn" : ""}` },
    h("span", { class: "auto-icon", "aria-hidden": "true" }, ok === true ? "✓" : ok === false ? "!" : "•"),
    h("span", { class: "auto-text" }, h("strong", {}, title), h("small", {}, detail)), action || null);

  return h("div", {},
    h("ul", { class: "auto-list" },
      row(serverOn || taskOn ? true : false, serverOn || taskOn ? "Schedule is being watched" : "Nothing is watching the schedule",
        [serverOn ? `This dashboard server checks every 30 s (last ${ago(sch.heartbeat.server)}).` : "Dashboard server not checking.",
         noTask ? " Running as a service (e.g. Docker): it keeps running while the server/container is up."
           : taskOn ? " Windows background task installed — keeps running when this window is closed."
           : " Install the background task so it also runs when the dashboard is closed."].join(""),
        taskOn || noTask ? null : h("button", { type: "button", class: "btn btn-primary sm", disabled: installing, onclick: onInstall },
          installing ? "Installing…" : "Install background task")),
      row(pwOk ? true : false, pwOk ? "Email can send unattended" : "Scheduled emails cannot log in yet",
        backend !== "smtp" ? `Uses the ${backend} backend — no password needed.`
          : sch.passwordSavedFor ? `Password saved in Windows Credential Manager for ${sch.passwordSavedFor}.`
          : sch.passwordInEnv ? "Password comes from VFEX_SMTP_PASSWORD on the server."
          : "Save your SMTP / Gmail App Password once in the Email tab.",
        pwOk ? null : h("a", { class: "btn btn-ghost sm", href: "#/email" }, "Open Email tab")),
      row(null, sch.nextSend ? `Next email check: ${formatInZone(new Date(sch.nextSend), tz)}` : "No email scheduled",
        sch.nextSync ? `Next price sync ${Date.parse(sch.nextSync) <= Date.now() + 30000 ? "within a minute" : `in ${relativeTime(Date.parse(sch.nextSync) - Date.now())}`} · last sync ${ago(sch.lastSync)}` : "Auto-sync is off.")),
    h("h3", { class: "mini-head" }, "Recent automatic activity"),
    sch.events?.length
      ? h("ol", { class: "event-list" }, sch.events.slice(0, 8).map((e) => h("li", { class: e.ok ? "" : "fail" },
          h("span", { class: `event-kind ${e.kind}` }, e.kind === "send" ? (e.emailed ? "✉ Sent" : "✉ Check") : "⟳ Sync"),
          h("span", { class: "event-msg", title: e.trigger }, e.ok ? e.message : `⚠ ${e.message}`),
          h("time", { class: "muted", datetime: e.at, title: formatInZone(new Date(e.at), tz) }, ago(e.at)))))
      : h("p", { class: "muted" }, "Nothing yet — the first automatic sync runs within a minute."));
}

const FREQUENCIES = [
  { id: "weekdays", label: "Weekdays / trading days", desc: "Monday–Friday. VFEX does not trade at weekends." },
  { id: "daily", label: "Every day", desc: "Includes weekends; runs with no new trading date send nothing." },
  { id: "custom", label: "Custom days", desc: "Pick the days below." },
];

export function switchControl({ checked, onChange, label, id = nextId("sw") }) {
  const input = h("input", { type: "checkbox", id, role: "switch", class: "switch-input", checked,
    onchange: (e) => onChange(e.target.checked) });
  return h("label", { class: "switch", for: id }, input, h("span", { class: "switch-track", "aria-hidden": "true" }), h("span", { class: "switch-label" }, label));
}

export function mountSchedule(root, store, actions) {
  let timer = null;
  let installing = false;
  const countdown = h("strong", {});
  const statusBox = h("div", { role: "status", "aria-live": "polite" });

  async function install() {
    installing = true;
    drawStatus();
    const res = await api.installTask();
    installing = false;
    toast(res.ok ? "The schedule now runs even when the dashboard is closed (checks every 5 minutes while you are signed in)." : res.error,
      res.ok ? "success" : "error", { title: res.ok ? "Background task installed" : "Could not install" });
    await actions.refreshScheduler({ announce: false });
    drawStatus();
  }
  const drawStatus = () => mount(statusBox, automationStatus(store.get(), install, installing));

  function update(fn) {
    actions.updateSettings((s) => { fn(s.schedule); return s; });
  }

  function draw(st) {
    const sch = st.settings.schedule;
    const tz = sch.timezone || "Africa/Harare";
    const runs = sch.enabled ? nextRuns(sch, new Date(), 6) : [];
    const localTz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const showLocal = offsetMs(new Date(), localTz) !== offsetMs(new Date(), tz);
    const resendId = nextId("resend");
    const syncSel = h("select", { class: "input sm-select", "aria-label": "Sync interval", disabled: !sch.autoSync,
      onchange: (e) => update((s) => { s.syncEveryMinutes = Number(e.target.value); }) },
      SYNC_EVERY.map(([m, label]) => h("option", { value: m, selected: Number(sch.syncEveryMinutes) === m }, `every ${label}`)));

    const tzSelect = h("select", { id: "sch-tz", class: "input", onchange: (e) => update((s) => { s.timezone = e.target.value; }) },
      timezoneOptions().map((z) => h("option", { value: z, selected: z === tz }, tzLabel(z))));

    const timeRows = (sch.times || []).map((t, i) => {
      const id = nextId("time");
      return h("div", { class: "time-row" },
        h("label", { for: id, class: "sr-only" }, `Run time ${i + 1}`),
        h("input", { type: "time", id, class: "input time-input", value: t, required: true,
          onchange: (e) => {
            if (!e.target.value) return;
            update((s) => { s.times[i] = e.target.value; s.times = [...new Set(s.times)].sort(); });
          } }),
        h("span", { class: "muted" }, i === 0 ? "Main send" : "Catch-up send"),
        sch.times.length > 1
          ? h("button", { type: "button", class: "icon-btn", "aria-label": `Remove ${t}`, onclick: () => update((s) => { s.times.splice(i, 1); }) }, "✕")
          : null);
    });

    const dayChips = h("div", { class: "chip-row", role: "group", "aria-label": "Run days" },
      DAY_SHORT.map((d, i) => {
        const on = activeDays(sch).includes(i);
        return h("button", { type: "button", class: `chip${on ? " on" : ""}`, "aria-pressed": String(on),
          disabled: sch.frequency !== "custom", title: DAY_NAMES[i],
          onclick: () => update((s) => {
            const set = new Set(s.days || []);
            set.has(i) ? set.delete(i) : set.add(i);
            s.days = [...set].sort();
          }) }, d);
      }));

    mount(root,
      h("div", { class: "grid-2" },
        h("div", { class: "stack" },
          h("section", { class: "card" },
            h("header", { class: "card-head" }, h("div", {}, h("h2", {}, "Automated daily email"),
              h("p", { class: "card-sub" }, "At each send time the system scrapes VFEX, updates the database and Excel dashboard, then emails the update. Changes here apply within a minute — nothing to re-register."))),
            h("div", { class: "dispatch-row" },
              switchControl({ checked: sch.enabled, label: sch.enabled ? "Dispatch is ON" : "Dispatch is PAUSED",
                onChange: (v) => update((s) => { s.enabled = v; }) }),
              h("span", { class: `status-pill ${sch.enabled ? "ok" : "off"}` },
                sch.enabled ? (runs.length ? ["Next run in ", countdown] : "No run days selected") : "Scraping continues; emails are held")),
            !sch.enabled ? h("p", { class: "note" }, "While paused no scheduled email is sent; auto-sync keeps the prices and Excel file up to date. ",
              h("code", {}, "--force-email"), " still sends manually.") : null),

          h("section", { class: "card" },
            h("header", { class: "card-head" }, h("div", {}, h("h2", {}, "Automatic price sync"),
              h("p", { class: "card-sub" }, "Scrapes VFEX and refreshes the database, dashboard and Excel file — no email. Replaces clicking “Sync now”."))),
            h("div", { class: "dispatch-row" },
              switchControl({ checked: !!sch.autoSync, label: sch.autoSync ? "Auto-sync is ON" : "Auto-sync is OFF",
                onChange: (v) => update((s) => { s.autoSync = v; }) }),
              syncSel)),

          h("section", { class: "card" },
            h("header", { class: "card-head" }, h("div", {}, h("h2", {}, "Send time & time zone"))),
            h("div", { class: "field" },
              h("span", { class: "field-label" }, "Email send times"),
              h("div", { class: "time-list" }, timeRows),
              h("button", { type: "button", class: "btn btn-ghost sm", disabled: sch.times.length >= 4,
                onclick: () => update((s) => { s.times = [...new Set([...s.times, "16:00"])].sort(); }) }, "+ Add send time"),
              h("label", { class: "check-line", for: resendId },
                h("input", { type: "checkbox", id: resendId, checked: !!sch.resendEachRun,
                  onchange: (e) => update((s) => { s.resendEachRun = e.target.checked; }) }),
                h("span", {}, "Email at every send time, even if there is no new trading day")),
              h("p", { class: "hint" }, sch.resendEachRun
                ? "Every send time emails the latest standings, even if recipients already have them."
                : "Each trading date is emailed once: if the site has no new day yet, that send time sends nothing and a later (catch-up) time picks it up.")),
            h("div", { class: "field" },
              h("label", { class: "field-label", for: "sch-tz" }, "Time zone"), tzSelect,
              h("p", { class: "hint" }, "Default Africa/Harare (CAT, UTC+2) — VFEX’s market time."))),

          h("section", { class: "card" },
            h("header", { class: "card-head" }, h("div", {}, h("h2", {}, "Frequency"))),
            h("div", { class: "radio-cards", role: "radiogroup", "aria-label": "Frequency" },
              FREQUENCIES.map((f) => {
                const id = nextId("freq");
                return h("label", { class: `radio-card${sch.frequency === f.id ? " on" : ""}`, for: id },
                  h("input", { type: "radio", name: "frequency", id, value: f.id, checked: sch.frequency === f.id,
                    onchange: () => update((s) => { s.frequency = f.id; if (f.id === "custom" && !s.days?.length) s.days = [1, 2, 3, 4, 5]; }) }),
                  h("span", {}, h("strong", {}, f.label), h("small", {}, f.desc)));
              })),
            dayChips)),

        h("div", { class: "stack" },
          h("section", { class: "card" },
            h("header", { class: "card-head" }, h("div", {}, h("h2", {}, "Upcoming runs"), h("p", { class: "card-sub" }, tzLabel(tz)))),
            runs.length
              ? h("ol", { class: "run-list" }, runs.map((r, i) => h("li", { class: i === 0 ? "next" : "" },
                  h("span", { class: "run-when" }, formatInZone(r, tz)),
                  showLocal ? h("span", { class: "muted" }, `your time ${formatInZone(r, localTz, { weekday: undefined, year: undefined })}`) : null,
                  i === 0 ? h("span", { class: "badge badge-live" }, "Next") : null)))
              : h("div", { class: "empty-state" }, sch.enabled ? "No upcoming runs — add a run time or day." : "Dispatch is paused.")),

          h("section", { class: "card" },
            h("header", { class: "card-head" }, h("div", {}, h("h2", {}, "Automation status"),
              h("p", { class: "card-sub" }, "Runs on its own from the settings on this page."))),
            statusBox,
            h("details", { class: "cron" }, h("summary", {}, "Cron equivalent (Linux / cloud servers)"),
              h("pre", { class: "code-block" }, `# ${tz}\n*/5 * * * *  py scheduler_tick.py   # reads these settings\n# or fixed times:\n` + cronLines(sch).map((l) => `${l}  py run_daily.py`).join("\n")))))));
    drawStatus();

    clearInterval(timer);
    if (runs.length) {
      const tick = () => {
        const ms = runs[0] - Date.now();
        if (ms <= 0) { clearInterval(timer); draw(store.get()); return; }
        countdown.textContent = relativeTime(ms);
      };
      tick();
      timer = setInterval(tick, 1000);
    }
  }

  const unsub = store.subscribe(["settings"], (st) => draw(st));
  const unsubStatus = store.subscribe(["scheduler", "mode", "passwordSavedFor"], drawStatus);
  draw(store.get());
  // Pick up the server's new next-send time soon after an edit, instead of waiting for the 20 s poll.
  const unsubSaved = store.subscribe(["saveState"], (st) => { if (st.saveState === "saved") actions.refreshScheduler(); });
  return () => { unsub(); unsubStatus(); unsubSaved(); clearInterval(timer); };
}
