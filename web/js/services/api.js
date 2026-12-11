// Service layer. "live" talks to web_server.py (SQLite + the real scraper and mailer);
// "demo" is used when no backend answers, e.g. when web/ is served by a plain static server.
// Demo mode never pretends: actions that need the backend say so instead of faking success.
import { SEED_ROWS } from "../data/seed.js";
import { defaultSettings, loadLocalSettings, normaliseSettings, saveLocalSettings, stripSecrets } from "./storage.js";

const DEMO_NOTE = "Demo mode — start the server with  py web_server.py  to do this for real.";

async function request(method, url, body, timeoutMs = 20000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method,
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      signal: ctrl.signal,
    });
    const data = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
    if (!res.ok && data.ok !== false) data.ok = false;
    if (!res.ok && !data.error) data.error = `HTTP ${res.status}`;
    return data;
  } catch (err) {
    return { ok: false, error: err.name === "AbortError" ? "The server took too long to answer" : "Could not reach the server" };
  } finally {
    clearTimeout(timer);
  }
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

export const api = {
  mode: "demo",

  async init() {
    // ?demo forces demo mode (seed data, settings kept in this browser only) even with the server up.
    if (location.protocol === "file:" || new URLSearchParams(location.search).has("demo")) return (this.mode = "demo");
    const res = await request("GET", "/api/health", null, 2500);
    this.mode = res.ok ? "live" : "demo";
    return this.mode;
  },

  async getPrices() {
    if (this.mode === "live") {
      const res = await request("GET", "/api/prices");
      if (res.ok) return res;
      throw new Error(res.error);
    }
    return { ok: true, company: "InfraCo", symbol: "INFR.vx", target: 33, rows: SEED_ROWS,
             sources: {}, lastRun: null, emailLog: [], demo: true };
  },

  async sync() {
    if (this.mode === "live") return request("POST", "/api/sync", {}, 260000);
    await wait(900);
    return { ok: false, demo: true, error: DEMO_NOTE };
  },

  /** Server settings win when live (the scheduled job reads them); localStorage otherwise. */
  async getSettings() {
    if (this.mode === "live") {
      const res = await request("GET", "/api/settings");
      if (res.ok) {
        const settings = normaliseSettings(res.settings);
        saveLocalSettings(settings);
        return { settings, saved: res.saved, passwordInEnv: res.passwordInEnv, passwordSavedFor: res.passwordSavedFor || null };
      }
    }
    return { settings: loadLocalSettings() || defaultSettings(), saved: false, passwordInEnv: false, passwordSavedFor: null };
  },

  /** What the background scheduler last did and will do next (live only). */
  async getScheduler() {
    if (this.mode !== "live") return null;
    const res = await request("GET", "/api/scheduler", null, 15000);
    return res.ok ? res : null;
  },

  async installTask() {
    if (this.mode !== "live") return { ok: false, demo: true, error: DEMO_NOTE };
    return request("POST", "/api/scheduler/install-task", {}, 70000);
  },

  async savePassword(email, password) {
    if (this.mode !== "live") return { ok: false, demo: true, error: DEMO_NOTE };
    return request("POST", "/api/email/save-password", { email: stripSecrets(email), password }, 30000);
  },

  async forgetPassword() {
    if (this.mode !== "live") return { ok: false, demo: true, error: DEMO_NOTE };
    return request("POST", "/api/email/forget-password", {});
  },

  async saveSettings(settings) {
    const clean = stripSecrets(settings);
    saveLocalSettings(clean);
    if (this.mode !== "live") return { ok: true, local: true };
    return request("PUT", "/api/settings", { settings: clean });
  },

  async testConnection(email, password) {
    if (this.mode !== "live") { await wait(500); return { ok: false, demo: true, error: DEMO_NOTE }; }
    return request("POST", "/api/email/test-connection", { email: stripSecrets(email), password }, 30000);
  },

  async sendTest({ recipients, email, password, test = true }) {
    if (this.mode !== "live") { await wait(500); return { ok: false, demo: true, error: DEMO_NOTE }; }
    return request("POST", "/api/email/send-test",
                   { recipients, email: stripSecrets(email), password, test }, 120000);
  },

  previewUrl: () => `/api/email/preview?t=${Date.now()}`,
  excelUrl: () => "/api/export/xlsx",
};
