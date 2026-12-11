// Toast notifications (aria-live, so screen readers announce them).
import { h } from "./dom.js";

const ICONS = { success: "✓", error: "!", info: "i", warning: "!" };

function region() {
  let el = document.getElementById("toasts");
  if (!el) {
    el = h("div", { id: "toasts", class: "toasts", role: "status", "aria-live": "polite" });
    document.body.append(el);
  }
  return el;
}

export function toast(message, kind = "info", { title, timeout } = {}) {
  const close = h("button", { class: "toast-close", type: "button", "aria-label": "Dismiss" }, "×");
  const el = h("div", { class: `toast toast-${kind}` },
    h("span", { class: "toast-icon", "aria-hidden": "true" }, ICONS[kind] || "i"),
    h("div", { class: "toast-body" }, title ? h("strong", {}, title) : null, h("span", {}, message)),
    close);
  const remove = () => { el.classList.add("leaving"); setTimeout(() => el.remove(), 200); };
  close.addEventListener("click", remove);
  region().append(el);
  setTimeout(remove, timeout ?? (kind === "error" ? 9000 : 5000));
}
