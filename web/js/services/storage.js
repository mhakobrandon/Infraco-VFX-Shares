// localStorage persistence. Passwords are never written here (see stripSecrets).

const KEY = "infraco.dashboard.settings.v1";
const UI_KEY = "infraco.dashboard.ui.v1";

export const GROUPS = ["Executive", "Finance", "IR", "Operations"];
export const DEFAULT_SUBJECT = "{{company}} Share Price Update | {{date}} | {{price}}¢ ({{change_pct}})";

export function defaultSettings() {
  return {
    version: 1,
    schedule: {
      enabled: true,
      times: ["08:30", "13:00"],
      timezone: "Africa/Harare",
      frequency: "weekdays",          // weekdays | daily | custom
      days: [1, 2, 3, 4, 5],          // 0 = Sunday (custom frequency)
      autoSync: true,                 // scrape every syncEveryMinutes, no email
      syncEveryMinutes: 60,
      resendEachRun: false,           // email at every send time even with no new trading day
    },
    recipients: [],
    email: {
      backend: "smtp",
      host: "smtp.gmail.com",
      port: 587,
      security: "starttls",           // starttls | ssl | none
      senderName: "InfraCo Share Price Automation",
      fromEmail: "",
      username: "",
      replyTo: "",
      subjectTemplate: DEFAULT_SUBJECT,
      attachExcel: true,
      attachCsv: false,
      includeCharts: true,
    },
  };
}

const SECRET = new Set(["password", "smtp_password", "apiKey", "api_key"]);
export function stripSecrets(v) {
  if (Array.isArray(v)) return v.map(stripSecrets);
  if (v && typeof v === "object") {
    return Object.fromEntries(Object.entries(v).filter(([k]) => !SECRET.has(k)).map(([k, x]) => [k, stripSecrets(x)]));
  }
  return v;
}

/** Fill any missing keys from defaults, so settings saved by an older version still load. */
export function normaliseSettings(s) {
  const d = defaultSettings();
  if (!s || typeof s !== "object") return d;
  return {
    ...d, ...s,
    schedule: { ...d.schedule, ...(s.schedule || {}) },
    email: { ...d.email, ...(s.email || {}) },
    recipients: Array.isArray(s.recipients) ? s.recipients : d.recipients,
  };
}

function read(key) {
  try { return JSON.parse(localStorage.getItem(key) || "null"); } catch { return null; }
}
function write(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); return true; } catch { return false; }
}

export const loadLocalSettings = () => { const s = read(KEY); return s ? normaliseSettings(s) : null; };
export const saveLocalSettings = (s) => write(KEY, stripSecrets(s));
export const loadUiState = () => read(UI_KEY) || {};
export const saveUiState = (ui) => write(UI_KEY, ui);
