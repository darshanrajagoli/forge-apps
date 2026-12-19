import { buildLetter } from "../assess/letter.js";
import { CoreError, createQuota, type Clock, type KvStore } from "../core.js";
import { screenPack, outcomeOf, type AnswerState } from "../assess/compose.js";
import { assessEpic, chipFor, isStale, loadAssessment, outcomeFor, saveAssessment, type Ctx, type Live } from "../assess/service.js";
import { verifyQuote } from "../assess/verify.js";
import { glucoguide } from "../data/glucoguide.js";
import type { AnswerValue } from "../engine/outcome.js";
import { decisionGraph } from "../engine/outcome.js";
import { buildPack } from "../evidence/pack.js";
import type { ListInput, SubmitInput } from "./schema.js";

export interface Deps {
  kv: KvStore; clock: Clock; ctx: Ctx;
  resolveEpic(issueKey: string): Promise<string | undefined>;
  live(epicKey: string): Promise<Live>;
  epics(version: string | undefined): Promise<{ key: string; summary: string }[]>;
  afterWrite(version: string | undefined): Promise<void>;
}
export const DISCLAIMER = "Decision support. The regulatory lead decides. Fictional sample devices. Not an FDA-validated system.";
const INSTRUCTIONS = "Answer every listed nodeId (bounds only for the matched modification). Quote evidence verbatim (12-200 chars) with the item key. Use UNCLEAR when evidence is missing. You propose; the regulatory lead decides. Ask the person to confirm before submitting.";
const SHAPE = 'answersJson is a JSON list of objects with exactly these fields: nodeId, answer (YES, NO or UNCLEAR), rationale, citations (a list of objects with exactly key and quote). Example: [{"nodeId":"Q1","answer":"NO","rationale":"Not a security-only change.","citations":[{"key":"GLUCO-26#summary","quote":"retraining of the dosing model"}]}]';
const ANSWER_FIELDS = ["nodeId", "answer", "rationale", "citations"];
const CITE_FIELDS = ["key", "quote"];
const BASE_NODES = ["Q1", "Q2", "Q3A.1", "Q3A.2", "Q3A.3", "Q3B", "Q4"];
const denied = (): CoreError => new CoreError({ code: "NOT_FOUND_OR_FORBIDDEN", message: "Issue not found or access denied" });

function nodeText(node: string): string {
  const m = /^P2\.(M\d)\.(B\d)$/.exec(node);
  if (m !== null) return `Does the change stay within this bound of the agreed change plan: ${glucoguide.modifications.find((x) => x.id === m[1])?.bounds.find((b) => b.id === m[2])?.text ?? node}?`;
  return decisionGraph.nodes[node]?.text ?? node;
}

/** One answer for the first question, quoting the first evidence item: shows the exact shape the submit tool expects. */
function exampleFor(nodes: string[], items: { key: string; text: string }[]): string {
  const first = items.find((i) => i.text.trim().length >= 12);
  const quote = first === undefined ? undefined : first.text.trim().slice(0, 40).trim();
  return JSON.stringify([{ nodeId: nodes[0] ?? "Q1", answer: "UNCLEAR", rationale: "Short reason.", citations: first === undefined || quote === undefined || quote.length < 12 ? [] : [{ key: first.key, quote }] }]);
}

export async function checkChange(d: Deps, input: { issueKey: string; proposedChange?: string }): Promise<unknown> {
  const epicKey = await d.resolveEpic(input.issueKey);
  if (epicKey === undefined) throw denied();
  const live = await d.live(epicKey);
  const stored = await loadAssessment(d.ctx, epicKey);
  const pack = input.proposedChange === undefined ? live.pack : { ...live.pack, items: [...live.pack.items, { key: "PROPOSED#description", text: input.proposedChange }] };
  const s = screenPack(pack);
  const mod = glucoguide.modifications.find((m) => m.id === s.matchedModId);
  const nodes = [...(s.matchedModId === undefined ? ["P1"] : ["P1", ...(mod?.bounds ?? []).map((b) => `P2.${mod?.id}.${b.id}`)]), ...BASE_NODES];
  let chars = 0;
  const items = pack.items.filter((i) => (chars += i.text.length) <= 48000);
  return {
    disclaimer: DISCLAIMER, epicKey, evidenceHash: live.hash,
    assessment: stored === undefined ? { status: "none" } : { status: stored.status, stale: isStale(stored) || stored.evidenceHash !== live.hash, outcome: outcomeFor(stored).outcome },
    rulesScreen: { outcome: s.outcome.outcome, label: s.outcome.label, outsidePccp: s.outcome.outsidePccp, path: s.outcome.path },
    questions: nodes.map((nodeId) => ({ nodeId, text: nodeText(nodeId), allowed: ["YES", "NO", "UNCLEAR"] })),
    pccp: { modifications: glucoguide.modifications.map((m) => ({ id: m.id, title: m.title, bounds: m.bounds.map((b) => ({ id: b.id, text: b.text })) })) },
    evidence: { items, truncated: items.length < pack.items.length },
    submit: { tool: "submit_assessment", instructions: INSTRUCTIONS, answerShape: SHAPE, answersExample: exampleFor(nodes, items) },
    openQuestionsForRA: ["Section VI (FDA's extra checks) is attested by the regulatory lead, never by a tool."],
  };
}

export async function listUnassessed(d: Deps, input: ListInput): Promise<unknown> {
  const epics = await d.epics(input.version);
  const rows = await Promise.all(epics.map(async (e) => {
    const a = await loadAssessment(d.ctx, e.key);
    const chip = chipFor(a);
    const state = chip === "none" ? "none" : chip === "stale" ? "stale" : chip === "approved" ? (a !== undefined && outcomeFor(a).outcome === "NEEDS_510K" && a.clearanceRef === undefined ? "needs_510k_open" : "done") : "awaiting_ra";
    return { epicKey: e.key, summary: e.summary, state, ...(a === undefined ? {} : { outcome: outcomeFor(a).outcome }) };
  }));
  return rows.filter((r) => r.state !== "done").slice(0, 50);
}

export async function explainDecision(d: Deps, input: { epicKey: string }): Promise<unknown> {
  const epicKey = await d.resolveEpic(input.epicKey);
  const a = epicKey === undefined ? undefined : await loadAssessment(d.ctx, epicKey);
  if (a === undefined) throw denied();
  const o = outcomeFor(a);
  const summary = a.items.find((i) => i.key === `${a.epicKey}#summary`)?.text ?? a.epicKey;
  return {
    ...(a.status === "approved" && !isStale(a) ? { letterToFile: buildLetter(a, summary).markdown } : {}),
    disclaimer: DISCLAIMER, epicKey: a.epicKey, outcome: o.label, status: a.status, stale: isStale(a), approvedBy: a.approvedBy, graphVersion: decisionGraph.graphVersion, signoff: decisionGraph.signoff.status,
    path: o.path.map((p) => ({ nodeId: p.node, answer: p.answer, ...(p.node === "SV" ? { meaning: p.answer === "YES" ? "attested: no extra factor applies" : p.answer === "NO" ? "not attested: likely needs 510(k)" : "not yet attested by the regulatory lead" } : {}), source: a.answers[p.node]?.finalSource ?? a.answers[p.node]?.proposedSource, rationale: a.answers[p.node]?.rationale, citations: a.answers[p.node]?.citations ?? [] })),
  };
}

interface RawAnswer { nodeId?: unknown; answer?: unknown; rationale?: unknown; citations?: unknown }
export async function submitAssessment(d: Deps, input: SubmitInput): Promise<unknown> {
  if (input.confirmedByUser !== true) throw new CoreError({ code: "CONFIRMATION_REQUIRED", message: "Show the person these answers and ask them to confirm before submitting. Then call again with confirmedByUser true." });
  const existing = await loadAssessment(d.ctx, input.epicKey);
  if (existing?.status === "in_review" && existing.evidenceHash === existing.currentHash) throw new CoreError({ code: "IN_REVIEW", message: "The regulatory lead is already reviewing this change. Ask them to re-assess instead." });
  let parsed: unknown;
  try { parsed = JSON.parse(input.answersJson); } catch { throw new CoreError({ code: "VALIDATION", message: "answersJson is not valid JSON" }); }
  if (!Array.isArray(parsed) || parsed.length === 0 || parsed.length > 30) throw new CoreError({ code: "VALIDATION", message: "answersJson must be a list of 1 to 30 answers" });
  const valid = new Set(["P1", ...BASE_NODES, "SV", ...glucoguide.modifications.flatMap((m) => m.bounds.map((b) => `P2.${m.id}.${b.id}`))]);
  const seen = new Set<string>();
  const answers = (parsed as RawAnswer[]).map((r) => {
    if (r === null || typeof r !== "object" || Array.isArray(r)) throw new CoreError({ code: "VALIDATION", message: `Each answer must be an object. ${SHAPE}` });
    const extra = Object.keys(r).filter((k) => !ANSWER_FIELDS.includes(k));
    if (extra.length > 0) throw new CoreError({ code: "VALIDATION", message: `Unknown field ${extra.join(", ")}. Expected fields: ${ANSWER_FIELDS.join(", ")}. ${SHAPE}` });
    for (const c of Array.isArray(r.citations) ? r.citations : []) {
      const bad = c !== null && typeof c === "object" ? Object.keys(c).filter((k) => !CITE_FIELDS.includes(k)) : ["(not an object)"];
      if (bad.length > 0) throw new CoreError({ code: "VALIDATION", message: `Unknown citation field ${bad.join(", ")}. Expected fields: ${CITE_FIELDS.join(", ")}. ${SHAPE}` });
    }
    if (typeof r.nodeId !== "string" || !valid.has(r.nodeId) || seen.has(r.nodeId)) throw new CoreError({ code: "VALIDATION", message: `Unknown or duplicate nodeId: ${String(r.nodeId)}. ${SHAPE}` });
    seen.add(r.nodeId);
    if (r.answer !== "YES" && r.answer !== "NO" && r.answer !== "UNCLEAR") throw new CoreError({ code: "VALIDATION", message: `${r.nodeId}: answer must be YES, NO or UNCLEAR` });
    const cites = Array.isArray(r.citations) ? r.citations : [];
    if (cites.length > 5) throw new CoreError({ code: "VALIDATION", message: `${r.nodeId}: at most 5 citations` });
    return { nodeId: r.nodeId, answer: r.answer as AnswerValue, rationale: String(r.rationale ?? "").slice(0, 400), citations: cites.map((c) => ({ key: String((c as { key?: unknown }).key ?? ""), quote: String((c as { quote?: unknown }).quote ?? "") })) };
  });
  const epicKey = await d.resolveEpic(input.epicKey);
  if (epicKey === undefined) throw denied();
  const q = await createQuota(d.kv, d.clock).take(`submit:${epicKey}`, { perDay: 40 });
  if (!q.ok) throw new CoreError({ code: "QUOTA_EXCEEDED", message: "Too many submissions for this change today. Screening still works." });
  const live = await d.live(epicKey);
  if (live.hash !== input.evidenceHash) throw new CoreError({ code: "STALE_EVIDENCE", message: "The evidence changed. Call check_change again and answer from the new evidence." });
  let a = await loadAssessment(d.ctx, epicKey);
  if (a?.status === "approved" && !isStale(a)) throw new CoreError({ code: "ALREADY_APPROVED", message: "The regulatory lead already accepted this assessment." });
  if (a === undefined || a.evidenceHash !== live.hash) a = await assessEpic(d.ctx, epicKey, "Coding assistant", live);
  if (input.matchedModificationId !== undefined) a.matchedModId = input.matchedModificationId;
  const report = answers.map((r) => {
    if (r.nodeId === "SV") return { nodeId: r.nodeId, stored: "UNCLEAR", note: "Section VI is attested by the regulatory lead." };
    const checks = r.citations.map((c) => verifyQuote(c, a.items).ok);
    const verified = checks.length > 0 && checks.every(Boolean);
    let stored: AnswerValue = r.answer;
    let rationale = r.rationale;
    let state: "verified" | "failed" | "none" = checks.length === 0 ? "none" : verified ? "verified" : "failed";
    if (r.answer === "YES" && !verified) { stored = "UNCLEAR"; rationale = "Citation not verified. Needs the regulatory lead."; state = "failed"; }
    const prev = a.answers[r.nodeId];
    const next: AnswerState = { ...(prev ?? {}), proposed: stored, proposedSource: "mcp_client", rationale, citations: r.citations, citationState: state };
    if (prev?.proposed !== stored) { delete next.final; delete next.finalSource; delete next.overrideReason; }
    a.answers[r.nodeId] = next;
    return { nodeId: r.nodeId, stored, citations: state };
  });
  a.status = "proposed";
  a.audit.push({ at: d.clock.now().toISOString(), by: "Coding assistant", event: `Proposal submitted${input.changeSummary === undefined ? "" : `: ${input.changeSummary}`}` });
  await saveAssessment(d.ctx, a);
  await d.afterWrite(a.version);
  const out = outcomeOf(a.answers, a.matchedModId);
  return { disclaimer: DISCLAIMER, epicKey, stored: true, perNode: report, provisionalOutcome: out.label, note: "A proposal only. The regulatory lead accepts or overrides each answer." };
}

export { screenPack, buildPack };
