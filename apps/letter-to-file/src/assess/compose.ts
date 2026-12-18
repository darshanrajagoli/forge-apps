import { glucoguide, type Device } from "../data/glucoguide.js";
import { computeOutcome, decisionGraph, type AnswerRecord, type OutcomeResult } from "../engine/outcome.js";
import type { Pack } from "../evidence/pack.js";
import { screen, type Citation, type ScreenResult } from "../rules/screen.js";

export type ProposedSource = "rules" | "rovo_agent" | "mcp_client" | "seed_fixture";
export interface AnswerState extends AnswerRecord {
  proposedSource?: ProposedSource;
  rulesAnswer?: "YES" | "NO" | "UNCLEAR";
  citations?: Citation[];
  citationState?: "verified" | "failed" | "none";
  overrideReason?: string;
  decidedBy?: string;
  decidedAt?: string;
}
export const attestItems: string[] = decisionGraph.nodes.SV?.attest ?? [];

/** Turn the keyword screen into stored answer states. */
export function answersFromScreen(result: ScreenResult): Record<string, AnswerState> {
  const out: Record<string, AnswerState> = {};
  for (const [node, a] of Object.entries(result.answers)) {
    out[node] = { proposed: a.answer, proposedSource: "rules", rulesAnswer: a.answer, rationale: a.rationale, citations: a.citations, citationState: a.citations.length > 0 ? "verified" : "none" };
  }
  return out;
}

export function pccpOf(device: Device | null): { modifications: { id: string; bounds: { id: string }[] }[] } | null {
  return device === null ? null : { modifications: device.modifications.map((m) => ({ id: m.id, bounds: m.bounds.map((b) => ({ id: b.id })) })) };
}

/** The deterministic outcome for stored answers. */
export function outcomeOf(answers: Record<string, AnswerState>, matchedModId: string | undefined, device: Device | null = glucoguide): OutcomeResult {
  return computeOutcome(decisionGraph, pccpOf(device), answers, matchedModId);
}

/** Screen a pack and return answers plus the provisional outcome. */
export function screenPack(pack: Pack, device: Device | null = glucoguide): { answers: Record<string, AnswerState>; matchedModId?: string; outcome: OutcomeResult } {
  const result = screen(pack, device);
  const answers = answersFromScreen(result);
  return { answers, ...(result.matchedModId === undefined ? {} : { matchedModId: result.matchedModId }), outcome: outcomeOf(answers, result.matchedModId, device) };
}

/** Add a Section VI attestation (YES, all four items ticked) for a named person. */
export function withAttestation(answers: Record<string, AnswerState>, by: string, at: string): Record<string, AnswerState> {
  return { ...answers, SV: { ...(answers.SV ?? {}), final: "YES", finalSource: "ra_attest", attest: [...attestItems], decidedBy: by, decidedAt: at } };
}
