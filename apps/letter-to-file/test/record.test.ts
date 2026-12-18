import { describe, expect, it } from "vitest";
import { shipRecordLines } from "../src/assess/record.js";
import type { Assessment } from "../src/assess/service.js";
import { screenPack } from "../src/assess/compose.js";
import { buildPack } from "../src/evidence/pack.js";
import { rawFromFixtures } from "../src/seed/raw.js";

function assessment(key: string, version: string, o: { status: "approved" | "proposed"; stale?: boolean; epic?: number }): Assessment {
  const pack = buildPack(rawFromFixtures(o.epic ?? 22, { changeDate: "2026-12-09" }));
  return { epicKey: key, rev: 1, status: o.status, evidenceHash: "a".repeat(64), currentHash: o.stale === true ? "b".repeat(64) : "a".repeat(64), version, items: pack.items, structure: pack.structure, answers: screenPack(pack).answers, ...(o.status === "approved" ? { approvedBy: "Sample regulatory lead" } : {}), createdAt: "", audit: [] };
}

describe("ship record", () => {
  it("lists decided changes with their outcome, undecided ones as not decided, and moved ones separately", () => {
    const epics = [{ key: "GLUCO-22", summary: "Dose history export" }, { key: "GLUCO-26", summary: "Retraining" }, { key: "GLUCO-27", summary: "Bolus" }];
    const byKey = new Map<string, Assessment | undefined>([
      ["GLUCO-22", assessment("GLUCO-22", "4.2", { status: "approved" })],
      ["GLUCO-26", assessment("GLUCO-26", "4.3", { status: "proposed", stale: true })],
      ["GLUCO-27", assessment("GLUCO-27", "4.2", { status: "proposed" })],
    ]);
    const lines = shipRecordLines("4.2", epics, byKey, [{ key: "GLUCO-26", to: "4.3" }]);
    expect(lines.join("\n")).toContain("GLUCO-22 Dose history export: Letter to file (likely), decided by Sample regulatory lead");
    expect(lines.join("\n")).toContain("GLUCO-27 Bolus: not decided (waiting for the regulatory lead)");
    expect(lines.filter((l) => l.startsWith("GLUCO-26"))).toEqual(["GLUCO-26: moved to 4.3"]);
    expect(lines.join("\n")).not.toMatch(/GLUCO-26.*(decided by|accepted)/);
  });
  it("drops a change whose stored version is no longer this release even if the search still lists it", () => {
    const lines = shipRecordLines("4.2", [{ key: "GLUCO-26", summary: "Retraining" }], new Map([["GLUCO-26", assessment("GLUCO-26", "4.3", { status: "approved" })]]), []);
    expect(lines).toEqual([]);
  });
  it("marks an approved but changed-after-sign-off change as not decided", () => {
    const lines = shipRecordLines("4.2", [{ key: "GLUCO-22", summary: "X" }], new Map([["GLUCO-22", assessment("GLUCO-22", "4.2", { status: "approved", stale: true })]]), []);
    expect(lines[0]).toContain("not decided (changed since checked)");
  });
});
