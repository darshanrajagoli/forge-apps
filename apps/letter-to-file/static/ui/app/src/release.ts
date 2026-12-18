/* eslint-disable */
// @ts-nocheck
/* eslint-disable */
import { call } from "./api";
import { badge, chip, footer, h, mount } from "./dom";
import { openDrawer } from "./drawer";
import { seedCard } from "./seedcard";

let version = "4.2";
let message: { kind: string; text: string } | undefined;

export async function showRelease(): Promise<void> {
  mount(h("p", { role: "status" }, "Loading release..."));
  const r = await call("release.get", { version });
  if (r.ok === false) return mount(h("div", { class: "banner bad", role: "alert" }, r.message), h("button", { onClick: showRelease }, "Retry"), footer());
  if (!r.seeded) {
    return mount(h("h1", { class: "sr-only" }, "Regulatory release view"), h("p", { class: "muted" }, "For every change in a release, see which ones need FDA review. A release can't ship until the regulatory lead decides."), seedCard(showRelease, r.seed), footer());
  }
  const blocked = r.gate.blocking as { key: string; reason: string }[];
  const names: Record<string, string> = Object.fromEntries(r.cards.map((c: any) => [c.key, c.summary]));
  const ok = r.gate.ok;
  const banner = h("div", { class: `banner ${ok ? "good" : "bad"}`, role: "status" },
    h("strong", {}, ok ? `Release ${version} is ready to ship.` : `Release ${version} can't ship yet: ${blocked.length} change${blocked.length === 1 ? " is" : "s are"} waiting for a decision.`),
    ok ? null : h("ul", {}, ...blocked.map((b: any) => h("li", {}, `${b.key}: ${names[b.key] ?? ""} `, h("span", { class: "muted" }, reasonText(b.reason))))));
  const cards = r.cards.map((c: any) => {
    const waiting = blocked.some((b) => b.key === c.key);
    return h("div", { class: "card" },
      h("div", { class: "row spread" }, h("strong", {}, c.key), chip(c.chip, c.approvedBy)),
      h("div", {}, c.summary),
      h("div", {}, badge(c.outcome, c.outsidePccp, c.chip === "stale")),
      h("div", { class: "row" },
        h("button", { onClick: () => openDrawer(c.key, showRelease) }, "Open"),
        waiting && r.me.approver && version !== "4.3" ? h("button", { onClick: async () => { await call("epic.move", { key: c.key, version: "4.3" }); message = { kind: "info", text: `${c.key} moved to 4.3.` }; showRelease(); } }, "Move to 4.3") : null));
  });
  const select = h("select", { "aria-label": "Release version", onChange: (e: any) => { version = e.target.value; message = undefined; showRelease(); } }, ...(r.versions as string[]).map((v) => h("option", { value: v, ...(v === version ? { selected: true } : {}) }, `Release ${v}`)));
  mount(
    h("h1", { class: "sr-only" }, "Regulatory release view"), h("div", { class: "row spread" }, h("span", { class: "muted" }, `${r.device.name} · ${r.device.kNumber} (fictional)`)),
    h("div", { class: "row" }, select,
      h("button", { onClick: showRelease }, "Check for changes"),
      h("button", { class: ok ? "primary" : "", onClick: async () => { const s = await call("release.ship", { version }); message = { kind: s.ok ? "good" : "bad", text: s.message }; showRelease(); } }, `Ship release ${version}`)),
    banner,
    message ? h("div", { class: `banner ${message.kind}`, role: "alert" }, message.text) : null,
    h("div", { class: "cards" }, ...cards),
    h("p", { class: "muted" }, "510(k): a new FDA submission and review. Letter to file: a memo in the company's records saying no new submission is needed."),
    footer());
}
const reasonText = (r: string): string => ({ NO_ASSESSMENT: "not checked yet", AWAITING_RA: "waiting for the regulatory lead", STALE: "changed since it was checked", NEEDS_510K: "needs FDA review and no clearance number recorded" } as Record<string, string>)[r] ?? r;
