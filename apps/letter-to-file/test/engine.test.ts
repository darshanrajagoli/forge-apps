import { describe, expect, it } from "vitest";
import { computeGate } from "../src/engine/gate.js";
import { hashEvidence } from "../src/engine/hash.js";
import { computeOutcome, decisionGraph, type AnswerRecord } from "../src/engine/outcome.js";

const basePccp = { modifications: [{ id: "M1", bounds: [{ id: "B1" }] }] };
const answer = (value: "YES" | "NO" | "UNCLEAR"): AnswerRecord => ({ proposed: value });
const pathAnswers = (q4: "YES" | "NO" = "NO"): Record<string, AnswerRecord> => ({
  Q1: answer("NO"), Q2: answer("NO"), "Q3A.1": answer("NO"), "Q3A.2": answer("YES"), "Q3A.3": answer("YES"), Q3B: answer("NO"), Q4: answer(q4),
});

describe("decision graph outcome engine", () => {
  it("routes PCCP bounds to within bounds and outside changes into Q1", () => {
    expect(computeOutcome(decisionGraph, basePccp, { P1: answer("YES"), "P2.M1.B1": answer("YES") }, "M1").outcome).toBe("WITHIN_PCCP");
    const outside = computeOutcome(decisionGraph, basePccp, { P1: answer("YES"), "P2.M1.B1": answer("NO"), Q1: answer("YES") }, "M1");
    expect(outside).toMatchObject({ outcome: "CYBERSECURITY_ONLY", outsidePccp: true });
  });

  it("implements the Q1-Q4 and Section VI F1-F14 routes", () => {
    expect(computeOutcome(decisionGraph, basePccp, { P1: answer("YES"), "P2.M1.B1": answer("YES") }, "M1").outcome).toBe("WITHIN_PCCP"); // F1
    expect(computeOutcome(decisionGraph, basePccp, { P1: answer("YES"), "P2.M1.B1": answer("NO"), Q1: answer("YES") }, "M1").outcome).toBe("CYBERSECURITY_ONLY"); // F2
    expect(computeOutcome(decisionGraph, basePccp, { P1: answer("NO"), Q1: answer("YES") }, "M1").outcome).toBe("CYBERSECURITY_ONLY"); // F3
    expect(computeOutcome(decisionGraph, null, { Q1: answer("NO"), Q2: answer("YES") }).outcome).toBe("LETTER_TO_FILE"); // F4
    const q3aYes = { Q1: answer("NO"), Q2: answer("NO"), "Q3A.1": answer("YES"), "Q3A.2": answer("YES"), "Q3A.3": answer("YES") };
    expect(computeOutcome(decisionGraph, null, q3aYes).outcome).toBe("NEEDS_510K"); // F5
    expect(computeOutcome(decisionGraph, null, { Q1: answer("NO"), Q2: answer("NO"), "Q3A.1": answer("YES"), "Q3A.2": answer("NO"), Q3B: answer("YES") }).outcome).toBe("NEEDS_510K"); // F6
    expect(computeOutcome(decisionGraph, null, { Q1: answer("NO"), Q2: answer("NO"), "Q3A.1": answer("NO"), Q3B: answer("NO"), Q4: answer("YES") }).outcome).toBe("NEEDS_510K"); // F7
    expect(computeOutcome(decisionGraph, null, pathAnswers())).toMatchObject({ outcome: "LETTER_TO_FILE", pendingAttestation: true }); // F8
    expect(computeOutcome(decisionGraph, null, { Q1: answer("NO"), Q2: answer("UNCLEAR") }).incompleteAt).toBe("Q2"); // F9
    expect(computeOutcome(decisionGraph, null, { Q1: answer("YES") }).outcome).toBe("CYBERSECURITY_ONLY"); // F10
    const partialP2 = computeOutcome(decisionGraph, basePccp, { P1: answer("YES"), "P2.M1.B1": answer("NO"), Q1: answer("YES") }, "M1");
    expect(partialP2.outsidePccp).toBe(true); // F11
    expect(computeOutcome(decisionGraph, null, { Q1: answer("NO"), Q2: answer("NO"), "Q3A.1": answer("NO"), "Q3A.2": answer("UNCLEAR"), Q3B: answer("YES") }).outcome).toBe("NEEDS_510K"); // F12
    const attested = { ...pathAnswers(), SV: { final: "YES" as const, finalSource: "ra_attest" as const, attest: ["a", "b", "c", "d"] } };
    expect(computeOutcome(decisionGraph, null, attested)).toMatchObject({ outcome: "LETTER_TO_FILE", label: "Letter to file (likely; RA attested Section VI)" }); // F13
    expect(computeOutcome(decisionGraph, null, { ...pathAnswers(), SV: { final: "NO", finalSource: "ra_attest", rationale: "Factors support filing." } }).outcome).toBe("NEEDS_510K"); // F14
  });

  it("does not use a proposed Section VI answer and rejects incomplete attestation", () => {
    expect(computeOutcome(decisionGraph, null, { ...pathAnswers(), SV: answer("NO") })).toMatchObject({ outcome: "LETTER_TO_FILE", pendingAttestation: true });
    expect(computeOutcome(decisionGraph, null, { ...pathAnswers(), SV: { final: "YES", finalSource: "ra_attest", attest: ["one"] } })).toMatchObject({ outcome: "INCOMPLETE", incompleteAt: "SV" });
    expect(computeOutcome(decisionGraph, null, { ...pathAnswers(), SV: { final: "NO", finalSource: "ra_attest", rationale: "short" } })).toMatchObject({ outcome: "INCOMPLETE", incompleteAt: "SV" });
  });
});

describe("evidence hash", () => {
  const input = { items: [{ key: "B", text: "two" }, { key: "A", text: "one" }], structure: { stories: ["C"] }, deviceId: "device", pccpVersion: "1", graphVersion: "1.0.0" };
  it("is stable under item order and changes with evidence or context", async () => {
    const initial = await hashEvidence(input);
    expect(await hashEvidence({ ...input, items: [...input.items].reverse() })).toBe(initial);
    expect(await hashEvidence({ ...input, items: [{ key: "A", text: "edited" }, input.items[0]!] })).not.toBe(initial);
    expect(await hashEvidence({ ...input, graphVersion: "1.0.1" })).not.toBe(initial);
  });
});

describe("release gate", () => {
  it("requires fresh accepted decisions and names the waiting changes in plain words", () => {
    const m = computeGate([{ key: "GLUCO-27", summary: "Automatic correction-bolus suggestion when glucose stays above 250 mg/dL for 2 hours.", stale: false }], "4.2").message;
    expect(m).toBe("Letter to File: release 4.2 can't ship. 1 change is waiting for the regulatory lead: GLUCO-27 Automatic correction-bolus suggestion when glucose stays above 250 mg/dL for 2 hours. Open the Regulatory release view.");
    const two = computeGate([{ key: "GLUCO-26", summary: "Quarterly retraining of the dosing model, now adding data from 3 new hospitals.", stale: true, status: "approved" }, { key: "GLUCO-27", summary: "Automatic correction-bolus suggestion when glucose stays above 250 mg/dL for 2 hours.", stale: false, status: "proposed" }], "4.2").message;
    expect(two).toContain("2 changes are waiting for the regulatory lead: GLUCO-26 Quarterly retraining of the dosing");
    expect(two).toContain("GLUCO-27 Automatic");
    expect(two.length).toBeLessThanOrEqual(280);
    expect(two).not.toMatch(/epic|RA-|stale|gate/i);
    expect(computeGate([{ key: "GLUCO-25", status: "approved", stale: false, outcome: "NEEDS_510K" }], "4.2").message).toContain("needs FDA review and no clearance number is recorded: GLUCO-25");
    expect(computeGate([{ key: "GLUCO-25", status: "approved", stale: false, outcome: "NEEDS_510K", clearanceRef: "K123" }]).ok).toBe(true);
    expect(computeGate([{ key: "GLUCO-27", status: "proposed", stale: false, outcome: "NEEDS_510K" }]).blocking[0]?.reason).toBe("AWAITING_RA");
    expect(computeGate([])).toMatchObject({ ok: true });
  });
  it("stays within 280 characters with long titles", () => {
    const epics = ["A", "B", "C", "D", "E", "F"].map((k) => ({ key: `GLUCO-${k}`, summary: "A very long change title that goes on and on and on", stale: false }));
    expect(computeGate(epics, "4.2").message.length).toBeLessThanOrEqual(280);
  });
});
