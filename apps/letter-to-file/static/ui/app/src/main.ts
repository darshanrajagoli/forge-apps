/* eslint-disable */
// @ts-nocheck
/* eslint-disable */
import { router, view } from "@forge/bridge";
import "./style.css";
import { call } from "./api";
import { footer, h, mount } from "./dom";
import { showRelease } from "./release";
import { showPanel } from "./panel";
import { seedCard } from "./seedcard";

/** Open the sample project page of this app (app and environment ids come from the extension id). */
function openProject(ctx: any): void {
  const parts = String(ctx?.localId ?? "").split("/");
  const appId = parts[parts.length - 4] ?? "";
  const envId = parts[parts.length - 3] ?? "";
  router.navigate(`/jira/software/projects/GLUCO/apps/${appId}/${envId}`);
}

function moreCard(): HTMLElement {
  const note = h("p", { class: "muted", role: "status", "aria-live": "polite" });
  const btn = h("button", { onClick: async () => {
    btn.disabled = true; note.textContent = "Resetting the sample release, about 20 seconds...";
    const r = await call("seed.reset");
    btn.disabled = false;
    note.textContent = r.ok === false ? `Could not reset: ${r.message ?? "try again"}` : "Done. Release 4.2 is back to its starting state.";
  } }, "Reset demo");
  return h("details", {}, h("summary", {}, "More"), h("p", {}, "Put the sample release back to its starting state so you can run the walkthrough again."), btn, note);
}

async function boot(): Promise<void> {
  try { await view.theme.enable(); } catch {}
  const ctx: any = await view.getContext();
  const type: string = ctx?.extension?.type ?? "";
  if (type === "jira:issuePanel") return showPanel(ctx.extension.issue?.key ?? "");
  if (type === "jira:adminPage") {
    const me = await call("app.me");
    return mount(h("h1", { class: "sr-only" }, "Letter to File"), h("p", {}, "Set up the sample release for GlucoGuide, a fictional insulin-dosing app."), seedCard(() => openProject(ctx), undefined, me.seeded === true), me.me?.approver ? h("p", { class: "muted" }, "You can record decisions as the regulatory lead.") : null, me.seeded === true && me.me?.approver ? moreCard() : null, footer());
  }
  await showRelease();
}
boot().catch(() => mount(h("div", { class: "banner bad", role: "alert" }, "Letter to File could not start. Reload the page.")));
