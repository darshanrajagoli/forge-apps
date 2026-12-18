import graphJson from "../data/decision-graph.v1.json" with { type: "json" };

export type AnswerValue = "YES" | "NO" | "UNCLEAR";
export type OutcomeCode = "LETTER_TO_FILE" | "CYBERSECURITY_ONLY" | "WITHIN_PCCP" | "NEEDS_510K" | "INCOMPLETE";

export interface AnswerRecord {
  proposed?: AnswerValue;
  final?: AnswerValue;
  finalSource?: "ra_accept" | "ra_override" | "ra_attest";
  attest?: string[];
  rationale?: string;
}

export interface PccpModification {
  id: string;
  bounds: { id: string }[];
}

export interface DecisionGraph {
  graphVersion: string;
  signoff: { status: string; reviewer: string | null; credentials: string | null; date: string | null; scope: string };
  entry: { withPccp: string; withoutPccp: string };
  nodes: Record<string, { text: string; ref?: string; yes?: string; no?: string; all?: string | string[]; attest?: string[] }>;
  outcomes: Record<OutcomeCode, string>;
}

export interface OutcomePathEntry { node: string; answer: AnswerValue; derived: boolean }
export interface OutcomeResult {
  outcome: OutcomeCode;
  label: string;
  path: OutcomePathEntry[];
  unreached: string[];
  incompleteAt?: string;
  outsidePccp: boolean;
  pendingAttestation: boolean;
}

export const decisionGraph = graphJson as DecisionGraph;

function effective(answer: AnswerRecord | undefined, node: string): AnswerValue | undefined {
  if (node === "SV") return answer?.finalSource === "ra_attest" ? answer.final : undefined;
  return answer?.final ?? answer?.proposed;
}

function result(graph: DecisionGraph, outcome: OutcomeCode, path: OutcomePathEntry[], unreached: string[], outsidePccp: boolean, pendingAttestation: boolean, incompleteAt?: string): OutcomeResult {
  const label = outcome === "LETTER_TO_FILE" && path.some((entry) => entry.node === "SV") && !pendingAttestation
    ? "Letter to file (likely; RA attested Section VI)"
    : graph.outcomes[outcome];
  return { outcome, label, path, unreached, ...(incompleteAt === undefined ? {} : { incompleteAt }), outsidePccp, pendingAttestation };
}

/** Compute the deterministic FDA change-screen route from proposed and RA-final answers. */
export function computeOutcome(graph: DecisionGraph, pccp: { modifications: PccpModification[] } | null, answers: Record<string, AnswerRecord>, matchedModId?: string): OutcomeResult {
  const path: OutcomePathEntry[] = [];
  const reached = new Set<string>();
  let outsidePccp = false;
  let pendingAttestation = false;
  const unreached = ["P1", "P2", "Q1", "Q2", "Q3A.1", "Q3A.2", "Q3A.3", "Q3B", "Q4", "SV"];
  const mark = (node: string, value: AnswerValue, derived = false): void => {
    reached.add(node);
    path.push({ node, answer: value, derived });
  };
  const read = (node: string): AnswerValue | undefined => {
    const answer = effective(answers[node], node);
    if (answer !== undefined) mark(node, answer);
    return answer;
  };
  const done = (outcome: OutcomeCode, incompleteAt?: string): OutcomeResult => result(graph, outcome, path, unreached.filter((node) => !reached.has(node)), outsidePccp, pendingAttestation, incompleteAt);

  if (pccp !== null && pccp.modifications.length > 0) {
    const p1 = read("P1");
    if (p1 === undefined || p1 === "UNCLEAR") return done("INCOMPLETE", "P1");
    if (p1 === "YES") {
      const mod = pccp.modifications.find((item) => item.id === matchedModId);
      if (mod === undefined) return done("INCOMPLETE", "P1");
      let boundNo = false;
      let boundUnclear = false;
      for (const bound of mod.bounds) {
        const key = `P2.${mod.id}.${bound.id}`;
        const answer = read(key);
        if (answer === "NO") boundNo = true;
        else if (answer !== "YES") boundUnclear = true;
      }
      if (boundNo) {
        outsidePccp = true;
        mark("P2", "NO", true);
      } else if (boundUnclear) return done("INCOMPLETE", "P2");
      else { mark("P2", "YES", true); return done("WITHIN_PCCP"); }
    }
  }

  const q1 = read("Q1");
  if (q1 === undefined || q1 === "UNCLEAR") return done("INCOMPLETE", "Q1");
  if (q1 === "YES") return done("CYBERSECURITY_ONLY");
  const q2 = read("Q2");
  if (q2 === undefined || q2 === "UNCLEAR") return done("INCOMPLETE", "Q2");
  if (q2 === "YES") return done("LETTER_TO_FILE");

  const q3aNodes = ["Q3A.1", "Q3A.2", "Q3A.3"];
  const q3a = q3aNodes.map((node) => read(node));
  if (q3a.includes("YES") && !q3a.includes("NO") && !q3a.includes(undefined) && !q3a.includes("UNCLEAR")) return done("NEEDS_510K");
  if (q3a.includes("NO")) mark("Q3A", "NO", true);
  else return done("INCOMPLETE", "Q3A");

  const q3b = read("Q3B");
  if (q3b === undefined || q3b === "UNCLEAR") return done("INCOMPLETE", "Q3B");
  if (q3b === "YES") return done("NEEDS_510K");
  const q4 = read("Q4");
  if (q4 === undefined || q4 === "UNCLEAR") return done("INCOMPLETE", "Q4");
  if (q4 === "YES") return done("NEEDS_510K");
  const sv = effective(answers.SV, "SV");
  if (sv === undefined || sv === "UNCLEAR") {
    pendingAttestation = true;
    mark("SV", "UNCLEAR", true);
    return done("LETTER_TO_FILE");
  }
  if (sv === "YES" && (answers.SV?.attest?.length ?? 0) === 4) mark("SV", "YES");
  else if (sv === "YES") return done("INCOMPLETE", "SV");
  else if ((answers.SV?.rationale?.trim().length ?? 0) >= 10) mark("SV", "NO");
  else return done("INCOMPLETE", "SV");
  return done(sv === "YES" ? "LETTER_TO_FILE" : "NEEDS_510K");
}

/** Return the reached graph nodes for rendering and tests. */
export function reachedNodes(outcome: OutcomeResult): string[] {
  return outcome.path.map((entry) => entry.node);
}
