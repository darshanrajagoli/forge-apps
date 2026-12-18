/* eslint-disable */
// @ts-nocheck
/* eslint-disable */
import { call } from "./api";
import { badge, chip, fill, h } from "./dom";

const SRC: Record<string, string> = { rules: "keyword screen", mcp_client: "the engineer's coding assistant", rovo_agent: "Rovo agent", seed_fixture: "sample data" };

export async function openDrawer(key: string, refresh: () => void): Promise<void> {
  const prev = document.getElementById("ltf-drawer");
  const opener = (prev as any)?._opener ?? (document.activeElement as HTMLElement | null);
  (prev as any)?._cleanup?.();
  const box = h("section", { class: "drawer", id: "ltf-drawer", role: "dialog", "aria-modal": "true", "aria-label": `Decision for ${key}`, tabindex: "-1" }, h("p", { role: "status" }, "Loading..."));
  (box as any)._opener = opener;
  const cleanup = (): void => { box.remove(); scrim.remove(); document.documentElement.classList.remove("drawer-open"); document.removeEventListener("keydown", onKey); };
  const close = (): void => { cleanup(); opener?.focus?.(); };
  const onKey = (e: KeyboardEvent): void => { if (e.key === "Escape") close(); };
  const scrim = h("div", { class: "scrim", id: "ltf-scrim", onClick: close });
  (box as any)._cleanup = cleanup;
  document.addEventListener("keydown", onKey);
  document.body.append(scrim, box);
  document.documentElement.classList.add("drawer-open");
  box.focus();
  const closeBtn = (): HTMLElement => h("button", { onClick: close, "aria-label": "Close" }, "Close");
  const reload = (): Promise<void> => openDrawer(key, refresh);
  const act = async (name: string, payload: Record<string, unknown>, note?: HTMLElement): Promise<void> => {
    const r = await call(name, { key, ...payload });
    if (r.ok === false) { (note ?? box.querySelector("[data-note]"))?.replaceChildren(r.message); return; }
    await reload(); refresh();
  };
  const r = await call("epic.get", { key });
  if (r.ok === false) { box.replaceChildren(h("div", { class: "row spread drawer-head" }, h("h2", {}, key), closeBtn()), h("div", { class: "banner bad", role: "alert" }, r.message)); return; }
  if (r.none) {
    box.replaceChildren(h("div", { class: "row spread drawer-head" }, h("h2", {}, `${key}: ${r.summary}`), closeBtn()), h("p", {}, "This change has not been checked yet."), h("button", { class: "primary", onClick: () => act("epic.reassess", {}) }, "Check this change"));
    return;
  }
  const d = r.detail;
  const canAct = d.approver && d.status !== "approved";
  const nodes = d.nodes.map((n: any) => {
    const eff = n.final ?? n.effective ?? n.proposed;
    const who = n.final !== undefined ? (n.finalSource === "ra_override" ? `overridden by ${n.decidedBy}` : `accepted by ${n.decidedBy}`) : n.source ? `suggested by the ${SRC[n.source] ?? n.source}` : "";
    const cites = (n.citations ?? []).map((c: any) => h("blockquote", {}, `“${c.quote}”`, h("div", { class: "muted" }, `${c.key} `, c.verified ? h("span", { class: "ok" }, "✓ checked against the source text") : h("span", { class: "bad" }, "✗ not found in the source text"))));
    const controls = n.node !== "SV" && canAct && n.reached && !n.derived ? h("div", { class: "row" },
      n.final === undefined && (n.proposed === "YES" || n.proposed === "NO") ? h("button", { onClick: () => act("epic.accept", { node: n.node }) }, "Accept") : null,
      overrideControl(n.node, (value, reason) => act("epic.override", { node: n.node, value, reason }))) : null;
    const sv = n.node === "SV" && n.reached ? svBlock(d, canAct, (p) => act("epic.attest", p)) : null;
    return h("div", { class: `q ${n.reached ? "" : "unreached"}` },
      h("h3", {}, n.node === "SV" ? "FDA's extra checks" : n.text),
      n.node === "SV" ? null : h("div", { class: "row" }, h("span", { class: `badge ${eff === "YES" ? "blue" : "grey"}` }, eff ?? "Not reached"), h("span", { class: "muted" }, who), n.ref ? h("span", { class: "muted" }, `(${n.ref})`) : null),
      n.rationale && n.node !== "SV" ? h("div", { class: "muted" }, n.rationale) : null, ...cites, n.overrideReason ? h("div", { class: "muted" }, `Reason: ${n.overrideReason}`) : null, controls, sv);
  });
  const clearance = h("input", { type: "text", "aria-label": "FDA clearance number", placeholder: "FDA clearance number (if one exists)", value: d.clearanceRef ?? "" }) as HTMLInputElement;
  fill(box,
    h("div", { class: "row spread drawer-head" }, h("h2", {}, `${key}: ${d.summary}`), closeBtn()),
    h("div", { class: "row" }, badge(d.outcome, d.outsidePccp, d.stale), chip(d.chip, d.approvedBy), h("span", { class: "muted" }, `Revision ${d.rev}. Checked with FDA's own questions. Encoding not yet expert-reviewed.`)),
    d.stale ? h("div", { class: "banner bad", role: "alert" }, "This change was edited after it was checked. Press Re-assess to walk FDA's questions again.") : null,
    d.outsidePccp ? h("div", { class: "banner bad" }, "Outside the change plan FDA already agreed to, so it likely needs a 510(k).") : null,
    d.obligations.length ? h("div", { class: "banner info" }, h("strong", {}, "The agreed change plan still requires: "), d.obligations.join("; ")) : null,
    ...nodes,
    h("div", { class: "row" },
      h("button", { onClick: async (e: any) => { const b = e.currentTarget; b.disabled = true; b.textContent = "Checking, about 10 seconds..."; await act("epic.reassess", {}); } }, "Re-assess"),
      canAct ? h("button", { onClick: () => act("epic.acceptAll", {}) }, "Accept all clear answers") : null,
      canAct && d.outcome === "NEEDS_510K" ? clearance : null,
      canAct ? h("button", { class: "primary", onClick: () => act("epic.record", { clearanceRef: clearance.value }) }, "Record decision") : null,
      d.approver ? null : h("span", { class: "muted" }, "Only the regulatory lead can record decisions.")),
    h("p", { "data-note": "1", class: "bad", role: "alert" }),
    d.audit.length ? h("details", {}, h("summary", {}, "History"), h("ul", {}, ...d.audit.map((a: any) => h("li", {}, `${a.at.slice(0, 16).replace("T", " ")}, ${a.by}: ${a.event}`)))) : null);
}

function overrideControl(node: string, submit: (value: string, reason: string) => void): HTMLElement {
  const wrap = h("span", {});
  const open = h("button", { onClick: () => {
    const sel = h("select", { "aria-label": "New answer" }, h("option", { value: "YES" }, "YES"), h("option", { value: "NO" }, "NO")) as HTMLSelectElement;
    const why = h("input", { type: "text", "aria-label": "Reason (at least 10 characters)", placeholder: "Reason (10+ characters)", size: 28 }) as HTMLInputElement;
    wrap.replaceChildren(sel, why, h("button", { onClick: () => submit(sel.value, why.value) }, "Save override"));
  } }, "Override");
  wrap.append(open);
  return wrap;
}

function svBlock(d: any, canAct: boolean, submit: (p: Record<string, unknown>) => void): HTMLElement {
  if (d.svAttested) return h("p", { class: "ok" }, `Attested by ${d.nodes.find((n: any) => n.node === "SV")?.decidedBy ?? "the regulatory lead"}.`);
  const boxes = d.attestItems.map((t: string, i: number) => h("label", { class: "row" }, h("input", { type: "checkbox", id: `sv${i}`, "data-item": t, disabled: !canAct }), t));
  const reason = h("input", { type: "text", "aria-label": "Reason you cannot attest", placeholder: "Reason (10+ characters)", disabled: !canAct }) as HTMLInputElement;
  return h("div", {}, h("p", { class: "muted" }, "Only the regulatory lead can attest these. Suggestions can never do it."), ...boxes,
    canAct ? h("div", { class: "row" },
      h("button", { class: "primary", onClick: () => submit({ ticked: boxes.map((b: HTMLElement) => b.querySelector("input")).filter((i: any) => i.checked).map((i: any) => i.dataset.item) }) }, "Attest"),
      reason, h("button", { class: "danger", onClick: () => submit({ cannot: reason.value }) }, "Cannot attest")) : null);
}
