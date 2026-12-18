import { rovo, router } from "@forge/bridge";
import { call, chip, copyButton, DISCLAIMER, errorBox, h, savedName, saveName, type Reply } from "./dom.js";

interface Card { preview: { status: "GREEN" | "AMBER" | "RED"; headline: string } | null; interval: number | null; itemId: string; title: string; category: string; quote: string; why: string; expiresLabel: string; oProc: string; positionNote: string; inopCount: number; installed: number }

export async function renderPanel(root: HTMLElement, issueKey: string): Promise<void> {
  const load = async (tail = ""): Promise<void> => {
    root.replaceChildren(h("p", {}, "Matching..."));
    const r = await call("squawk.get", { issueKey, tail });
    root.replaceChildren();
    if (r.ok === false && r.code === "NOT_SEEDED") {
      root.append(h("div", { class: "card" }, h("p", {}, "The demo fleet is not loaded yet."), h("button", { class: "primary", onclick: () => void router.navigate({ target: "module", moduleKey: "fleet-board" }) }, "Open Fleet board")), disclaimer());
      return;
    }
    if (r.ok === false) { root.append(errorBox(r.message ?? "Could not load.", () => void load()), disclaimer()); return; }
    if (r.notSquawk === true) {
      const sel = h("select", { "aria-label": "Plane" }, ...(r.fleet as string[]).map((t) => h("option", { value: t }, t)));
      root.append(h("p", {}, r.summary ? "No plane number found in this issue." : "Not a squawk."), h("p", { class: "sub" }, "Pick the plane to treat this issue as a squawk."), h("div", { class: "row" }, sel, h("button", { class: "primary", onclick: () => void load(sel.value) }, "Use this plane")), disclaimer());
      return;
    }
    root.append(body(r, issueKey, load), disclaimer());
  };
  if (issueKey === "") { root.append(h("p", {}, "Open this panel from an issue.")); return; }
  await load();
}

const disclaimer = (): HTMLElement => h("p", { class: "disclaimer" }, DISCLAIMER);

function body(r: Reply, issueKey: string, reload: (tail?: string) => Promise<void>): HTMLElement {
  const box = h("div");
  const st = r.tailStatus as { status: "GREEN" | "AMBER" | "RED"; headline: string; tail: string } | null;
  box.append(h("h2", {}, String(r.text).toUpperCase().includes(String(r.tail).toUpperCase()) ? `"${r.text}"` : `${r.tail}: "${r.text}"`), h("p", { class: "sub small" }, `Found ${r.foundLabel} (Chicago time)`));
  if (st !== null) box.append(h("p", {}, chip(st.status), " ", st.headline));
  const msg = h("p", { role: "alert", class: "err" });
  const fleet = r.fleet as string[];
  const nameIn = h("input", { type: "text", value: savedName(), placeholder: "Your name", id: "who", "aria-label": "Your name" });
  const cert = h("input", { type: "checkbox", id: "cert" });
  const decided = r.state !== "AWAITING_CONTROLLER";
  if (!decided) {
    const planeSel = h("select", { "aria-label": "Change plane" }, ...fleet.map((t) => h("option", { value: t, selected: t === r.tail }, t)));
    box.append(h("div", { class: "row small" }, h("span", { class: "sub" }, "Wrong plane?"), planeSel, h("button", { onclick: () => void reload(planeSel.value) }, "Change plane")));
  }
  const act = async (name: string, extra: Record<string, unknown> = {}): Promise<void> => {
    saveName(nameIn.value);
    const res = await call(name, { issueKey, by: nameIn.value, certificated: cert.checked, ...extra });
    if (res.ok || res.code === "NOT_A_SQUAWK") await reload(); else msg.textContent = res.message ?? "Failed.";
  };
  const deferrals = r.deferrals as { id: number; itemId: string; title: string; category: string; inopCount: number; state: string; expiresLabel: string; placard: string }[];
  const cardFor = (c: Card, label: string): HTMLElement => {
    const cnt = h("input", { type: "number", min: 1, max: c.installed, value: c.inopCount, "aria-label": "How many inoperative" });
    const pos = h("input", { type: "text", value: c.positionNote, placeholder: "Position, e.g. left", "aria-label": "Position" });
    return h("div", { class: "card" }, h("h3", {}, `${c.title} (${c.itemId}) `, h("span", { class: "chip plain" }, `Fix within ${c.interval ?? "?"} days`), label ? h("span", { class: "chip plain" }, label) : null),
      h("p", { class: "small sub" }, `"${c.quote}"${c.why ? ` - ${c.why}` : ""}`),
      h("p", {}, "If deferred: ", c.preview === null ? "" : chip(c.preview.status), c.preview === null ? ` Fix within ${c.interval ?? "?"} days, by ${c.expiresLabel}.` : ` ${c.preview.headline}`), h("p", { class: "small" }, c.oProc),
      h("div", { class: "row" }, h("label", {}, "How many inop ", cnt), pos, h("button", { class: "primary", onclick: () => void act("squawk.confirm", { itemId: c.itemId, inopCount: Number(cnt.value), positionNote: pos.value }) }, "Defer")));
  };
  if (!decided) {
    box.append(h("div", { class: "card" }, h("div", { class: "row" }, h("label", { for: "who" }, "Your name"), nameIn), h("label", {}, cert, " I am the certificated person responsible for this decision.")));
    const agent = r.agent as { notDeferrable: boolean; reason: string; candidates: Card[] } | null;
    if (agent !== null) { box.append(h("h3", {}, "Rovo suggestion"), agent.notDeferrable ? h("p", {}, `Rovo found no item that fits: ${agent.reason}`) : h("span"), ...agent.candidates.map((c) => cardFor(c, "Rovo"))); }
    const cands = r.candidates as Card[];
    box.append(h("h3", {}, "Matching approved-list items"));
    if (r.notDeferrable === true || cands.length === 0) box.append(h("p", {}, "No approved-list item found. Treat as not deferrable until a certificated person decides."));
    for (const c of cands) box.append(cardFor(c, ""));
    const q = h("input", { type: "search", placeholder: "Search approved list", "aria-label": "Search the approved list" });
    const results = h("div");
    box.append(h("div", { class: "row" }, q, h("button", { onclick: async () => { const s = await call("mel.search", { issueKey, query: q.value }); results.replaceChildren(...(s.ok ? (s.items as Card[]).map((c) => cardFor(c, "")) : [h("p", { class: "err" }, s.message ?? "Search failed")])); } }, "Search")), results);
    box.append(h("div", { class: "row" }, h("button", { onclick: () => void act("squawk.ground") }, "None fits, ground the plane")));
  }
  if (deferrals.length > 0) {
    box.append(h("h3", {}, "Deferrals for this squawk"));
    for (const d of deferrals) {
      box.append(h("div", { class: "card" }, h("p", {}, `${d.itemId} ${d.title} (Cat ${d.category}) x${d.inopCount}, fix by ${d.expiresLabel}${d.state === "PROPOSED" ? " [proposed by Rovo, waiting for a person]" : ""}`),
        d.state === "PROPOSED" ? h("button", { class: "primary", onclick: () => void act("squawk.finalise", { deferralId: d.id }) }, "Confirm this deferral") : h("div", {}, h("pre", {}, d.placard), copyButton(d.placard))));
    }
  }
  if (r.state === "DEFERRED" || r.state === "GROUNDED") {
    box.append(h("h3", {}, "Fixed?"), h("div", { class: "row" }, h("label", { for: "who" }, "Your name"), decided ? nameIn : null, h("button", { onclick: () => void act("squawk.signoff") }, "Sign off: fault is fixed")));
  }
  box.append(msg, askRovo(issueKey, r.tail as string));
  return box;
}

function askRovo(issueKey: string, tail: string): HTMLElement {
  const wrap = h("div", { class: "row" });
  void rovo.isEnabled().then((on) => {
    if (!on) return;
    wrap.append(h("button", { onclick: () => void rovo.open({ type: "forge", agentName: "Maintenance Controller", agentKey: "maintenance-controller", prompt: `Can ${tail} fly its next flight? (squawk ${issueKey})` }) }, "Ask Rovo"));
  }).catch(() => undefined);
  return wrap;
}
