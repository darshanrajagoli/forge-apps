import { router } from "@forge/bridge";
import { call, DISCLAIMER, h } from "./dom.js";
import { seedCard } from "./seedcard.js";

export async function renderAdmin(root: HTMLElement): Promise<void> {
  const s = await call("seed.status");
  root.replaceChildren(h("h1", { class: "sr-only" }, "Squawk to Dispatch"),
    h("p", { class: "sub" }, "Load the sample airline, then open the Fleet board."),
    seedCard({ seeded: s.seeded === true, onOpen: () => { void router.navigate({ target: "module", moduleKey: "fleet-board" }); } }),
    h("p", { class: "disclaimer" }, DISCLAIMER));
}
