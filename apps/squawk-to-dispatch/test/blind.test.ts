import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { MEL } from "../src/data/mel.js";
import { matchSquawk } from "../src/match/matcher.js";
import { titlesAndKeywords, titlesOnly } from "./baseline.js";

/** Blind set: phrasings written by a separate agent that saw only item ids and titles. Run once; never tune on it. */
describe("blind set", () => {
  it("EVAL BLIND: first suggestion vs both baselines", () => {
    const set = JSON.parse(readFileSync(new URL("./blind.json", import.meta.url), "utf8")) as { text: string; expected: string }[];
    const n = set.length;
    const ours = set.filter((s) => matchSquawk(s.text, MEL, null).candidates[0]?.itemId === s.expected).length;
    const top3 = set.filter((s) => matchSquawk(s.text, MEL, null).candidates.some((c) => c.itemId === s.expected)).length;
    const t1 = set.filter((s) => titlesOnly(s.text, MEL) === s.expected).length;
    const t2 = set.filter((s) => titlesAndKeywords(s.text, MEL) === s.expected).length;
    console.log(`EVAL BLIND n=${n}: ours first ${ours}, ours top3 ${top3}, titles-only ${t1}, titles+keywords ${t2}`);
    for (const s of set) { const got = matchSquawk(s.text, MEL, null).candidates[0]?.itemId; if (got !== s.expected) console.log(`MISS: "${s.text}" expected ${s.expected} got ${got}`); }
    expect(n).toBeGreaterThan(0);
  });
});
