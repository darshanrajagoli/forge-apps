import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { screenPack } from "../../src/assess/compose.js";
import { buildPack } from "../../src/evidence/pack.js";

interface Example { id: string; title: string; change: string; fda_conclusion: "new_510k" | "document" }
const set = JSON.parse(readFileSync(new URL("./fda-appendix-a.json", import.meta.url), "utf8")) as { examples: Example[] };

/** Blind score: each FDA Appendix A example arrives as a Jira change (summary = title, description = change, nothing else). Seeded default device profile, no per-example tweaks. */
describe("blind set: FDA Appendix A", () => {
  it("scores the text reader after the fail-safe change (rerun; the original run was 11/19)", () => {
    const rows = set.examples.map((e) => {
      const pack = buildPack({ epic: { key: "BLIND-1", summary: e.title, description: e.change, labels: [] }, stories: [], risks: [] });
      const code = screenPack(pack).outcome.outcome;
      const ours = code === "INCOMPLETE" ? "undecided" : code === "NEEDS_510K" ? "new_510k" : "document";
      return { id: e.id, fda: e.fda_conclusion, code, ours, right: ours === e.fda_conclusion };
    });
    const right = rows.filter((r) => r.right).length;
    console.log(`BLIND_SCORE ${right}/${rows.length} undecided=${rows.filter((r) => r.ours === "undecided").length}\n${rows.map((r) => `${r.id} | ${r.fda} | ${r.code} | ${r.ours} | ${r.right ? "right" : "wrong"}`).join("\n")}`);
    expect(rows.length).toBe(19);
    // Rerun after the fail-safe design change: a text-only change gives the reader nothing recorded to say NO from.
    const waved = rows.filter((r) => r.fda === "new_510k" && r.ours === "document").length;
    expect(waved).toBe(0);
    expect(rows.filter((r) => r.ours === "undecided").length).toBe(19);
  });
});
