import { describe, expect, it } from "vitest";
import { MEL } from "../src/data/mel.js";
import { detectTail, matchSquawk, positionOf } from "../src/match/matcher.js";
import { titlesOnly, titlesAndKeywords } from "./baseline.js";
import { DEV, HOLDOUT } from "./data.js";

describe("MEL data", () => {
  it("has 34 unique items with required <= installed and pinned categories", () => {
    expect(MEL).toHaveLength(34);
    expect(new Set(MEL.map((m) => m.id)).size).toBe(34);
    for (const m of MEL) expect(Math.max(m.reqBase, m.reqNight, m.reqIfr, m.reqIcing)).toBeLessThanOrEqual(m.installed);
    const count = (c: string): number => MEL.filter((m) => m.category === c).length;
    expect([count("A"), count("B"), count("C"), count("D")]).toEqual([1, 4, 24, 5]);
  });
});

describe("matcher", () => {
  it("wow squawk: 33-01 first", () => {
    expect(matchSquawk("N208QX left landing light inop", MEL, "N208QX").candidates[0]?.itemId).toBe("33-01");
  });
  it("gibberish is not deferrable", () => {
    expect(matchSquawk("coffee machine smells odd", MEL, null).notDeferrable).toBe(true);
  });
  it("positions and counts", () => {
    expect(positionOf("both landing lights out")).toEqual({ positionNote: "both", inopCount: 2 });
    expect(positionOf("#2 ldg lt inop").positionNote).toBe("#2");
    expect(positionOf("right nav light").positionNote).toBe("right");
  });
  it("detects only known tails", () => {
    expect(detectTail("n214qx strobe out", ["N214QX"])).toBe("N214QX");
    expect(detectTail("N999ZZ strobe out", ["N214QX"])).toBeNull();
  });

  /** Builder-written phrasings (NOT blind; the keywords were written with them in view). Printed for reference only. */
  it("EVAL (builder-written sets): first suggestion vs both baselines", () => {
    const score = (set: [string, string][]): string => {
      const n = set.length;
      const ours = set.filter(([q, g]) => matchSquawk(q, MEL, null).candidates[0]?.itemId === g).length;
      const t1 = set.filter(([q, g]) => titlesOnly(q, MEL) === g).length;
      const t2 = set.filter(([q, g]) => titlesAndKeywords(q, MEL) === g).length;
      return `ours ${ours}/${n}, titles-only ${t1}/${n}, titles+keywords ${t2}/${n}`;
    };
    console.log(`EVAL builder set A: ${score(DEV)}`);
    console.log(`EVAL builder set B: ${score(HOLDOUT)}`);
    expect(matchSquawk(DEV[0]?.[0] ?? "", MEL, null).candidates.length).toBeGreaterThan(0);
  });
  it("is fast", () => {
    const start = performance.now();
    for (let i = 0; i < 50; i += 1) matchSquawk("N208QX left landing light inop", MEL, null);
    expect((performance.now() - start) / 50).toBeLessThan(50);
  });
});
