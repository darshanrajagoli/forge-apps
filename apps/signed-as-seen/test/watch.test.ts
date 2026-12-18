import { describe, expect, it } from "vitest";
// @ts-expect-error plain JS module shared with the browser bundle
import { createWatcher } from "../static/ui/src/watch.js";

function rig(initial: { status: string; hash: string }, server: () => { status: string; hash: string }) {
  const doc = Object.assign(new EventTarget(), { visibilityState: "hidden" });
  let shown = initial;
  let reloads = 0;
  let clock = 0;
  const timers: (() => void)[] = [];
  const w = createWatcher({
    doc, now: () => clock, getShown: () => shown,
    invoke: async () => server(), reload: async () => { reloads += 1; shown = server(); },
    setTimer: (fn: () => void) => { timers.push(fn); return timers.length; }, clearTimer: () => undefined,
  });
  return { doc, w, tick: () => timers[timers.length - 1]?.(), reloads: () => reloads, advance: (ms: number) => { clock += ms; } };
}

describe("open packet watcher", () => {
  it("refreshes the moment the tab becomes visible again, even after a long hidden spell", async () => {
    let live = { status: "Ready to pay", hash: "a" };
    const r = rig({ status: "Ready to pay", hash: "a" }, () => live);
    r.w.start();
    r.advance(30 * 60 * 1000); // tab was hidden for 30 minutes; the idle window has long passed
    live = { status: "Waiting for approval", hash: "b" }; // voided meanwhile
    r.tick(); // a hidden-tab tick does nothing
    expect(r.reloads()).toBe(0);
    r.doc.visibilityState = "visible";
    await r.w.onVisible();
    expect(r.reloads()).toBe(1);
  });

  it("while visible, polls on the timer and reloads when status changes", async () => {
    let live = { status: "Ready to pay", hash: "a" };
    const r = rig({ status: "Ready to pay", hash: "a" }, () => live);
    r.doc.visibilityState = "visible";
    r.w.start();
    live = { status: "Waiting for approval", hash: "b" };
    r.tick();
    await new Promise((res) => setTimeout(res, 0));
    expect(r.reloads()).toBe(1);
  });

  it("a Waiting request does not reload on a changed amount (so the click is refused with the diff)", async () => {
    const r = rig({ status: "Waiting for approval", hash: "a" }, () => ({ status: "Waiting for approval", hash: "b" }));
    r.doc.visibilityState = "visible";
    r.w.start();
    r.tick();
    await new Promise((res) => setTimeout(res, 0));
    expect(r.reloads()).toBe(0);
  });
});
