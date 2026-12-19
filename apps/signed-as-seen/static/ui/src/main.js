/* global document */
import { invoke, view, router } from "@forge/bridge";
import "./style.css";
import { createWatcher } from "./watch.js";

let mode = "issue"; // "issue" (panel in an issue) or "page" (full page for request #1)
const call = (name, extra) => invoke(name, { ...(mode === "page" ? { issueKey: "first" } : {}), ...(extra || {}) });

const root = document.querySelector("#app");

/** Create an element. Text is always set as text, never as HTML. */
function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "disabled") el.disabled = true;
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const kid of kids.flat()) if (kid !== undefined && kid !== null && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  return el;
}
function mount(...nodes) { root.replaceChildren(...nodes.flat().filter(Boolean)); }
const skeleton = () => [h("div", { class: "skel" }), h("div", { class: "skel" }), h("div", { class: "skel" })];
const errorBox = (message, retry) => h("div", { class: "banner red", role: "alert" }, h("strong", {}, "Something went wrong"), message, retry ? h("div", { class: "actions" }, h("button", { onclick: retry }, "Retry")) : null);

function diffList(changes) {
  return h("ul", { class: "diff" }, changes.map((c) => h("li", {}, `${c.label}: `, h("span", { class: "from" }, c.from), " \u2192 ", h("strong", {}, c.to))));
}

// ---------------------------------------------------------------- packet panel
const state = { packet: null, stale: null, note: "", busy: false, justification: "", contact: "", onFile: false, cbNote: "" };
const watcher = createWatcher({ doc: document, invoke: (n) => call(n), getShown: () => state.packet, reload: () => loadPacket(), now: () => performance.now(), setTimer: (fn, ms) => setInterval(fn, ms), clearTimer: (t) => clearInterval(t) });
globalThis.addEventListener("focus", () => watcher.onVisible());

async function loadPacket() {
  mount(h("h1", {}, "Approval packet"), skeleton());
  try {
    const result = await call("saa.packet");
    if (!result.ok) {
      state.packet = null;
      if (result.code === "UNTRACKED") { mount(h("h1", {}, "Approval packet"), h("p", { class: "muted" }, "This request type isn't tracked. Ask your admin to set up the demo site or add material fields.")); return; }
      mount(h("h1", {}, "Approval packet"), errorBox(result.message || "Could not load the packet.", loadPacket));
      return;
    }
    state.packet = result;
    state.stale = null;
    state.note = "";
    renderPacket();
    schedulePolling();
  } catch {
    mount(h("h1", {}, "Approval packet"), errorBox("Could not reach the app.", loadPacket));
  }
}

const schedulePolling = () => watcher.start();

function row(label, value) { return h("tr", {}, h("th", { scope: "row" }, label), h("td", {}, value)); }

function renderPacket() {
  const p = state.packet;
  const parts = [h("h1", {}, mode === "page" ? `Approval packet for ${p.issueKey}` : "Approval packet"), h("p", { class: "muted sub" }, "Exactly what you are approving. ", h("span", { class: "chip", title: `Packet ${p.hash12}` }, "Sealed copy"))];

  if (p.voided) {
    parts.push(h("div", { class: "banner red", role: "alert" }, h("strong", {}, "Approval voided"), "It was voided because something changed after it was approved:", diffList(p.voided.changes), h("div", {}, "A new approval is waiting for you. Check the new details with the vendor before you decide.")));
  }
  if (state.stale) {
    parts.push(h("div", { class: "banner red", role: "alert" }, h("strong", {}, "Changed while you were reading"), "Nothing was recorded. What changed:", diffList(state.stale),
      h("div", { class: "actions" }, h("button", { class: "primary", onclick: loadPacket }, "Re-read the request"))));
  }
  if (p.status === "Ready to pay") {
    parts.push(h("div", { class: "banner green" }, h("strong", {}, `Approved. ${p.status}.`), "If the amount or the vendor's bank account changes, this approval is voided and comes back to you."));
  } else if (p.declined) {
    parts.push(h("div", { class: "banner green" }, h("strong", {}, "Declined"), "The money never moved."));
  } else if (p.status !== "Waiting for approval" && p.status) {
    parts.push(h("div", { class: "banner blue" }, h("strong", {}, p.status), p.status === "Resolved" ? "This request was declined or closed. The money did not move." : "Nothing is waiting on you."));
  }

  const v = p.vendor;
  const table = h("table", { "aria-label": "Approval packet" },
    h("tbody", {}, p.fields.map((f) => row(f.label, f.value)),
      v ? row("Vendor", `${v.name} (${v.vendorId})`) : row("Vendor", "No vendor record"),
      v ? row("Vendor bank account", v.bankMask) : null,
      v ? row("Payment terms", v.terms) : null,
      row("Attachments", p.attachments.length ? p.attachments.map((a) => `${a.name} (${Math.round(a.size / 1024)} KB)`).join(", ") : "None")));
  parts.push(table);
  const redShown = Boolean(p.voided || state.stale);
  const notes = p.notes.filter((n) => !(redShown && n.startsWith("Changed since")));
  if (notes.length) parts.push(h("div", { class: "banner amber" }, h("strong", {}, "Worth a look"), h("ul", { class: "diff" }, notes.map((n) => h("li", {}, n)))));
  if (p.overLimit) parts.push(h("div", { class: "banner amber" }, `Exceeds your limit ($${p.authority.toLocaleString("en-US")}). You can decline, not approve.`));

  const re0 = p.reapproval;
  if (p.status === "Waiting for approval" && re0 && re0.callbackNeeded) {
    if (p.people) parts.push(peopleList(p.people));
    parts.push(callbackSection(p, re0));
  }
  if (p.status === "Waiting for approval") {
    if (p.canDecide) {
      const why = h("textarea", { id: "why", "aria-label": "Why are you deciding this?", placeholder: "Why? (at least 10 characters)", oninput: (e) => { state.justification = e.target.value; update(); } });
      why.value = state.justification;
      const approve = h("button", { class: "primary", id: "approve", onclick: () => decide("approve") }, "Approve");
      const decline = h("button", { class: "danger", id: "decline", onclick: () => decide("decline") }, "Decline");
      const re = p.reapproval;
      const needCallback = Boolean(re && re.callbackNeeded && !re.callback);
      const blocked = re && re.blockedReason ? re.blockedReason : "";
      const update = () => { const ok = state.justification.trim().length >= 10 && !state.busy; approve.disabled = !ok || p.overLimit || Boolean(blocked) || needCallback; decline.disabled = !ok; };
      update();
      if (blocked) parts.push(h("div", { class: "banner amber", role: "status" }, blocked));
      parts.push(h("label", { for: "why" }, "Your reason"), why, h("div", { class: "actions" }, approve, decline));
      if (state.note) parts.push(h("div", { class: "banner red", role: "alert" }, state.note));
    } else {
      parts.push(h("p", { class: "muted" }, p.cannotDecideReason || ""));
    }
  }
  if (p.status === "Ready to pay" || p.status === "Waiting for approval") parts.push(h("div", { class: "live" }, h("span", { class: "dot" }), "Watching this request while the tab is open"));
  const shownHistory = (p.receipts || []).filter((r) => ["APPROVED", "DECLINED", "VOID", "STALE_REJECTED", "CALLBACK_VERIFIED"].includes(r.event));
  if (shownHistory.length) {
    const names = { APPROVED: "Approved", DECLINED: "Declined", VOID: "Approval voided", STALE_REJECTED: "Click refused, the request had changed", CALLBACK_VERIFIED: "Vendor called back on a number on file" };
    parts.push(h("h2", {}, "History"), h("ul", { class: "diff" }, shownHistory.map((r) => h("li", {}, `${names[r.event]}`, r.note ? ` ("${r.note}")` : "", r.callbackChecked ? " A colleague had already called the vendor back." : "", r.phoneChecked ? " Phoned the vendor on a number we already had." : ""))));
  }
  if (mode === "page") parts.push(h("div", { id: "vendors" }));
  mount(parts);
  if (mode === "page") renderVendors();
}

/** The four people kept apart when a callback is needed. */
function peopleList(people) {
  const mark = { ok: ["\u2713", "Done"], same: ["\u2715", "Same person"], waiting: ["\u23F2", "Waiting"] };
  return h("div", { id: "people" }, h("h2", {}, "Four different people"),
    h("ul", { class: "people", "aria-label": "Four different people" }, people.map((x) => h("li", { class: `person ${x.state}` },
      h("span", { class: "mark", "aria-hidden": "true" }, mark[x.state][0]),
      h("span", { class: "role" }, x.role),
      h("span", { class: "who" }, x.who),
      h("span", { class: "sr" }, ` (${mark[x.state][1]})`)))));
}

const sinceText = (iso) => (/^\d{4}-\d{2}-\d{2}/u.test(iso) ? iso.slice(0, 10) : "");

/** When a callback is needed: a colleague who is not the requester, the approver or the person who changed the account phones the vendor and records it. */
function callbackSection(p, re) {
  const box = [h("h2", {}, "Callback to the vendor")];
  if (re.callback) {
    const who = re.callback.byYou ? "You recorded it, so a colleague has to approve." : "Recorded by a colleague who did not change the account.";
    box.push(h("div", { class: "banner green", role: "status" }, h("strong", {}, "Callback recorded"), `${re.callback.contact} confirmed the new account on a number already on file. ${who}`));
    return h("div", { id: "callback" }, box);
  }
  const why = re.reason === "recent_bank_change" ? "The vendor's bank account changed in the last 30 days" : "The bank account changed after the last approval";
  box.push(h("p", { class: "muted" }, `${why}, so nobody can approve until a colleague phones the vendor and records it here. That colleague cannot be the approver, the person who raised the request, or the person who changed the account.`));
  const ph = re.callbackPhone;
  if (ph) {
    const since = ph.since ? sinceText(ph.since) : "";
    if (ph.tooNew) box.push(h("div", { class: "banner red", role: "alert" }, h("strong", {}, "Phone number too new"), `${ph.number} changed ${ph.daysAgo === 0 ? "today" : ph.daysAgo === 1 ? "1 day ago" : `${ph.daysAgo} days ago`}. A number has to be on file for at least 14 days before it counts.`));
    else box.push(h("p", {}, h("strong", {}, `Call ${ph.number}`), since ? `, on file since ${since}` : ", on file since the vendor was added"));
  }
  // The person who changed the account sees the rule and the number, but no form: the approve area says why.
  if (re.youChangedBank) return h("div", { id: "callback" }, box);
  const contact = h("input", { type: "text", id: "cb-contact", autocomplete: "off", placeholder: "Name and role at the vendor", oninput: (e) => { state.contact = e.target.value; sync(); } });
  contact.value = state.contact;
  const onFile = ph ? null : h("input", { type: "checkbox", id: "cb-onfile", checked: state.onFile, onchange: (e) => { state.onFile = e.target.checked; sync(); } });
  const save = h("button", { class: "primary", id: "cb-save", onclick: () => recordCallback() }, "Record callback");
  function sync() { save.disabled = state.busy || (!ph && !state.onFile) || (ph && ph.tooNew) || state.contact.trim().length < 3; }
  sync();
  box.push(h("label", { for: "cb-contact" }, "Who at the vendor confirmed it?"), contact,
    onFile ? h("label", { class: "check", for: "cb-onfile" }, onFile, " I called a number we had on file before this change, not one from an email or this request.") : null,
    h("div", { class: "actions" }, save));
  if (state.cbNote) box.push(h("div", { class: "banner red", role: "alert" }, state.cbNote));
  return h("div", { id: "callback" }, box);
}

async function recordCallback() {
  state.busy = true; state.cbNote = "";
  root.querySelectorAll("button").forEach((b) => { b.disabled = true; });
  try {
    const r = await call("saa.callback", { hash: state.packet.hash, contact: state.contact, onFile: state.onFile || Boolean(state.packet.reapproval && state.packet.reapproval.callbackPhone) });
    state.busy = false;
    if (r.ok) { state.contact = ""; state.onFile = false; await loadPacket(); return; }
    state.cbNote = r.message || "That did not work.";
    renderPacket();
  } catch {
    state.busy = false;
    state.cbNote = "The callback was not recorded. Try again.";
    renderPacket();
  }
}

let vendorNote = "";
async function renderVendors(target, custom) {
  let res;
  try { res = await invoke("saa.vendors.list"); } catch { return; }
  const box = target || root.querySelector("#vendors");
  if (!box || res.mode !== "local") return;
  box.replaceChildren();
  if (custom === undefined) custom = res.custom === true;
  const msg = h("p", { class: "muted", role: "status" }, vendorNote);
  const intro = custom
    ? "The app checks each request's vendor field against this list. Enter the vendor key exactly as it appears in that field. Only the last four digits of a bank account are kept; the rest is stored as a one-way hash."
    : "This site does not have Assets access, so the demo keeps its vendors here. Change a vendor's bank account, phone number or both below; an approved request that uses it is voided within seconds, and a changed bank account needs a callback.";
  const rows = res.vendors.map((v) => {
    const input = h("input", { type: "text", "aria-label": `New bank account for ${v.name}`, placeholder: "New account number", autocomplete: "off" });
    const phoneInput = h("input", { type: "text", "aria-label": `New phone number for ${v.name}`, placeholder: "New phone number", autocomplete: "off" });
    const save = h("button", { onclick: async () => { save.disabled = true; msg.textContent = "Saving..."; try { const r = await invoke("saa.vendors.save", { key: v.key, bank: input.value, phone: phoneInput.value }); msg.textContent = r.ok ? `Saved. ${v.name} was updated.` : r.message; if (r.ok) { vendorNote = msg.textContent; renderVendors(target, custom); } } catch { msg.textContent = "Could not save. Try again."; } save.disabled = false; } }, "Save");
    return h("tr", {}, h("th", { scope: "row" }, `${v.name} (${custom ? v.key : v.vendorId})`), h("td", {}, `Bank account ${v.bankMask}`, h("br"), `Phone ${v.phone || "none"}`), h("td", {}, input, " ", phoneInput, " ", save));
  });
  box.append(h("h2", {}, "Vendor list"), h("p", { class: "muted" }, intro),
    rows.length ? h("table", { "aria-label": "Vendor list" }, h("tbody", {}, rows)) : h("p", { class: "muted" }, "No vendors yet."), msg);
  if (!custom) return;
  const f = {};
  const field = (k, label, ph) => { f[k] = h("input", { type: "text", id: `v-${k}`, placeholder: ph, autocomplete: "off" }); return h("div", {}, h("label", { for: `v-${k}` }, label), f[k]); };
  const add = h("button", { class: "primary", onclick: async () => {
    add.disabled = true; msg.textContent = "Adding...";
    try {
      const r = await invoke("saa.vendors.add", Object.fromEntries(Object.entries(f).map(([k, el]) => [k, el.value])));
      msg.textContent = r.message;
      if (r.ok) { vendorNote = r.message; renderVendors(target, custom); return; }
    } catch { msg.textContent = "Could not add. Try again."; }
    add.disabled = false;
  } }, "Add vendor");
  box.append(h("h3", {}, "Add a vendor"), field("key", "Vendor key", "As typed in the vendor field"), field("name", "Legal name", "Acme Supplies Ltd"), field("bank", "Bank account number", "Account number or IBAN"), field("phone", "Phone number (optional)", "+1 555 0142"), field("terms", "Payment terms", "Net 30"), h("div", { class: "actions" }, add));
}

async function decide(decision) {
  state.busy = true; state.note = "";
  const buttons = root.querySelectorAll("button");
  buttons.forEach((b) => { b.disabled = true; });
  try {
    const r = await call("saa.decide", { decision, hash: state.packet.hash, justification: state.justification });
    state.busy = false;
    if (r.ok) { state.justification = ""; await loadPacket(); return; }
    if (r.code === "STALE") { state.stale = r.changes && r.changes.length ? r.changes : [{ label: "Request", from: "what you saw", to: "what it is now" }]; renderPacket(); return; }
    state.note = r.message || "That did not work.";
    renderPacket();
  } catch {
    state.busy = false;
    state.note = "Your decision was not recorded. Try again.";
    renderPacket();
  }
}

// ---------------------------------------------------------------- admin page (demo site setup)
async function renderAdmin() {
  const ok = await renderAdminMain();
  if (ok) await renderProjectSection();
  if (ok) renderPayFile();
}

// ---------------------------------------------------------------- payment file check
function renderPayFile() {
  const box = h("div", { id: "payfile" });
  root.append(box);
  const input = h("textarea", { id: "pf-text", rows: "5", "aria-label": "Payment file", placeholder: "FIN-1, 4800, 00114417\nFIN-2, 48000, 00119902" });
  const out = h("div", { role: "status" });
  const run = h("button", { class: "primary", id: "pf-check", onclick: async () => {
    run.disabled = true; out.replaceChildren(h("p", { class: "muted" }, "Checking each payment against its approval..."));
    let r;
    try { r = await invoke("saa.payfile", { text: input.value }); } catch { r = { ok: false, message: "Could not check the file. Try again." }; }
    run.disabled = false;
    if (!r.ok) { out.replaceChildren(errorBox(r.message)); return; }
    const money = (n) => `$${Number(n).toLocaleString("en-US")}`;
    const summary = r.hold === 0
      ? h("div", { class: "banner green" }, h("strong", {}, `All ${r.pay} payments match their approvals`), `${money(r.payTotal)} can go to the bank.`)
      : h("div", { class: "banner red", role: "alert" }, h("strong", {}, `Hold ${r.hold} of ${r.pay + r.hold} payments`), `${money(r.holdTotal)} does not match what was approved. Take these lines out before the file goes to the bank.`);
    const table = h("table", { class: "pf" }, h("thead", {}, h("tr", {}, h("th", {}, "Line"), h("th", {}, "Request"), h("th", {}, "Result"), h("th", {}, "Why"))),
      h("tbody", {}, ...r.rows.map((x) => h("tr", {}, h("td", {}, String(x.line)), h("td", {}, x.key || "-"), h("td", {}, h("span", { class: x.pay ? "lozenge green" : "lozenge red" }, x.pay ? "Pay" : "Hold")), h("td", {}, x.reason)))));
    out.replaceChildren(summary, table);
  } }, "Check payment file");
  box.append(h("h2", {}, "Check a payment file before it goes to the bank"),
    h("p", { class: "muted" }, "Paste the payment file, one line per payment: request key, amount, account number. Each line is cleared only if the request is approved, the approval still matches what the approver saw, and the line pays that exact amount to that exact account. Nothing is saved, and account numbers are not kept."),
    h("label", { for: "pf-text" }, "Payment file"), input, h("div", { class: "actions" }, run), out);
}

let projectNote = "";
async function renderProjectSection() {
  let o;
  try { o = await invoke("saa.configOptions"); } catch { return; }
  if (o.forbidden) return;
  const box = h("div", { id: "project" });
  root.append(box);
  const current = o.current ? h("p", { class: "muted" }, `Tracking project ${o.current.projectKey}.`) : h("p", { class: "muted" }, "No project is tracked yet.");
  if (!o.ok) { box.append(h("h2", {}, "Use an existing project"), errorBox(o.message || "Could not load your projects.")); return; }
  const options = (list, none) => [h("option", { value: "" }, none), ...list.map((x) => h("option", { value: x.value }, x.label))];
  const project = h("select", { id: "proj", "aria-label": "Project" }, options(o.projects.map((p) => ({ value: p.key, label: `${p.name} (${p.key})` })), "Choose a project"));
  const picks = {};
  const rows = [["amount", "Amount field", "number"], ["vendor", "Vendor field", "text"], ["cost", "Cost centre field", "text"], ["approver", "Approver field", "user"]].map(([k, label, kind]) => {
    const sel = h("select", { id: `f-${k}`, "aria-label": label }, options(o.fields.filter((f) => f.kind === kind).map((f) => ({ value: f.id, label: f.name })), "Choose a field"));
    picks[k] = sel;
    return h("div", {}, h("label", { for: `f-${k}` }, label), sel);
  });
  if (o.current) {
    project.value = o.current.projectKey;
    for (const [k, sel] of Object.entries(picks)) sel.value = (o.current.fields || {})[k] || "";
  }
  const msg = h("p", { class: "muted", role: "status" }, projectNote);
  const save = h("button", { class: "primary", onclick: async () => {
    save.disabled = true; msg.textContent = "Saving...";
    try {
      const r = await invoke("saa.configure", { projectKey: project.value, fields: Object.fromEntries(Object.entries(picks).map(([k, el]) => [k, el.value])) });
      projectNote = r.message;
      if (r.ok) { await renderAdmin(); return; }
      msg.textContent = r.message;
    } catch { msg.textContent = "Could not save. Try again."; }
    save.disabled = false;
  } }, "Save project");
  box.append(h("h2", {}, "Use an existing project"), current,
    h("p", { class: "muted" }, "Pick a service project and the four fields that hold the amount, vendor, cost centre and approver. Nothing in the project is changed or deleted. Vendors come from the app's own list."),
    h("p", { class: "muted" }, "The project's workflow needs an approval step on a status named \"Waiting for approval\", a status named \"Ready to pay\", and a transition from \"Ready to pay\" back to approval named \"Void approval\". To lock payment, add the \"Signed As Seen paid gate\" validator to the step that marks a request paid. The demo project is set up this way."),
    h("label", { for: "proj" }, "Project"), project, ...rows, h("div", { class: "actions" }, save), msg);
  if (o.current && o.current.custom) {
    const vbox = h("div", { id: "admin-vendors" });
    root.append(vbox);
    await renderVendors(vbox, true);
  }
}

async function renderAdminMain() {
  mount(h("h1", {}, "Signed As Seen"), skeleton());
  let s;
  try { s = await invoke("saa.seed.status"); } catch { mount(h("h1", {}, "Signed As Seen"), errorBox("Could not reach the app.", renderAdmin)); return false; }
  if (s.forbidden) { mount(h("h1", {}, "Signed As Seen"), h("p", { class: "muted" }, "Only a Jira site admin can set up the demo site.")); return false; }
  const head = [h("h1", {}, "Signed As Seen"), h("p", { class: "muted sub" }, "Your approval only counts for what you saw. If the amount or the vendor's bank account changes, the approval is voided and comes back to you, and Mark paid is refused until it does.")];
  if (s.state === "done") {
    mount(head, h("div", { class: "banner green" }, h("strong", {}, "Demo site is ready"), s.vendorMode === "local" ? "Five purchase requests, and a vendor list on the request page (this site does not allow the Assets API)." : "Five purchase requests and a vendor list in Assets, Jira's asset database."),
      h("div", { class: "actions" }, h("button", { class: "primary", id: "open", onclick: () => router.navigate({ target: "module", moduleKey: "saa-page" }) }, "Open request #1")),
      h("details", { class: "more" }, h("summary", {}, "More"), h("p", {}, h("button", { class: "link", onclick: reset }, "Reset demo data"))));
    return true;
  }
  if (s.state === "failed") {
    mount(head, h("div", { class: "banner red", role: "alert" }, h("strong", {}, "Setup did not finish"), s.error || "A step failed."), h("div", { class: "actions" }, h("button", { class: "primary", onclick: runSeed }, "Resume setup")),
      h("details", { class: "more" }, h("summary", {}, "More"), h("p", {}, h("button", { class: "link", onclick: reset }, "Reset demo data"))));
    return true;
  }
  mount(head, h("h2", {}, "Set up demo site"),
    h("p", {}, "Creates a Finance Requests project with five purchase requests waiting for your approval, and a vendor list (in Assets when your site allows it). Takes about a minute."),
    h("div", { class: "actions" }, h("button", { class: "primary", id: "seed", onclick: runSeed }, "Set up demo site")));
  return true;
}

async function runSeed() {
  const bar = h("i", { style: "width:4%" });
  const label = h("p", { class: "muted" }, "Starting...");
  mount(h("h1", {}, "Signed As Seen"), h("h2", {}, "Setting up the demo site"), h("div", { class: "bar", role: "progressbar" }, bar), label);
  const names = { preflight: "Checking your site", project: "Creating the project", fields: "Adding request fields", screens: "Placing the fields", workflow: "Wiring approvals", assets: "Adding vendors to Assets", config: "Saving settings", requests: "Creating the five requests" };
  const order = ["preflight", "project", "fields", "screens", "workflow", "assets", "config", "requests", "gate"];
  // A brand new site can be slow to apply project and workflow changes, so a step that stops for a
  // technical reason is retried quietly a few times. Messages written for the person stop at once.
  let retries = 0;
  for (let i = 0; i < 24; i += 1) {
    let s;
    try { s = await invoke("saa.seed.step"); } catch {
      if (retries < 4) { retries += 1; label.textContent = "Still working. New sites can take a little longer..."; await new Promise((r) => setTimeout(r, 3000)); continue; }
      mount(h("h1", {}, "Signed As Seen"), errorBox("Lost connection. Your progress is saved.", renderAdmin)); return;
    }
    bar.style.width = `${Math.max(4, Math.round((s.done / s.total) * 100))}%`;
    if (s.state === "done") break;
    if (s.state === "failed") {
      if (retries < 4 && /^Setup stopped/u.test(s.error || "")) { retries += 1; label.textContent = "Still working. New sites can take a little longer..."; await new Promise((r) => setTimeout(r, 3000)); continue; }
      break;
    }
    const next = order[s.done];
    label.textContent = names[next] ? `${names[next]}...` : "Finishing...";
  }
  await renderAdmin();
}

async function reset() {
  mount(h("h1", {}, "Signed As Seen"), h("p", { class: "muted" }, "Resetting the demo data..."));
  try { await invoke("saa.seed.reset"); } catch { /* reported by status below */ }
  await renderAdmin();
}

// ---------------------------------------------------------------- boot
(async () => {
  try { await view.theme.enable(); } catch { /* light fallback */ }
  let kind = "";
  try { const ctx = await view.getContext(); kind = ctx.moduleKey || ""; } catch { /* below */ }
  if (kind.endsWith("-context") || kind.includes("admin")) document.body.classList.add("in-panel");
  if (kind.includes("admin")) await renderAdmin();
  else { mode = kind.includes("page") ? "page" : "issue"; await loadPacket(); }
})();
