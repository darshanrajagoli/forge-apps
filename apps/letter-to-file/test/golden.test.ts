import { describe, expect, it } from "vitest";
import { verifyQuote } from "../src/assess/verify.js";
import { screenPack } from "../src/assess/compose.js";
import { buildPack } from "../src/evidence/pack.js";
import { rawFromFixtures } from "../src/seed/raw.js";

const DATE = "2026-12-09";
const golden: { epic: number; outcome: string; outsidePccp?: boolean }[] = [
  { epic: 22, outcome: "LETTER_TO_FILE" }, { epic: 23, outcome: "LETTER_TO_FILE" }, { epic: 24, outcome: "CYBERSECURITY_ONLY" },
  { epic: 25, outcome: "LETTER_TO_FILE" }, { epic: 26, outcome: "WITHIN_PCCP" }, { epic: 27, outcome: "NEEDS_510K" },
];

describe("golden set: transparent keyword baseline vs the sample changes", () => {
  for (const g of golden) {
    it(`GLUCO-${g.epic} reaches ${g.outcome}`, () => {
      const pack = buildPack(rawFromFixtures(g.epic, { changeDate: DATE }));
      const { matchedModId } = screenPack(pack);
      const { outcome } = screenPack(pack);
      expect(outcome.outcome).toBe(g.outcome);
      expect(matchedModId === undefined || g.epic === 26).toBe(true);
    });
  }
  it("the judge edit on GLUCO-26 (the retraining change) is outside the change plan and needs a 510(k)", () => {
    const pack = buildPack(rawFromFixtures(26, { changeDate: DATE, judgeEdit: true }));
    const { outcome, matchedModId, answers } = screenPack(pack);
    expect(matchedModId).toBe("M1");
    expect(answers["P2.M1.B1"]?.proposed).toBe("NO");
    expect(outcome).toMatchObject({ outcome: "NEEDS_510K", outsidePccp: true });
  });
  it("every quote the baseline produces is verbatim in the source text", () => {
    let total = 0; let ok = 0;
    for (const e of [22, 23, 24, 25, 26, 27]) for (const judge of [false, true]) {
      if (judge && e !== 26) continue;
      const pack = buildPack(rawFromFixtures(e, { changeDate: DATE, judgeEdit: judge }));
      for (const a of Object.values(screenPack(pack).answers)) for (const c of a.citations ?? []) { total += 1; if (verifyQuote(c, pack.items).ok) ok += 1; }
    }
    expect(total).toBeGreaterThan(12);
    expect(ok).toBe(total);
  });
});
