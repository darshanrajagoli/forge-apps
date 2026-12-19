import { glucoguide, protocolObligations } from "../data/glucoguide.js";
import { decisionGraph } from "../engine/outcome.js";
import { attestItems } from "./compose.js";
import { chipFor, isStale, outcomeFor, type Assessment, type ChipState } from "./service.js";
import { verifyQuote } from "./verify.js";

export interface Card { key: string; summary: string; outcome?: string; label?: string; chip: ChipState; outsidePccp: boolean; approvedBy?: string; stale: boolean }
export function cardOf(key: string, summary: string, a: Assessment | undefined): Card {
  if (a === undefined) return { key, summary, chip: "none", outsidePccp: false, stale: false };
  const o = outcomeFor(a);
  return { key, summary, outcome: o.outcome, label: o.label, chip: chipFor(a), outsidePccp: o.outsidePccp, stale: isStale(a), ...(a.approvedBy === undefined ? {} : { approvedBy: a.approvedBy }) };
}

function plainRef(ref: string | undefined): string | undefined {
  const page = ref === undefined ? null : /p\.(\d+)/.exec(ref);
  return page === null ? undefined : `FDA software-change guidance (2017), p.${page[1]}`;
}

/** Plain-words display text for people. FDA's exact wording stays in the JSON and the tool output. */
export function questionText(node: string): { text: string; ref?: string } {
  const p2 = /^P2\.(M\d)\.(B\d)$/.exec(node);
  if (p2 !== null) {
    const bound = glucoguide.modifications.find((m) => m.id === p2[1])?.bounds.find((b) => b.id === p2[2]);
    return { text: `Does the change stay within this limit of the plan FDA already agreed to: ${bound?.text ?? node}?`, ref: `${glucoguide.name} change plan, version ${glucoguide.pccpVersion} (sample)` };
  }
  if (node === "P1") return { text: "Is this change described in the change plan FDA already agreed to?", ref: `${glucoguide.name} change plan, version ${glucoguide.pccpVersion} (sample)` };
  if (node === "SV") return { text: "FDA's extra checks" };
  const n = decisionGraph.nodes[node];
  const ref = plainRef(n?.ref);
  return { text: n?.text ?? node, ...(ref === undefined ? {} : { ref }) };
}

export function detailOf(a: Assessment, summary: string, approver: boolean): Record<string, unknown> {
  const o = outcomeFor(a);
  const nodeIds = [...o.path.map((p) => p.node), ...o.unreached];
  const nodes = nodeIds.filter((n) => n !== "P2" && n !== "Q3A").map((node) => {
    const st = a.answers[node];
    const step = o.path.find((p) => p.node === node);
    const cites = (st?.citations ?? []).map((c) => ({ ...c, verified: verifyQuote(c, a.items).ok }));
    return { node, ...questionText(node), reached: step !== undefined, derived: step?.derived ?? false, effective: step?.answer, proposed: st?.proposed, rulesAnswer: st?.rulesAnswer, source: st?.proposedSource, rationale: st?.rationale, citations: cites, final: st?.final, finalSource: st?.finalSource, overrideReason: st?.overrideReason, decidedBy: st?.decidedBy };
  });
  return {
    key: a.epicKey, summary, rev: a.rev, status: a.status, chip: chipFor(a), stale: isStale(a), outcome: o.outcome, label: o.label, outsidePccp: o.outsidePccp, pendingAttestation: o.pendingAttestation, incompleteAt: o.incompleteAt,
    matchedModId: a.matchedModId, nodes, attestItems, svAttested: a.answers.SV?.finalSource === "ra_attest", approvedBy: a.approvedBy, approvedAt: a.approvedAt, clearanceRef: a.clearanceRef,
    audit: a.audit.slice(-12), approver, graphVersion: decisionGraph.graphVersion, signoff: decisionGraph.signoff.status,
    obligations: o.outcome === "WITHIN_PCCP" ? protocolObligations : [], version: a.version,
  };
}
