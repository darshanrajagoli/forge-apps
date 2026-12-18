import { describe, expect, it } from "vitest";
import { computeOutcome, decisionGraph, type AnswerRecord, type AnswerValue, type OutcomeCode } from "../src/engine/outcome.js";

type A = AnswerValue | undefined;
const rec = (v: A): AnswerRecord | undefined => (v === undefined ? undefined : { final: v, finalSource: "ra_accept" });
const attested = (v: "YES" | "NO" | undefined): AnswerRecord | undefined => v === undefined ? undefined
  : v === "YES" ? { final: "YES", finalSource: "ra_attest", attest: [...(decisionGraph.nodes.SV?.attest ?? [])] }
    : { final: "NO", finalSource: "ra_attest", rationale: "A Section VI factor calls for a new 510(k)." };

interface Row { name: string; q1: A; q2?: A; q3a?: [A, A, A]; q3b?: A; q4?: A; sv?: "YES" | "NO"; out: OutcomeCode }
const Y = "YES", N = "NO";
/** The 7 end-to-end paths of FDA's Figure 1 (Q3a counted as one step). */
const figure1: Row[] = [
  { name: "P1 cybersecurity only", q1: Y, out: "CYBERSECURITY_ONLY" },
  { name: "P2 restores cleared specification", q1: N, q2: Y, out: "LETTER_TO_FILE" },
  { name: "P3 new unmitigated serious risk", q1: N, q2: N, q3a: [Y, Y, Y], out: "NEEDS_510K" },
  { name: "P4 new or changed risk control", q1: N, q2: N, q3a: [N, N, N], q3b: Y, out: "NEEDS_510K" },
  { name: "P5 clinical functionality affected", q1: N, q2: N, q3a: [N, N, N], q3b: N, q4: Y, out: "NEEDS_510K" },
  { name: "P6 Section VI attested, letter to file", q1: N, q2: N, q3a: [N, N, N], q3b: N, q4: N, sv: Y, out: "LETTER_TO_FILE" },
  { name: "P7 Section VI factor applies", q1: N, q2: N, q3a: [N, N, N], q3b: N, q4: N, sv: N, out: "NEEDS_510K" },
];

function answersOf(r: Row): Record<string, AnswerRecord> {
  const out: Record<string, AnswerRecord> = {};
  const put = (k: string, v: AnswerRecord | undefined): void => { if (v !== undefined) out[k] = v; };
  put("Q1", rec(r.q1)); put("Q2", rec(r.q2)); put("Q3B", rec(r.q3b)); put("Q4", rec(r.q4)); put("SV", attested(r.sv));
  (r.q3a ?? []).forEach((v, i) => put(`Q3A.${i + 1}`, rec(v)));
  return out;
}
const pccp = { modifications: [{ id: "M1", bounds: [{ id: "B1" }, { id: "B2" }] }] };

describe("flowchart paths: FDA Figure 1 as table tests", () => {
  it.each(figure1)("$name", (row) => {
    expect(computeOutcome(decisionGraph, null, answersOf(row)).outcome).toBe(row.out);
  });

  it("the three Q3a sub-questions give 8 combinations: only all-YES is YES, so Q3a adds 1 + 7 sub-paths", () => {
    const combos: [A, A, A][] = [];
    for (const a of [Y, N] as const) for (const b of [Y, N] as const) for (const c of [Y, N] as const) combos.push([a, b, c]);
    expect(combos.length).toBe(8);
    let toReview = 0;
    let onward = 0;
    for (const q3a of combos) {
      const base: Row = { name: "", q1: N, q2: N, q3a, out: "NEEDS_510K" };
      if (q3a.every((v) => v === Y)) {
        expect(computeOutcome(decisionGraph, null, answersOf(base)).outcome).toBe("NEEDS_510K");
        toReview += 1;
        continue;
      }
      // Onward from Q3a: Q3b yes, Q3b no then Q4 yes, then Q4 no with Section VI yes or no.
      const tails: Row[] = [
        { ...base, q3b: Y, out: "NEEDS_510K" },
        { ...base, q3b: N, q4: Y, out: "NEEDS_510K" },
        { ...base, q3b: N, q4: N, sv: Y, out: "LETTER_TO_FILE" },
        { ...base, q3b: N, q4: N, sv: N, out: "NEEDS_510K" },
      ];
      for (const t of tails) { expect(computeOutcome(decisionGraph, null, answersOf(t)).outcome).toBe(t.out); onward += 1; }
    }
    expect(toReview).toBe(1);
    expect(onward).toBe(28);
  });

  describe("with an agreed change plan (PCCP) in front", () => {
    const within: Record<string, AnswerRecord> = { P1: rec(Y) as AnswerRecord, "P2.M1.B1": rec(Y) as AnswerRecord, "P2.M1.B2": rec(Y) as AnswerRecord };
    it("P1 yes and every bound holds: within the plan", () => {
      expect(computeOutcome(decisionGraph, pccp, within, "M1").outcome).toBe("WITHIN_PCCP");
    });
    it("P1 no: falls into the 7 Figure 1 paths", () => {
      for (const r of figure1) expect(computeOutcome(decisionGraph, pccp, { P1: rec(N) as AnswerRecord, ...answersOf(r) }).outcome).toBe(r.out);
    });
    it("P1 yes but a bound is broken: falls into the 7 Figure 1 paths and is marked outside the plan", () => {
      for (const r of figure1) {
        const res = computeOutcome(decisionGraph, pccp, { P1: rec(Y) as AnswerRecord, "P2.M1.B1": rec(N) as AnswerRecord, "P2.M1.B2": rec(Y) as AnswerRecord, ...answersOf(r) }, "M1");
        expect(res.outcome).toBe(r.out);
        expect(res.outsidePccp).toBe(true);
      }
    });
    it("P1 unclear, or a bound unclear: asks a person", () => {
      expect(computeOutcome(decisionGraph, pccp, { P1: rec("UNCLEAR") as AnswerRecord }, "M1").outcome).toBe("INCOMPLETE");
      expect(computeOutcome(decisionGraph, pccp, { ...within, "P2.M1.B2": rec("UNCLEAR") as AnswerRecord }, "M1").outcome).toBe("INCOMPLETE");
    });
  });

  it("fail safe, exhaustive: over every combination of answered, unclear and missing, a letter to file needs a recorded NO at every step before it", () => {
    const vals: A[] = [Y, N, "UNCLEAR", undefined];
    const svs: (("YES" | "NO") | undefined)[] = [Y, N, undefined];
    let cases = 0;
    let letter = 0;
    let asks = 0;
    for (const q1 of vals) for (const q2 of vals) for (const a of vals) for (const b of vals) for (const c of vals)
      for (const q3b of vals) for (const q4 of vals) for (const sv of svs) {
        const row: Row = { name: "", q1, q2, q3a: [a, b, c], q3b, q4, ...(sv === undefined ? {} : { sv }), out: "INCOMPLETE" };
        const res = computeOutcome(decisionGraph, null, answersOf(row));
        cases += 1;
        if (res.outcome === "INCOMPLETE") asks += 1;
        if (res.outcome === "LETTER_TO_FILE") {
          letter += 1;
          const viaQ2 = q1 === N && q2 === Y;
          const viaSv = q1 === N && q2 === N && [a, b, c].includes(N) && q3b === N && q4 === N && sv !== N;
          expect(viaQ2 || viaSv).toBe(true);
        }
        if (res.outcome === "CYBERSECURITY_ONLY") expect(q1).toBe(Y);
      }
    expect(cases).toBe(4 ** 7 * 3);
    expect(letter).toBeGreaterThan(0);
    expect(asks).toBeGreaterThan(0);
  });
});
