// Recipients tab: add / edit / remove, activate via checkboxes, groups & tags, import / export.
import { download, h, mount, nextId } from "../lib/dom.js";
import { GROUPS } from "../services/storage.js";
import { toast } from "../lib/toast.js";

export const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const uid = () => `r${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const parseTags = (v) => [...new Set(String(v || "").split(/[,;|]/).map((t) => t.trim()).filter(Boolean))];

function field(label, input, error) {
  const errId = nextId("err");
  input.setAttribute("aria-describedby", errId);
  return h("div", { class: "field" }, h("label", { class: "field-label", for: input.id }, label), input,
    h("p", { class: "field-error", id: errId, role: "alert" }, error || ""));
}

/** CSV with a header row (name,email,group,tags,active) or a JSON array of the same objects. */
export function parseRecipientFile(text, filename) {
  let items;
  if (/\.json$/i.test(filename) || /^\s*[[{]/.test(text)) {
    const data = JSON.parse(text);
    items = Array.isArray(data) ? data : data.recipients || [];
  } else {
    const lines = text.replace(/^﻿/, "").split(/\r?\n/).filter((l) => l.trim());
    const split = (l) => (l.match(/("([^"]|"")*"|[^,]*)(,|$)/g) || []).map((c) => c.replace(/,$/, "").replace(/^"|"$/g, "").replace(/""/g, '"').trim());
    const head = split(lines.shift() || "").map((x) => x.toLowerCase());
    const hasHeader = head.includes("email");
    if (!hasHeader) lines.unshift(head.join(","));
    const col = (name, fallback) => (hasHeader ? head.indexOf(name) : fallback);
    items = lines.map((l) => {
      const c = split(l);
      const at = (i) => (i >= 0 ? c[i] : undefined);
      return { name: at(col("name", 0)), email: at(col("email", 1)), group: at(col("group", 2)),
               tags: at(col("tags", 3)), active: at(col("active", 4)) };
    });
  }
  return items.map((r) => ({
    name: String(r.name || "").trim(),
    email: String(r.email || "").trim().toLowerCase(),
    group: String(r.group || "Executive").trim() || "Executive",
    tags: Array.isArray(r.tags) ? r.tags.map(String) : parseTags(r.tags),
    active: !(r.active === false || /^(false|0|no|inactive)$/i.test(String(r.active ?? ""))),
  }));
}

export function mountRecipients(root, store, actions) {
  const local = { q: "", group: "all", editing: null };
  const update = (fn) => actions.updateSettings((s) => { fn(s.recipients, s); return s; });

  // ---- add form (built once so typing never loses focus)
  const nameIn = h("input", { id: nextId("rn"), class: "input", autocomplete: "off", placeholder: "Full name" });
  const emailIn = h("input", { id: nextId("re"), class: "input", type: "email", autocomplete: "off", placeholder: "name@company.com", required: true });
  const groupIn = h("select", { id: nextId("rg"), class: "input" }, GROUPS.map((g) => h("option", { value: g }, g)));
  const tagsIn = h("input", { id: nextId("rt"), class: "input", placeholder: "e.g. board, daily-digest" });
  const emailField = field("Email", emailIn);
  const nameField = field("Name", nameIn);
  const form = h("form", { class: "add-form", novalidate: true, onsubmit: (e) => { e.preventDefault(); add(); } },
    nameField, emailField, field("Group", groupIn), field("Tags (comma-separated)", tagsIn),
    h("div", { class: "field field-submit" }, h("button", { type: "submit", class: "btn btn-primary" }, "+ Add recipient")));
  const setErr = (fieldEl, msg) => {
    fieldEl.querySelector(".field-error").textContent = msg || "";
    fieldEl.querySelector("input").setAttribute("aria-invalid", msg ? "true" : "false");
  };

  function add() {
    const email = emailIn.value.trim().toLowerCase();
    const name = nameIn.value.trim();
    const list = store.get().settings.recipients;
    setErr(emailField, ""); setErr(nameField, "");
    if (!name) return setErr(nameField, "Enter a name."), nameIn.focus();
    if (!EMAIL_RE.test(email)) return setErr(emailField, "Enter a valid email address."), emailIn.focus();
    if (list.some((r) => r.email.toLowerCase() === email)) return setErr(emailField, "This address is already on the list."), emailIn.focus();
    update((rs) => rs.push({ id: uid(), name, email, group: groupIn.value, tags: parseTags(tagsIn.value), active: true }));
    nameIn.value = emailIn.value = tagsIn.value = "";
    nameIn.focus();
    toast(`${name} added and selected for the daily email.`, "success");
  }

  // ---- toolbar
  const search = h("input", { type: "search", class: "input", placeholder: "Search name, email or tag…", "aria-label": "Search recipients",
    oninput: (e) => { local.q = e.target.value.trim().toLowerCase(); drawList(); } });
  const groupFilter = h("select", { class: "input", "aria-label": "Filter by group",
    onchange: (e) => { local.group = e.target.value; drawList(); } });
  const fileIn = h("input", { type: "file", accept: ".csv,.json,text/csv,application/json", class: "sr-only", id: nextId("imp"),
    onchange: async (e) => {
      const file = e.target.files[0];
      e.target.value = "";
      if (!file) return;
      try {
        const parsed = parseRecipientFile(await file.text(), file.name);
        const existing = new Set(store.get().settings.recipients.map((r) => r.email.toLowerCase()));
        const valid = parsed.filter((r) => EMAIL_RE.test(r.email));
        const fresh = valid.filter((r) => !existing.has(r.email) && (existing.add(r.email), true));
        update((rs) => rs.push(...fresh.map((r) => ({ id: uid(), ...r, name: r.name || r.email.split("@")[0] }))));
        const skipped = parsed.length - fresh.length;
        toast(`Imported ${fresh.length} recipient(s)${skipped ? `, skipped ${skipped} invalid or duplicate` : ""}.`, fresh.length ? "success" : "warning");
      } catch (err) {
        toast(`Could not read ${file.name}: ${err.message}`, "error");
      }
    } });
  const badge = h("span", { class: "count-badge" });
  const listHost = h("div", {});
  const groupsHost = h("div", { class: "group-chips" });

  function visible(list) {
    return list.filter((r) => (local.group === "all" || r.group === local.group) &&
      (!local.q || [r.name, r.email, r.group, ...(r.tags || [])].some((v) => String(v).toLowerCase().includes(local.q))));
  }

  function exportList(kind) {
    const list = store.get().settings.recipients;
    if (kind === "json") {
      download("infraco_recipients.json", JSON.stringify(list.map(({ id, ...r }) => r), null, 2), "application/json");
    } else {
      const q = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
      const lines = ["name,email,group,tags,active", ...list.map((r) => [q(r.name), q(r.email), q(r.group), q((r.tags || []).join(", ")), r.active].join(","))];
      download("infraco_recipients.csv", "﻿" + lines.join("\n"), "text/csv");
    }
  }

  function drawGroups(list) {
    const groups = [...new Set([...GROUPS, ...list.map((r) => r.group)])];
    groupFilter.replaceChildren(h("option", { value: "all" }, "All groups"),
      ...groups.map((g) => h("option", { value: g, selected: local.group === g }, g)));
    mount(groupsHost, groups.map((g) => {
      const members = list.filter((r) => r.group === g);
      if (!members.length) return null;
      const on = members.filter((r) => r.active).length;
      const all = on === members.length;
      return h("button", { type: "button", class: `group-chip${all ? " on" : on ? " partial" : ""}`, "aria-pressed": String(all),
        title: all ? `Deselect everyone in ${g}` : `Select everyone in ${g}`,
        onclick: () => update((rs) => rs.forEach((r) => { if (r.group === g) r.active = !all; })) },
        h("span", { class: "group-check", "aria-hidden": "true" }, all ? "✓" : on ? "–" : ""), g, h("small", {}, `${on}/${members.length}`));
    }));
  }

  function rowView(r) {
    const cb = h("input", { type: "checkbox", checked: !!r.active, "aria-label": `Send daily email to ${r.name}`,
      onchange: (e) => update((rs) => { rs.find((x) => x.id === r.id).active = e.target.checked; }) });
    if (local.editing === r.id) {
      const n = h("input", { class: "input sm", value: r.name, "aria-label": "Name" });
      const em = h("input", { class: "input sm", type: "email", value: r.email, "aria-label": "Email" });
      const g = h("select", { class: "input sm", "aria-label": "Group" },
        [...new Set([...GROUPS, r.group])].map((x) => h("option", { value: x, selected: x === r.group }, x)));
      const t = h("input", { class: "input sm", value: (r.tags || []).join(", "), "aria-label": "Tags" });
      const save = () => {
        const email = em.value.trim().toLowerCase();
        if (!n.value.trim()) return toast("Name cannot be empty.", "error");
        if (!EMAIL_RE.test(email)) return toast("Enter a valid email address.", "error");
        if (store.get().settings.recipients.some((x) => x.id !== r.id && x.email.toLowerCase() === email)) return toast("Another recipient already uses that address.", "error");
        local.editing = null;
        update((rs) => Object.assign(rs.find((x) => x.id === r.id), { name: n.value.trim(), email, group: g.value, tags: parseTags(t.value) }));
      };
      [n, em, t].forEach((el) => el.addEventListener("keydown", (e) => { if (e.key === "Enter") save(); if (e.key === "Escape") { local.editing = null; drawList(); } }));
      setTimeout(() => n.focus());
      return h("tr", { class: "editing" }, h("td", {}, cb), h("td", {}, n), h("td", {}, em), h("td", {}, g), h("td", {}, t),
        h("td", { class: "actions" },
          h("button", { type: "button", class: "btn btn-primary sm", onclick: save }, "Save"),
          h("button", { type: "button", class: "btn btn-ghost sm", onclick: () => { local.editing = null; drawList(); } }, "Cancel")));
    }
    return h("tr", { class: r.active ? "" : "inactive" },
      h("td", {}, cb),
      h("td", {}, h("div", { class: "person" }, h("span", { class: "avatar", "aria-hidden": "true" },
        r.name.split(/\s+/).map((p) => p[0]).slice(0, 2).join("").toUpperCase()), r.name)),
      h("td", { class: "mono" }, r.email),
      h("td", {}, h("span", { class: `group-pill g-${r.group.toLowerCase().replace(/[^a-z]/g, "")}` }, r.group)),
      h("td", {}, (r.tags || []).map((t) => h("span", { class: "tag" }, t))),
      h("td", { class: "actions" },
        h("button", { type: "button", class: "icon-btn", "aria-label": `Edit ${r.name}`, onclick: () => { local.editing = r.id; drawList(); } }, "✎"),
        h("button", { type: "button", class: "icon-btn danger", "aria-label": `Remove ${r.name}`, onclick: () => {
          if (!confirm(`Remove ${r.name} <${r.email}> from the recipient list?`)) return;
          update((rs) => rs.splice(rs.findIndex((x) => x.id === r.id), 1));
          toast(`${r.name} removed.`, "info");
        } }, "✕")));
  }

  function drawList() {
    const list = store.get().settings.recipients;
    const shown = visible(list);
    const active = list.filter((r) => r.active).length;
    badge.textContent = `${active} of ${list.length} selected`;
    badge.className = `count-badge${active ? "" : " warn"}`;
    drawGroups(list);
    const allShownOn = shown.length && shown.every((r) => r.active);
    const ids = new Set(shown.map((r) => r.id));
    mount(listHost,
      list.length === 0
        ? h("div", { class: "empty-state" }, h("strong", {}, "No recipients yet"),
            h("p", {}, "Add people above, or import a CSV with columns name,email,group,tags."))
        : h("div", { class: "table-scroll" }, h("table", { class: "data-table recipients" },
            h("thead", {}, h("tr", {},
              h("th", { scope: "col", class: "check" }, h("input", { type: "checkbox", checked: !!allShownOn,
                "aria-label": "Select all shown", onchange: (e) => update((rs) => rs.forEach((r) => { if (ids.has(r.id)) r.active = e.target.checked; })) })),
              h("th", { scope: "col" }, "Name"), h("th", { scope: "col" }, "Email"), h("th", { scope: "col" }, "Group"),
              h("th", { scope: "col" }, "Tags"), h("th", { scope: "col", class: "actions" }, h("span", { class: "sr-only" }, "Actions")))),
            h("tbody", {}, shown.length ? shown.map(rowView)
              : h("tr", {}, h("td", { colspan: 6, class: "empty-cell" }, "No recipients match the filter."))))),
      active === 0 && list.length
        ? h("p", { class: "note warn" }, "⚠ Nobody is selected — the daily email will not be sent.") : null);
  }

  mount(root,
    h("section", { class: "card" },
      h("header", { class: "card-head" }, h("div", {}, h("h2", {}, "Add recipient"),
        h("p", { class: "card-sub" }, "Selected recipients receive the automated daily email."))),
      form),
    h("section", { class: "card" },
      h("header", { class: "card-head" },
        h("div", {}, h("h2", {}, "Distribution list ", badge), h("p", { class: "card-sub" }, "Tick to include in the daily email. Click a group to toggle all its members.")),
        h("div", { class: "toolbar" },
          h("button", { type: "button", class: "btn btn-ghost sm", onclick: () => update((rs) => rs.forEach((r) => { if (visible([r]).length) r.active = true; })) }, "Select all"),
          h("button", { type: "button", class: "btn btn-ghost sm", onclick: () => update((rs) => rs.forEach((r) => { if (visible([r]).length) r.active = false; })) }, "Clear selection"),
          h("label", { class: "btn btn-ghost sm", for: fileIn.id, tabindex: "0", role: "button",
            onkeydown: (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); fileIn.click(); } } }, "⤒ Import"), fileIn,
          h("button", { type: "button", class: "btn btn-ghost sm", onclick: () => exportList("csv") }, "⤓ CSV"),
          h("button", { type: "button", class: "btn btn-ghost sm", onclick: () => exportList("json") }, "⤓ JSON"))),
      h("div", { class: "filter-row" }, search, groupFilter),
      groupsHost,
      listHost));

  const unsub = store.subscribe(["settings"], drawList);
  drawList();
  return unsub;
}
