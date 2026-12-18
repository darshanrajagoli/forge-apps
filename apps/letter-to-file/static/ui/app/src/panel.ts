/* eslint-disable */
// @ts-nocheck
/* eslint-disable */
import { call } from "./api";
import { badge, chip, footer, h, mount } from "./dom";

export async function showPanel(key: string): Promise<void> {
  mount(h("p", { role: "status" }, "Loading..."));
  const r = await call("epic.get", { key });
  if (r.ok === false) return mount(h("div", { class: "banner bad", role: "alert" }, r.message), h("button", { onClick: () => showPanel(key) }, "Retry"));
  if (r.none) return mount(h("p", {}, "Decisions apply to the changes in a release. Open the Regulatory release view to see this one's decision."), footer());
  const d = r.detail;
  mount(h("div", { class: "row" }, badge(d.outcome, d.outsidePccp), chip(d.chip, d.approvedBy)),
    d.stale ? h("p", { class: "bad" }, "Edited after it was checked. Open the Regulatory release view and press Re-assess.") : null,
    h("p", { class: "muted" }, "Open the Regulatory release view in this project to see FDA's questions and the checked quotes."), footer());
}
