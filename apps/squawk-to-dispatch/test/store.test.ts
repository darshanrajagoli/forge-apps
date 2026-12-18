import { describe, expect, it } from "vitest";
import { fixedClock } from "@forge-core/core-common";
import type { State } from "../src/engine/types.js";
import { memoryStateKv } from "../src/repo/kvs.js";
import { commit, loadSnapshot, loadState, saveState, StoreConflict, updateState } from "../src/repo/store.js";
import { buildDemoState } from "../src/seed/demo.js";
import { ingestSquawk, moveFlight, setNextFlight } from "../src/service.js";

const NOW = fixedClock("2026-12-09T14:00:00Z").now().getTime();

/** Squawks come back grouped by plane; compare them in issue order. */
const norm = (s: State | undefined): State | undefined => s === undefined ? s : { ...s, squawks: [...s.squawks].sort((a, b) => a.issueKey.localeCompare(b.issueKey)) };

async function seeded(lag = false) {
  const kv = memoryStateKv(lag);
  await saveState(kv, buildDemoState(NOW));
  return kv;
}

describe("per-plane storage", () => {
  it("round-trips the whole demo fleet", async () => {
    const kv = await seeded();
    expect(norm(await loadState(kv))).toEqual(norm(buildDemoState(NOW)));
  });

  it("migrates the old single entry once and keeps it", async () => {
    const kv = memoryStateKv();
    const legacy = buildDemoState(NOW);
    await kv.set("sqd:state:v1", legacy);
    expect(norm(await loadState(kv))).toEqual(norm(legacy));
    const keys = (await kv.list("sqd:v2:")).map((r) => r.key);
    expect(keys.filter((k) => k.includes(":plane:"))).toHaveLength(8);
    expect(await kv.get("sqd:state:v1")).toEqual(legacy);
    // A second load reads the new keys and changes nothing.
    await loadState(kv);
    expect((await kv.list("sqd:v2:")).map((r) => r.key)).toEqual(keys);
    // The migrated install accepts writes.
    await updateState(kv, (s) => { setNextFlight(s, "N211QX", "09:15", false, false, "t", NOW); });
    expect((await loadState(kv))?.aircraft.find((a) => a.tail === "N211QX")?.nextFlightAt).not.toBe(legacy.aircraft[1]?.nextFlightAt);
  });

  it("only rewrites the plane that changed", async () => {
    const kv = await seeded();
    const before = new Map((await kv.list("sqd:v2:")).map((r) => [r.key, r.value]));
    await updateState(kv, (s) => { setNextFlight(s, "N224QX", "15:00", false, false, "t", NOW); });
    const after = await kv.list("sqd:v2:");
    const changed = after.filter((r) => !before.has(r.key)).map((r) => r.key);
    expect(changed).toHaveLength(1);
    expect(changed[0]).toContain("N224QX");
  });
});

describe("concurrent writers", () => {
  it("TWO WRITERS: two editors on the same plane both keep their edit", async () => {
    const kv = await seeded(true);
    let runs = 0;
    await Promise.all([
      updateState(kv, (s) => { runs += 1; setNextFlight(s, "N208QX", "05:00", true, false, "alice", NOW); }),
      updateState(kv, (s) => { runs += 1; ingestSquawk(s, "OPS-1", "N208QX left landing light inop", NOW); }),
    ]);
    expect(runs).toBeGreaterThan(2); // one writer really did lose the race and rerun
    const s = await loadState(kv);
    expect(s?.squawks.some((q) => q.issueKey === "OPS-1" && q.tail === "N208QX")).toBe(true);
    expect(s?.audit.some((r) => r.by === "alice")).toBe(true);
    expect(s?.aircraft.find((a) => a.tail === "N208QX")?.night).toBe(true);
  });

  it("eight writers on one plane lose nothing", async () => {
    const kv = await seeded(true);
    await Promise.all(Array.from({ length: 8 }, (_, i) => updateState(kv, (s) => { ingestSquawk(s, `OPS-${i + 1}`, "N214QX nav light out", NOW); })));
    const s = await loadState(kv);
    expect(s?.squawks.filter((q) => q.issueKey.startsWith("OPS-"))).toHaveLength(8);
  });

  it("a stale snapshot cannot overwrite a newer one", async () => {
    const kv = await seeded();
    const a = await loadSnapshot(kv);
    const b = await loadSnapshot(kv);
    if (a === undefined || b === undefined) throw new Error("not seeded");
    setNextFlight(a.state, "N217QX", "07:00", false, false, "a", NOW);
    setNextFlight(b.state, "N217QX", "08:00", false, false, "b", NOW);
    await commit(kv, a, a.state);
    await expect(commit(kv, b, b.state)).rejects.toBeInstanceOf(StoreConflict);
    const keep = (await loadState(kv))?.audit.map((r) => r.by);
    expect(keep).toContain("a");
    expect(keep).not.toContain("b");
  });

  it("a two-plane move that loses the race on the second plane leaves the first untouched", async () => {
    const kv = await seeded();
    const mover = await loadSnapshot(kv);
    const other = await loadSnapshot(kv);
    if (mover === undefined || other === undefined) throw new Error("not seeded");
    const before = JSON.stringify((await loadState(kv))?.aircraft.find((a) => a.tail === "N208QX"));
    setNextFlight(other.state, "N211QX", "09:00", false, false, "other", NOW);
    await commit(kv, other, other.state);
    expect(moveFlight(mover.state, "N208QX", "N211QX", "mover", NOW).ok).toBe(true);
    await expect(commit(kv, mover, mover.state)).rejects.toBeInstanceOf(StoreConflict);
    const now = await loadState(kv);
    expect(JSON.stringify(now?.aircraft.find((a) => a.tail === "N208QX"))).toBe(before);
    expect(now?.audit.some((r) => r.by === "mover")).toBe(false);
  });

  it("an error inside the change writes nothing", async () => {
    const kv = await seeded();
    const before = await kv.list("sqd:v2:");
    await expect(updateState(kv, (s) => { setNextFlight(s, "N208QX", "03:00", false, false, "x", NOW); throw new Error("boom"); })).rejects.toThrow("boom");
    expect(await kv.list("sqd:v2:")).toEqual(before);
  });
});
