import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { MEL } from "../src/data/mel.js";
import { matchSquawk } from "../src/match/matcher.js";
import { titlesAndKeywords, titlesOnly } from "./baseline.js";

/** Independent set: real defect write-ups from the FAA Service Difficulty Reporting System (see independent.json for report ids). Written by mechanics and pilots, not by us. Never tune on it. */
describe("independent set", () => {
  it("EVAL INDEPENDENT: first suggestion vs both baselines", () => {
    const set = JSON.parse(readFileSync(new URL("./independent.json", import.meta.url), "utf8")) as { text: string; expected: string; id: string }[];
    const n = set.length;
    const ours = set.filter((s) => matchSquawk(s.text, MEL, null).candidates[0]?.itemId === s.expected).length;
    const top3 = set.filter((s) => matchSquawk(s.text, MEL, null).candidates.some((c) => c.itemId === s.expected)).length;
    const t1 = set.filter((s) => titlesOnly(s.text, MEL) === s.expected).length;
    const t2 = set.filter((s) => titlesAndKeywords(s.text, MEL) === s.expected).length;
    console.log(`EVAL INDEPENDENT n=${n}: ours first ${ours}, ours top3 ${top3}, titles-only ${t1}, titles+keywords ${t2}`);
    for (const s of set) { const got = matchSquawk(s.text, MEL, null).candidates[0]?.itemId; if (got !== s.expected) console.log(`MISS ${s.id}: "${s.text}" expected ${s.expected} got ${got}`); }
    expect(n).toBeGreaterThanOrEqual(31);
  });
});
