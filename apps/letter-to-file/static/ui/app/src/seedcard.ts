/* eslint-disable */
// @ts-nocheck
/* eslint-disable */
import { call } from "./api";
import { h } from "./dom";

/** One-click Seed card. Done state has exactly one primary button that opens the value screen. */
export function seedCard(onOpen: () => void, progress?: { done: string[]; total: number }, seeded = false): HTMLElement {
  const box = h("div", { class: "card", role: "region", "aria-label": "Sample release" });
  const status = h("p", { class: "muted", role: "status", "aria-live": "polite" });
  const bar = h("div", { class: "progress" }, h("div", { style: `width:${Math.round(((progress?.done.length ?? 0) / (progress?.total ?? 11)) * 100)}%` }));
  const start = h("button", { class: "primary" }, "Seed demo");
  const render = (state: "idle" | "running" | "done" | "error", msg = "", pct = 0): void => {
    status.textContent = msg;
    (bar.firstChild as HTMLElement).setAttribute("style", `width:${pct}%`);
    bar.hidden = state !== "running";
    start.hidden = state === "done" || state === "running";
    start.textContent = state === "error" ? "Try again" : "Seed demo";
    open.hidden = state !== "done";
  };
  const open = h("button", { class: "primary", onClick: onOpen }, "Open release 4.2");
  open.hidden = true;
  start.addEventListener("click", async () => {
    render("running", "Setting up the GlucoGuide sample release. This takes about a minute.", 4);
    let quietRetries = 0;
    for (let i = 0; i < 16; i++) {
      const r = await call("seed.run");
      // A step can hit Forge's 25 s function limit on a cold start. Each step resumes where it stopped, so retry quietly first.
      if ((r.error || r.ok === false) && r.code === "OFFLINE" && quietRetries < 3) { quietRetries++; continue; }
      if (typeof r.error === "string" && r.error.startsWith("Letter to File needs Jira")) { render("error", r.error); return; }
      if (r.error || r.ok === false) { render("error", `Something stopped the setup: ${String(r.error ?? r.message).replace(/\.+$/, "")}. Press Try again to continue where it stopped.`); return; }
      render("running", `Setting up the sample release... step ${r.done.length} of ${r.total}`, Math.round((r.done.length / r.total) * 100));
      if (r.finished) { render("done", "Ready. Release 4.2 has six changes, each with a decision badge."); return; }
    }
    render("error", "Setup is taking longer than expected. Press Try again to continue.");
  });
  box.append(h("h2", {}, "See it on a sample release"), h("p", {}, "Release 4.2 of GlucoGuide, a fictional insulin-dosing app, has six changes. Setting it up creates them in this site with sample data, then shows which ones need FDA review."), start, bar, status, open);
  if (seeded) render("done", "Ready. Release 4.2 has six changes, each with a decision badge."); else render("idle");
  return box;
}
