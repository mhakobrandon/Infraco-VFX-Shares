// Email & Preview tab: provider / SMTP settings, sender, subject template, attachments,
// test connection / send actions, and a live preview of the daily email.
import { debounce, h, mount, nextId } from "../lib/dom.js";
import { headline } from "../lib/metrics.js";
import { toast } from "../lib/toast.js";
import { api } from "../services/api.js";
import { DEFAULT_SUBJECT } from "../services/storage.js";
import { buildPreviewHtml, renderSubject } from "./emailPreview.js";
import { EMAIL_RE } from "./recipientsView.js";
import { switchControl } from "./scheduleView.js";

const SECURITY = [
  { id: "starttls", label: "TLS (STARTTLS)", port: 587 },
  { id: "ssl", label: "SSL / implicit TLS", port: 465 },
  { id: "none", label: "None (unencrypted)", port: 25 },
];
const VARS = ["company", "date", "price", "change_pct", "change", "volume"];

export function mountEmail(root, store, actions) {
  const em = () => store.get().settings.email;
  const set = (key, value) => actions.updateSettings((s) => { s.email[key] = value; return s; });
  const errors = new Map();

  // ------------------------------------------------------------ form controls (built once)
  function input(key, { label, type = "text", placeholder, hint, validate, autocomplete = "off", inputmode }) {
    const id = nextId(key), errId = nextId("err");
    const el = h("input", { id, type, class: "input", placeholder, autocomplete, inputmode, value: em()[key] ?? "",
      "aria-describedby": errId });
    const err = h("p", { class: "field-error", id: errId, role: "alert" });
    const check = () => {
      const msg = validate ? validate(el.value.trim()) : "";
      err.textContent = msg || "";
      el.setAttribute("aria-invalid", msg ? "true" : "false");
      msg ? errors.set(key, msg) : errors.delete(key);
      return !msg;
    };
    el.addEventListener("input", () => { set(key, type === "number" ? Number(el.value) || "" : el.value.trim()); if (errors.has(key)) check(); });
    el.addEventListener("blur", check);
    const wrap = h("div", { class: "field" }, h("label", { class: "field-label", for: id }, label), el,
      hint ? h("p", { class: "hint" }, hint) : null, err);
    wrap.sync = () => { if (document.activeElement !== el) el.value = em()[key] ?? ""; };
    wrap.check = check;
    return wrap;
  }
  const optionalEmail = (v) => (!v || EMAIL_RE.test(v) ? "" : "Enter a valid email address.");

  const backendSel = h("select", { id: nextId("backend"), class: "input", onchange: (e) => { set("backend", e.target.value); drawBackend(); } },
    h("option", { value: "smtp" }, "SMTP server (Gmail, Office 365, company relay)"),
    h("option", { value: "outlook" }, "Outlook desktop on this PC"),
    h("option", { value: "file" }, "Save to outbox folder only (no sending)"));
  const hostF = input("host", { label: "SMTP host", placeholder: "smtp.gmail.com", validate: (v) => (em().backend === "smtp" && !v ? "Host is required for SMTP." : "") });
  const portF = input("port", { label: "Port", type: "number", inputmode: "numeric", placeholder: "587",
    validate: (v) => (+v > 0 && +v < 65536 ? "" : "Port must be 1–65535.") });
  const secSel = h("select", { id: nextId("sec"), class: "input", onchange: (e) => {
    const prev = SECURITY.find((x) => x.id === em().security), next = SECURITY.find((x) => x.id === e.target.value);
    actions.updateSettings((s) => {
      s.email.security = next.id;
      if (!s.email.port || s.email.port === prev?.port) s.email.port = next.port;   // follow the usual port
      return s;
    });
    portF.sync();
  } }, SECURITY.map((x) => h("option", { value: x.id }, x.label)));
  const userF = input("username", { label: "Username", placeholder: "usually the full email address", autocomplete: "username" });

  const pwId = nextId("pw");
  const pwIn = h("input", { id: pwId, type: "password", class: "input", autocomplete: "current-password",
    placeholder: "App password / API key", oninput: (e) => store.set({ password: e.target.value }) });
  const pwToggle = h("button", { type: "button", class: "input-addon", "aria-controls": pwId, "aria-pressed": "false",
    onclick: () => {
      const show = pwIn.type === "password";
      pwIn.type = show ? "text" : "password";
      pwToggle.textContent = show ? "Hide" : "Show";
      pwToggle.setAttribute("aria-pressed", String(show));
    } }, "Show");
  const envNote = h("p", { class: "hint" });
  const savePwBtn = h("button", { type: "button", class: "btn btn-primary sm", onclick: savePassword }, "🔒 Save for scheduled emails");
  const forgetPwBtn = h("button", { type: "button", class: "link-btn", onclick: forgetPassword }, "Forget saved password");

  async function savePassword() {
    const pw = store.get().password;
    if (!pw) { pwIn.focus(); return toast("Type the password (for Gmail, a 16-character App Password) first.", "error"); }
    if (![hostF, portF].map((f) => f.check()).every(Boolean)) return;
    savePwBtn.disabled = true;
    savePwBtn.replaceChildren(h("span", { class: "spinner" }), " Checking login…");
    const res = await api.savePassword(em(), pw);
    savePwBtn.disabled = false;
    savePwBtn.textContent = "🔒 Save for scheduled emails";
    if (res.ok) store.set({ passwordSavedFor: res.passwordSavedFor });
    toast(res.ok ? res.message : res.error, res.ok ? "success" : res.demo ? "info" : "error",
      { title: res.ok ? "Password saved" : "Password not saved", timeout: res.ok ? 8000 : undefined });
    actions.refreshScheduler({ announce: false });
  }

  async function forgetPassword() {
    if (!confirm("Remove the saved SMTP password? Scheduled emails will stop sending until you save it again.")) return;
    const res = await api.forgetPassword();
    if (res.ok) store.set({ passwordSavedFor: null });
    toast(res.ok ? "Scheduled emails will not send until a password is saved again." : res.error, res.ok ? "info" : "error",
      { title: res.ok ? "Saved password removed" : "Could not remove" });
    actions.refreshScheduler({ announce: false });
  }

  const nameF = input("senderName", { label: "Sender name", placeholder: "InfraCo Share Price Automation" });
  const fromF = input("fromEmail", { label: "From email", type: "email", placeholder: "reports@company.com",
    validate: (v) => (!v ? "From address is required." : optionalEmail(v)) });
  const replyF = input("replyTo", { label: "Reply-To (optional)", type: "email", placeholder: "investor.relations@company.com", validate: optionalEmail });

  const subjId = nextId("subj");
  const subjIn = h("input", { id: subjId, class: "input", value: em().subjectTemplate || DEFAULT_SUBJECT,
    oninput: (e) => set("subjectTemplate", e.target.value) });
  const subjResolved = h("p", { class: "hint resolved" });
  const varChips = h("div", { class: "chip-row" }, VARS.map((v) => h("button", { type: "button", class: "chip var-chip",
    title: `Insert {{${v}}}`, onclick: () => {
      const token = `{{${v}}}`, start = subjIn.selectionStart ?? subjIn.value.length, end = subjIn.selectionEnd ?? start;
      subjIn.setRangeText(token, start, end, "end");
      subjIn.focus();
      set("subjectTemplate", subjIn.value);
    } }, `{{${v}}}`)),
    h("button", { type: "button", class: "link-btn", onclick: () => { subjIn.value = DEFAULT_SUBJECT; set("subjectTemplate", DEFAULT_SUBJECT); } }, "Reset"));

  const attach = (key, label, desc) => {
    const id = nextId(key);
    const cb = h("input", { type: "checkbox", id, checked: !!em()[key], onchange: (e) => set(key, e.target.checked) });
    const row = h("label", { class: "check-card", for: id }, cb, h("span", {}, h("strong", {}, label), h("small", {}, desc)));
    row.sync = () => { cb.checked = !!em()[key]; };
    return row;
  };
  const attachments = [
    attach("attachExcel", "Excel dashboard (.xlsx)", "The full INFRACO_Share_Price_Dashboard workbook"),
    attach("attachCsv", "CSV data export", "Every trading day: price, volume, MTD, YTD, change"),
    attach("includeCharts", "Summary snapshot charts", "Price trend and volume charts inline in the email body"),
  ];

  // ------------------------------------------------------------ actions
  const testBtn = h("button", { type: "button", class: "btn btn-ghost", onclick: testConnection }, "⚡ Test connection");
  const connResult = h("div", { class: "inline-result", role: "status", "aria-live": "polite" });
  const target = { kind: "self" };
  const customIn = h("input", { type: "email", class: "input", placeholder: "someone@company.com", "aria-label": "Custom test address",
    oninput: () => { target.kind = "custom"; radios.forEach((r) => { r.checked = r.value === "custom"; }); } });
  const radios = [];
  const radio = (value, label) => {
    const id = nextId("tt");
    const r = h("input", { type: "radio", name: "test-target", id, value, checked: target.kind === value,
      onchange: () => { target.kind = value; } });
    radios.push(r);
    return h("label", { class: "radio-inline", for: id }, r, label);
  };
  const selfLabel = h("span", {});
  const selLabel = h("span", {});
  const sendBtn = h("button", { type: "button", class: "btn btn-primary", onclick: () => sendNow(true) }, "✉ Send test email");
  const digestBtn = h("button", { type: "button", class: "btn btn-danger-ghost", onclick: () => sendNow(false) }, "Send today’s digest to selected recipients");

  function validateAll() {
    const fields = em().backend === "smtp" ? [hostF, portF, fromF, replyF] : [fromF, replyF];
    const ok = fields.map((f) => f.check()).every(Boolean);
    if (!ok) toast("Fix the highlighted fields first.", "error");
    return ok;
  }

  async function testConnection() {
    if (em().backend !== "smtp") return toast("Connection testing applies to the SMTP backend.", "info");
    if (![hostF, portF].map((f) => f.check()).every(Boolean)) return;
    testBtn.disabled = true;
    testBtn.replaceChildren(h("span", { class: "spinner dark" }), " Testing…");
    connResult.className = "inline-result";
    connResult.textContent = "";
    const res = await api.testConnection(em(), store.get().password);
    testBtn.disabled = false;
    testBtn.replaceChildren("⚡ Test connection");
    connResult.className = `inline-result ${res.ok ? "ok" : res.demo ? "info" : "error"}`;
    connResult.textContent = res.ok ? `✓ ${res.message}` : res.error;
    toast(res.ok ? res.message : res.error, res.ok ? "success" : res.demo ? "info" : "error",
      { title: res.ok ? "SMTP connection OK" : res.demo ? "Not connected" : "Connection failed" });
  }

  async function sendNow(isTest) {
    if (!validateAll()) return;
    const st = store.get();
    const selected = st.settings.recipients.filter((r) => r.active).map((r) => r.email);
    let recipients;
    if (!isTest) recipients = selected;
    else if (target.kind === "self") recipients = [em().fromEmail];
    else if (target.kind === "selected") recipients = selected;
    else recipients = [customIn.value.trim()];
    recipients = recipients.filter((r) => EMAIL_RE.test(r || ""));
    if (!recipients.length) return toast(isTest && target.kind === "custom" ? "Enter a valid address to send the test to." : "No valid recipients selected.", "error");
    if (!isTest && !confirm(`Send today's InfraCo update to ${recipients.length} recipient(s) now?\n\n${recipients.join("\n")}`)) return;
    const btn = isTest ? sendBtn : digestBtn;
    const label = btn.textContent;
    btn.disabled = true;
    btn.replaceChildren(h("span", { class: `spinner${isTest ? "" : " dark"}` }), " Sending…");
    const res = await api.sendTest({ recipients, email: em(), password: st.password, test: isTest });
    btn.disabled = false;
    btn.textContent = label;
    toast(res.ok ? `${res.message}. Subject: ${res.subject}` : res.error, res.ok ? "success" : res.demo ? "info" : "error",
      { title: res.ok ? (isTest ? "Test email sent" : "Digest sent") : res.demo ? "Not sent" : "Send failed", timeout: res.ok ? 8000 : undefined });
  }

  // ------------------------------------------------------------ preview
  const previewMode = { kind: "instant" };
  const envelope = h("dl", { class: "envelope" });
  const frameBox = h("div", { class: "preview-frame" });
  const iframe = h("iframe", { title: "Email preview", sandbox: "allow-same-origin", loading: "lazy" });
  frameBox.append(iframe);
  const modeSeg = h("div", { class: "segmented small", role: "group", "aria-label": "Preview mode" });

  function fit() {
    const doc = iframe.contentDocument;
    if (!doc?.body) return;
    doc.documentElement.style.overflow = "hidden";   // the frame is sized to its content: no inner scrollbars
    const scale = Math.min(1, frameBox.clientWidth / 900);
    const height = doc.documentElement.scrollHeight;
    iframe.style.height = `${height}px`;
    iframe.style.transform = `scale(${scale})`;
    frameBox.style.height = `${Math.ceil(height * scale)}px`;
  }
  iframe.addEventListener("load", () => {
    fit();
    // Server-rendered charts are <img>s: refit once they have loaded and given the page its height.
    iframe.contentDocument?.querySelectorAll("img").forEach((img) => img.addEventListener("load", fit));
  });
  new ResizeObserver(() => fit()).observe(frameBox);

  function drawModes() {
    const live = api.mode === "live";
    mount(modeSeg, [["instant", "Instant preview"], ["exact", "Exact render"]].map(([id, label]) =>
      h("button", { type: "button", class: previewMode.kind === id ? "on" : "", "aria-pressed": String(previewMode.kind === id),
        disabled: id === "exact" && !live, title: id === "exact" ? (live ? "Server-built HTML with the real matplotlib charts" : "Needs py web_server.py") : "Updates as you type",
        onclick: () => { previewMode.kind = id; drawModes(); drawPreview(); } }, label)));
  }

  const drawPreview = debounce(() => {
    const st = store.get();
    if (!st.days.length) { iframe.srcdoc = "<p style='font-family:sans-serif;color:#666;padding:20px'>No data to preview yet.</p>"; return; }
    const k = headline(st.days, st.target);
    const e = st.settings.email;
    const selected = st.settings.recipients.filter((r) => r.active);
    const subject = renderSubject(e.subjectTemplate || DEFAULT_SUBJECT, k, st.company);
    subjResolved.textContent = `→ ${subject}`;
    const files = [e.attachExcel && "INFRACO_Share_Price_Dashboard.xlsx", e.attachCsv && `INFRACO_share_prices_${k.asOf.replace(/-/g, "")}.csv`].filter(Boolean);
    const toText = selected.length
      ? selected.slice(0, 3).map((r) => r.name).join(", ") + (selected.length > 3 ? ` +${selected.length - 3} more` : "")
      : "— nobody selected —";
    mount(envelope,
      h("dt", {}, "From"), h("dd", {}, e.senderName ? `${e.senderName} <${e.fromEmail || "…"}>` : e.fromEmail || "—"),
      h("dt", {}, "To"), h("dd", { class: selected.length ? "" : "warn" }, toText, h("span", { class: "count" }, selected.length)),
      e.replyTo ? [h("dt", {}, "Reply-To"), h("dd", {}, e.replyTo)] : null,
      h("dt", {}, "Subject"), h("dd", { class: "subject" }, subject),
      h("dt", {}, "Attached"), h("dd", {}, files.length ? files.map((f) => h("span", { class: "file-chip" }, f.endsWith("xlsx") ? "▦ " : "▤ ", f)) : h("span", { class: "muted" }, "No attachments")));
    if (previewMode.kind === "exact" && api.mode === "live") {
      iframe.removeAttribute("srcdoc");
      iframe.src = api.previewUrl();
    } else {
      iframe.removeAttribute("src");
      iframe.srcdoc = buildPreviewHtml({ days: st.days, target: st.target, company: st.company, email: e });
    }
  }, 200);

  function drawBackend() {
    const b = em().backend;
    smtpBox.hidden = b !== "smtp";
    testBtn.hidden = b !== "smtp";
    backendNote.textContent = b === "outlook" ? "Sends through the Outlook profile signed in on this PC (needs pywin32)."
      : b === "file" ? "Writes .eml and .html files to output/outbox — useful for checking before going live." : "";
  }
  const backendNote = h("p", { class: "hint" });

  const smtpBox = h("div", {},
    h("div", { class: "form-grid" }, hostF, portF,
      h("div", { class: "field" }, h("label", { class: "field-label", for: secSel.id }, "Security"), secSel), userF,
      h("div", { class: "field span-2" }, h("label", { class: "field-label", for: pwId }, "Password / API key"),
        h("div", { class: "input-group" }, pwIn, pwToggle), envNote,
        h("div", { class: "row gap wrap pw-actions" }, savePwBtn, forgetPwBtn))),
    h("div", { class: "row gap" }, testBtn), connResult);

  const allFields = [hostF, portF, userF, nameF, fromF, replyF];
  function syncFields() {
    const e = em();
    backendSel.value = e.backend;
    secSel.value = e.security;
    allFields.forEach((f) => f.sync());
    attachments.forEach((a) => a.sync());
    if (document.activeElement !== subjIn) subjIn.value = e.subjectTemplate || DEFAULT_SUBJECT;
    const st = store.get();
    envNote.className = `hint ${st.passwordSavedFor || st.passwordInEnv ? "ok-text" : "warn-text"}`;
    envNote.textContent = st.passwordSavedFor
      ? `✓ Saved in Windows Credential Manager for ${st.passwordSavedFor} — scheduled emails can send. Leave blank to use it for tests too.`
      : st.passwordInEnv
        ? "✓ Scheduled emails use VFEX_SMTP_PASSWORD (set on the server). Leave blank to use it for tests too."
        : "⚠ No password saved, so scheduled emails cannot log in. Type it and click “Save for scheduled emails” (it is checked against the server first and stored encrypted by Windows, never in a file).";
    forgetPwBtn.hidden = !st.passwordSavedFor;
    const n = st.settings.recipients.filter((r) => r.active).length;
    selfLabel.textContent = `Myself (${e.fromEmail || "from address"})`;
    selLabel.textContent = `Selected recipients (${n})`;
    drawBackend();
  }

  mount(root,
    h("div", { class: "email-layout" },
      h("div", { class: "stack" },
        h("section", { class: "card" },
          h("header", { class: "card-head" }, h("div", {}, h("h2", {}, "Delivery provider"),
            h("p", { class: "card-sub" }, "How the daily email leaves this system."))),
          h("div", { class: "field" }, h("label", { class: "field-label", for: backendSel.id }, "Send using"), backendSel, backendNote),
          smtpBox),
        h("section", { class: "card" },
          h("header", { class: "card-head" }, h("div", {}, h("h2", {}, "Sender & message"))),
          h("div", { class: "form-grid" }, nameF, fromF, h("div", { class: "span-2" }, replyF)),
          h("div", { class: "field" }, h("label", { class: "field-label", for: subjId }, "Subject line template"), subjIn, varChips, subjResolved)),
        h("section", { class: "card" },
          h("header", { class: "card-head" }, h("div", {}, h("h2", {}, "Attachments & content"))),
          h("div", { class: "check-cards" }, attachments)),
        h("section", { class: "card" },
          h("header", { class: "card-head" }, h("div", {}, h("h2", {}, "Send now"),
            h("p", { class: "card-sub" }, "Uses the settings above, including unsaved edits. Test emails are marked [TEST] and are not logged as the day’s send."))),
          h("div", { class: "radio-stack", role: "radiogroup", "aria-label": "Send test to" },
            radio("self", selfLabel), radio("selected", selLabel),
            h("div", { class: "radio-inline custom" }, radio("custom", "Custom address:"), customIn)),
          h("div", { class: "row gap wrap" }, sendBtn, digestBtn))),
      h("aside", { class: "preview-col" },
        h("section", { class: "card preview-card" },
          h("header", { class: "card-head" }, h("div", {}, h("h2", {}, "Live email preview"),
            h("p", { class: "card-sub" }, "Today’s standing report with current metrics")), modeSeg),
          envelope, frameBox))));

  drawModes();
  syncFields();
  drawPreview();
  const unsub = store.subscribe(["settings", "days", "target", "passwordInEnv", "passwordSavedFor"], () => { syncFields(); drawPreview(); });
  // The tab can mount before the server is detected: enable "Exact render" once it is.
  const unsubMode = store.subscribe(["mode"], drawModes);
  return () => { unsub(); unsubMode(); };
}
