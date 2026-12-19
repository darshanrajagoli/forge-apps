import { describe, expect, it } from "vitest";
import { memoryKv, fixedClock } from "@forge-core/core-common";
import { buildDemoState } from "../src/seed/demo.js";
import { confirmDeferral, groundSquawk, ingestSquawk, signOff } from "../src/service.js";
import { saveState } from "../src/repo/store.js";
import { closeCheck, closeGate } from "../src/gate.js";

const now = fixedClock("2026-12-09T14:00:00Z").now().getTime();

describe("close gate", () => {
  it("passes issues that are not squawks and squawks still awaiting a decision", () => {
    const s = buildDemoState(now);
    ingestSquawk(s, "OPS-1", "N208QX left landing light inop", now);
    expect(closeCheck(s, "OPS-999").result).toBe(true);
    expect(closeCheck(s, "OPS-1").result).toBe(true);
    expect(closeCheck(undefined, "OPS-1").result).toBe(true);
  });
  it("refuses a deferred squawk until the repair is signed off", () => {
    const s = buildDemoState(now);
    const sq = ingestSquawk(s, "OPS-1", "N208QX left landing light inop", now);
    const item = sq.candidates[0]?.itemId ?? "33-01";
    const r = confirmDeferral(s, { issueKey: "OPS-1", itemId: item, inopCount: 1, positionNote: "left", by: "Sam", now });
    expect(r.ok).toBe(true);
    const refused = closeCheck(s, "OPS-1");
    expect(refused.result).toBe(false);
    expect(refused.errorMessage).toContain("N208QX is deferred under");
    expect(refused.errorMessage).toContain("Sign off the repair");
    expect(refused.errorMessage).not.toMatch(/[\u2013\u2014]/);
    expect(signOff(s, "OPS-1", "Sam Ortiz", now).ok).toBe(true);
    expect(closeCheck(s, "OPS-1").result).toBe(true);
  });
  it("refuses a grounded squawk", () => {
    const s = buildDemoState(now);
    ingestSquawk(s, "OPS-2", "N208QX engine fire warning", now);
    expect(groundSquawk(s, "OPS-2", "Sam", now).ok).toBe(true);
    const r = closeCheck(s, "OPS-2");
    expect(r.result).toBe(false);
    expect(r.errorMessage).toContain("grounded by OPS-2");
  });
  it("reads storage and fails closed without an issue key", async () => {
    const kv = memoryKv();
    const s = buildDemoState(now);
    ingestSquawk(s, "OPS-2", "N208QX engine fire warning", now);
    groundSquawk(s, "OPS-2", "Sam", now);
    await saveState(kv, s);
    expect((await closeGate(kv, { issue: { key: "OPS-2" } })).result).toBe(false);
    expect((await closeGate(kv, { issue: { key: "OPS-3" } })).result).toBe(true);
    expect((await closeGate(kv, {})).result).toBe(false);
  });
});
