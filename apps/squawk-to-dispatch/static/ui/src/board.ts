import { call, chip, copyButton, DISCLAIMER, errorBox, h, savedName, saveName, type Reply } from "./dom.js";
import { seedCard } from "./seedcard.js";

let flash = "";
type Tile = Reply & { tail: string; limits: { mode: string }[]; status: "GREEN" | "AMBER" | "RED"; headline: string; flightLabel: string; deferrals: { hoursLeft: number; dueSoon: boolean; proposed: boolean }[]; repeat: { count: number }[]; night: boolean };

function countdown(t: Tile): string | null {
  if (t.status === "RED") return null;
  const live = t.deferrals.filter((d) => !d.proposed);
  if (live.length === 0) return null;
  const min = Math.min(...live.map((d) => d.hoursLeft));
  return min < 0 ? "Deadline passed" : min < 24 ? `${min} h left` : `${Math.floor(min / 24)} d left`;
}

function tile(t: Tile, onOpen: () => void): HTMLElement {
  const cd = countdown(t);
  const b = h("button", { class: `card tile ${t.status}`, type: "button", "aria-label": `${t.tail}, ${t.status.toLowerCase()}. ${t.headline}`, onclick: onOpen },
    h("div", { class: "row" }, h("strong", {}, t.tail), chip(t.status),
      t.limits.some((l) => l.mode === "night") ? h("span", { class: "chip plain" }, "Day only") : null,
      t.repeat.length > 0 ? h("span", { class: "chip plain" }, `Repeat defect (${t.repeat[0]?.count ?? 3} reports)`) : null),
    h("div", { class: "headline" }, t.headline), h("div", { class: "small sub" }, t.flightLabel + (t.night ? ", night" : "")),
    cd ? h("div", { class: "deadline" }, cd) : null);
  return b;
}

export async function renderBoard(root: HTMLElement): Promise<void> {
  let timer = 0;
  const load = async (): Promise<void> => {
    window.clearInterval(timer);
    const r = await call("board.get");
    root.replaceChildren();
    root.append(h("h1", { class: "sr-only" }, "Fleet Dispatch Board"));
    if (flash !== "") { root.append(h("p", { class: "card ok", role: "status" }, flash)); flash = ""; }
    root.append(h("p", { class: "sub" }, "A squawk is a pilot's defect report. A deferral is permission to fly with a broken item for a set number of days."));
    if (r.ok === false) { root.append(errorBox(r.message ?? "Could not load the board.", () => void load())); return; }
    if (r.seeded !== true) { root.append(seedCard({ seeded: false, onOpen: () => void load() })); root.append(h("p", { class: "disclaimer" }, DISCLAIMER)); return; }
    const tiles = r.statuses as Tile[];
    const drawer = h("div", { "aria-live": "polite" });
    const summary = h("p", {}, h("strong", {}, `${r.greens} green, ${r.ambers} amber, ${r.reds} red`), h("span", { class: "sub" }, " (times in Chicago operator time)"));
    const grid = h("div", { class: "grid", role: "list" });
    let only = false;
    const draw = (): void => {
      grid.replaceChildren(...tiles.filter((t) => !only || t.status !== "GREEN").map((t) => h("div", { role: "listitem" }, tile(t, () => void openDrawer(t.tail)))));
    };
    const filter = h("label", {}, h("input", { type: "checkbox", onchange: (e: Event) => { only = (e.target as HTMLInputElement).checked; draw(); } }), " Needs action only");
    const openDrawer = async (tail: string): Promise<void> => {
      drawer.replaceChildren(h("p", {}, "Loading..."));
      const d = await call("tail.get", { tail });
      drawer.replaceChildren(d.ok === false ? errorBox(d.message ?? "Could not load this plane.") : drawerFor(d, load));
      drawer.scrollIntoView?.({ block: "nearest" });
    };
    draw();
    root.append(summary, filter, grid, drawer, h("details", { class: "card" }, h("summary", {}, "Reset demo data"), seedCard({ seeded: true, onOpen: () => void load() })), h("p", { class: "disclaimer" }, DISCLAIMER));
    timer = window.setInterval(() => { void call("board.get").then((n) => { if (n.ok !== false && n.seeded === true) { tiles.splice(0, tiles.length, ...(n.statuses as Tile[])); draw(); } }); }, 10000);
  };
  await load();
}

/** HH:MM of the next run in Chicago operator time, so the time box shows the planned run. */
function chicagoTime(at: number | null): string {
  if (at === null) return "";
  const p = new Intl.DateTimeFormat("en-GB", { timeZone: "America/Chicago", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(at);
  const get = (t: string): string => p.find((x) => x.type === t)?.value ?? "";
  return `${get("hour")}:${get("minute")}`;
}

function drawerFor(d: Reply, reload: () => Promise<void>): HTMLElement {
  const s = d.status as unknown as { tail: string; status: "GREEN" | "AMBER" | "RED"; headline: string; flightLabel: string; reasons: { text: string }[]; notes: string[]; deferrals: { itemId: string; title: string; category: string; expiresLabel: string; issueKey: string; proposed: boolean }[] };
  const a = d.aircraft as { nextFlightAt: number | null; night: boolean; ifr: boolean };
  const box = h("section", { class: "card", "aria-label": `Details for ${s.tail}` });
  box.append(h("h2", {}, `${s.tail}  `, chip(s.status)), h("p", {}, s.headline));
  if (s.reasons.length > 0) box.append(h("ul", {}, ...s.reasons.map((r) => h("li", { class: "err" }, r.text))));
  const lim = (s as unknown as { limits: { text: string }[] }).limits;
  if (lim.length > 0) box.append(h("ul", {}, ...lim.map((l) => h("li", { class: "err" }, l.text))));
  if (s.notes.length > 0) box.append(h("ul", {}, ...s.notes.map((n) => h("li", {}, n))));
  box.append(h("h3", {}, "Deferrals"));
  box.append(s.deferrals.length === 0 ? h("p", { class: "sub" }, "None open.") : h("ul", {}, ...s.deferrals.map((x) => h("li", {}, `${x.itemId} ${x.title} (Cat ${x.category}) from ${x.issueKey}, deadline ${x.expiresLabel}${x.proposed ? " [pending a person]" : ""}`))));
  const msg = h("p", { role: "status" });
  const timeIn = h("input", { type: "time", id: "ft", value: chicagoTime(a.nextFlightAt), "aria-label": "Next flight time" });
  const night = h("input", { type: "checkbox", checked: a.night });
  const ifr = h("input", { type: "checkbox", checked: a.ifr });
  const nameIn = h("input", { type: "text", placeholder: "Your name", value: savedName(), "aria-label": "Your name" });
  box.append(h("h3", {}, "Next flight"), h("p", { class: "sub small" }, `${s.flightLabel}. Set the local time of the next run.`));
  box.append(h("div", { class: "row" }, timeIn, h("label", {}, night, " Night"), h("label", {}, ifr, " IFR"), nameIn,
    h("button", { onclick: async () => { saveName(nameIn.value); const r = await call("flight.set", { tail: s.tail, time: timeIn.value, night: night.checked, ifr: ifr.checked, by: nameIn.value }); if (r.ok) await reload(); else msg.textContent = r.message ?? "Failed"; } }, "Save flight")));
  const greens = d.greens as { tail: string; flightLabel: string }[];
  if (a.nextFlightAt !== null) {
    const sel = h("select", { "aria-label": "Put this run on" }, ...greens.map((g) => h("option", { value: g.tail }, `${g.tail} (green, ${g.flightLabel})`)));
    box.append(h("h3", {}, "Swap this run with a green plane"), greens.length === 0 ? h("p", { class: "sub" }, "No green plane is free.") : h("div", { class: "row" }, sel,
      h("button", { class: s.status === "RED" ? "primary" : "", onclick: async () => { saveName(nameIn.value); const r = await call("flight.move", { from: s.tail, to: sel.value, by: nameIn.value }); if (r.ok) { flash = String(r.message ?? ""); await reload(); } else msg.textContent = r.message ?? "Failed"; } }, "Move the run")),
      h("p", { class: "small sub" }, "The two planes swap runs. The decision is yours; the board only shows which planes are green."));
  }
  box.append(msg);
  const pl = d.placards as { text: string; issueKey: string }[];
  if (pl.length > 0) { box.append(h("h3", {}, "Tech-log label drafts")); for (const p of pl) box.append(h("pre", {}, p.text), copyButton(p.text)); }
  const tl = d.timeline as { when: string; by: string; text: string }[];
  box.append(h("h3", {}, "Timeline"), tl.length === 0 ? h("p", { class: "sub" }, "No history yet.") : h("ul", {}, ...tl.map((r) => h("li", {}, `${r.when} ${r.by}: ${r.text}`))));
  return box;
}
