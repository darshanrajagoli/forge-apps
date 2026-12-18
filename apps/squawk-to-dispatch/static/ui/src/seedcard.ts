import { call, h, DISCLAIMER } from "./dom.js";

/** One-click seed. The Done state has exactly one primary button: Open Fleet board. */
export function seedCard(opts: { seeded: boolean; onOpen: () => void; onSeeded?: () => void }): HTMLElement {
  const box = h("section", { class: "card brand", "aria-labelledby": "seed-h" });
  let doneText = "Sample planes are loaded.";
  const render = (state: "idle" | "busy" | "done" | "error", msg = ""): void => {
    box.replaceChildren();
    if (state === "done") {
      box.append(h("h2", { id: "seed-h" }, "Demo data is ready"), h("p", {}, doneText),
        h("button", { class: "primary", onclick: opts.onOpen }, "Open Fleet board"));
      return;
    }
    box.append(h("h2", { id: "seed-h" }, opts.seeded ? "Reset the demo data" : "Seed demo data"),
      h("p", {}, opts.seeded ? "Loads the sample planes again with fresh dates. Your own squawk decisions are cleared." : "Loads a sample cargo airline: eight planes, an approved list of 34 items and 15 past squawks. Takes a few seconds."));
    const btn = h("button", { class: opts.seeded ? "" : "primary", disabled: state === "busy", onclick: async () => {
      render("busy");
      const r = await call("seed.run");
      if (r.ok) { doneText = `${r.planes} sample planes are loaded: ${r.greens} green, ${r.ambers} amber${r.reds > 0 ? `, ${r.reds} red` : ""}.`; opts.onSeeded?.(); render("done"); } else render("error", r.message ?? "Seeding failed.");
    } }, state === "busy" ? "Seeding..." : opts.seeded ? "Reset demo data" : "Seed demo data");
    box.append(btn);
    if (state === "error") box.append(h("p", { class: "err", role: "alert" }, msg), h("p", { class: "small sub" }, "Press the button to try again; it is safe to repeat."));
    box.append(h("p", { class: "disclaimer" }, DISCLAIMER));
  };
  render("idle");
  return box;
}
