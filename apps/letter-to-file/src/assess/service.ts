import { CoreError, type Clock, type JiraClient, type KvStore } from "../core.js";
import { glucoguide } from "../data/glucoguide.js";
import { computeGate, type GateEpic, type GateResult } from "../engine/gate.js";
import { hashEvidence, type EvidenceItem } from "../engine/hash.js";
import { decisionGraph, type AnswerValue, type OutcomeCode, type OutcomeResult } from "../engine/outcome.js";
import { buildPack, type Pack, type PackStructure } from "../evidence/pack.js";
import { search, setProperty } from "../jira/api.js";
import { attestItems, outcomeOf, screenPack, type AnswerState } from "./compose.js";
import { gatherEpic } from "./gather.js";

export type Status = "proposed" | "in_review" | "approved";
export interface Assessment {
  epicKey: string; rev: number; status: Status; evidenceHash: string; currentHash: string; version?: string;
  items: EvidenceItem[]; structure: PackStructure; matchedModId?: string; answers: Record<string, AnswerState>;
  clearanceRef?: string; approvedBy?: string; approvedAt?: string; createdAt: string; audit: { at: string; by: string; event: string }[];
}
export interface Ctx { jira: JiraClient; kv: KvStore; clock: Clock }
export const PROJECT_KEY = "GLUCO";

export const aKey = (epicKey: string): string => `a:${epicKey}`;
export const loadAssessment = (ctx: Ctx, epicKey: string): Promise<Assessment | undefined> => ctx.kv.get<Assessment>(aKey(epicKey));
export const saveAssessment = (ctx: Ctx, a: Assessment): Promise<void> => ctx.kv.set(aKey(a.epicKey), a);

export async function packHash(pack: Pack): Promise<string> {
  return hashEvidence({ items: pack.items, structure: pack.structure, deviceId: glucoguide.id, pccpVersion: glucoguide.pccpVersion, graphVersion: decisionGraph.graphVersion });
}

export interface Live { pack: Pack; hash: string; version?: string; projectKey: string }
export async function liveEvidence(ctx: Ctx, epicKey: string): Promise<Live> {
  const g = await gatherEpic(ctx.jira, epicKey);
  const pack = buildPack(g.raw);
  return { pack, hash: await packHash(pack), ...(g.version === undefined ? {} : { version: g.version }), projectKey: g.projectKey };
}

const audit = (ctx: Ctx, by: string, event: string): { at: string; by: string; event: string } => ({ at: ctx.clock.now().toISOString(), by, event });

/** Create the next revision from the keyword baseline (Re-assess, first assessment, or seed). */
export async function assessEpic(ctx: Ctx, epicKey: string, by: string, live?: Live): Promise<Assessment> {
  const l = live ?? await liveEvidence(ctx, epicKey);
  const prev = await loadAssessment(ctx, epicKey);
  const s = screenPack(l.pack);
  const a: Assessment = {
    epicKey, rev: (prev?.rev ?? 0) + 1, status: "proposed", evidenceHash: l.hash, currentHash: l.hash, ...(l.version === undefined ? {} : { version: l.version }),
    items: l.pack.items, structure: l.pack.structure, ...(s.matchedModId === undefined ? {} : { matchedModId: s.matchedModId }), answers: s.answers,
    createdAt: ctx.clock.now().toISOString(), audit: [...(prev?.audit ?? []).slice(-30), audit(ctx, by, `Assessed (rev ${(prev?.rev ?? 0) + 1}, keyword baseline)`)],
  };
  await saveAssessment(ctx, a);
  return a;
}

export const outcomeFor = (a: Assessment): OutcomeResult => outcomeOf(a.answers, a.matchedModId);
export const isStale = (a: Assessment): boolean => a.evidenceHash !== a.currentHash;

export type ChipState = "none" | "awaiting_attestation" | "awaiting_ra" | "in_review" | "approved" | "stale";
export function chipFor(a: Assessment | undefined): ChipState {
  if (a === undefined) return "none";
  if (isStale(a)) return "stale";
  if (a.status === "approved") return "approved";
  if (outcomeFor(a).pendingAttestation) return "awaiting_attestation";
  return a.status === "in_review" ? "in_review" : "awaiting_ra";
}

export function gateEpic(a: Assessment | undefined, key: string, summary?: string): GateEpic {
  if (a === undefined) return { key, ...(summary === undefined ? {} : { summary }), stale: false };
  const o = outcomeFor(a);
  return { key, ...(summary === undefined ? {} : { summary }), status: a.status, stale: isStale(a), outcome: o.outcome, ...(a.clearanceRef === undefined ? {} : { clearanceRef: a.clearanceRef }), pendingAttestation: o.pendingAttestation };
}

export async function epicsOfVersion(ctx: Ctx, version: string): Promise<{ key: string; summary: string }[]> {
  const issues = await search(ctx.jira, `project = ${PROJECT_KEY} AND issuetype = Epic AND fixVersion = "${version}" ORDER BY key ASC`, ["summary"]);
  return issues.map((i) => ({ key: i.key, summary: String((i.fields as { summary?: string }).summary ?? "") }));
}

export async function releaseIssueOf(ctx: Ctx, version: string): Promise<string | undefined> {
  const issues = await search(ctx.jira, `project = ${PROJECT_KEY} AND issuetype = Release AND fixVersion = "${version}"`, ["summary"], 1);
  return issues[0]?.key;
}

/** Recompute the release gate from stored assessments and write it to the Release issue property. */
export async function recomputeGate(ctx: Ctx, version: string): Promise<{ gate: GateResult; releaseKey?: string }> {
  const epics = await epicsOfVersion(ctx, version);
  const records = await Promise.all(epics.map((e) => loadAssessment(ctx, e.key)));
  const gate = computeGate(epics.map((e, i) => gateEpic(records[i], e.key, e.summary)), version);
  const releaseKey = await releaseIssueOf(ctx, version);
  if (releaseKey !== undefined) await setProperty(ctx.jira, releaseKey, "ltf.gate", { ok: gate.ok, message: gate.message, blocking: gate.blocking, computedAt: ctx.clock.now().toISOString(), graphVersion: decisionGraph.graphVersion });
  return { gate, ...(releaseKey === undefined ? {} : { releaseKey }) };
}

/** Re-hash one epic against live Jira data; true when its staleness changed. */
export async function refreshEpic(ctx: Ctx, epicKey: string): Promise<{ changed: boolean; version?: string; previous?: string }> {
  const a = await loadAssessment(ctx, epicKey);
  const live = await liveEvidence(ctx, epicKey);
  if (a === undefined) return { changed: false, ...(live.version === undefined ? {} : { version: live.version }) };
  const changed = a.currentHash !== live.hash || a.version !== live.version;
  const previous = a.version;
  if (changed) { a.currentHash = live.hash; if (live.version !== undefined) a.version = live.version; await saveAssessment(ctx, a); }
  return { changed, ...(live.version === undefined ? {} : { version: live.version }), ...(previous === undefined ? {} : { previous }) };
}

const need = <T>(v: T | undefined): T => { if (v === undefined) throw new CoreError({ code: "NOT_FOUND", message: "No assessment for this change yet. Press Re-assess." }); return v; };
const finalOf = (a: AnswerState): AnswerValue | undefined => a.final;

export async function acceptNode(ctx: Ctx, epicKey: string, node: string, by: string): Promise<void> {
  const a = need(await loadAssessment(ctx, epicKey));
  const st = a.answers[node];
  if (node === "SV" || st === undefined || (st.proposed !== "YES" && st.proposed !== "NO")) throw new CoreError({ code: "CANNOT_ACCEPT", message: "Only a clear YES or NO answer can be accepted. Override it instead." });
  a.answers[node] = { ...st, final: st.proposed, finalSource: "ra_accept", decidedBy: by, decidedAt: ctx.clock.now().toISOString() };
  a.status = "in_review"; a.audit.push(audit(ctx, by, `Accepted ${node}`));
  await saveAssessment(ctx, a);
}

export async function overrideNode(ctx: Ctx, epicKey: string, node: string, value: AnswerValue, reason: string, by: string): Promise<void> {
  const a = need(await loadAssessment(ctx, epicKey));
  if (node === "SV" || (value !== "YES" && value !== "NO") || reason.trim().length < 10) throw new CoreError({ code: "INVALID", message: "Override needs YES or NO and a reason of at least 10 characters." });
  a.answers[node] = { ...(a.answers[node] ?? {}), final: value, finalSource: "ra_override", overrideReason: reason.trim(), decidedBy: by, decidedAt: ctx.clock.now().toISOString() };
  a.status = "in_review"; a.audit.push(audit(ctx, by, `Overrode ${node} to ${value}`));
  await saveAssessment(ctx, a);
}

export async function attestSV(ctx: Ctx, epicKey: string, o: { ticked: string[]; cannot?: string }, by: string): Promise<void> {
  const a = need(await loadAssessment(ctx, epicKey));
  if (o.cannot !== undefined) {
    if (o.cannot.trim().length < 10) throw new CoreError({ code: "INVALID", message: "Give a reason of at least 10 characters." });
    a.answers.SV = { ...(a.answers.SV ?? {}), final: "NO", finalSource: "ra_attest", rationale: o.cannot.trim(), decidedBy: by, decidedAt: ctx.clock.now().toISOString() };
  } else {
    if (attestItems.some((i) => !o.ticked.includes(i))) throw new CoreError({ code: "INVALID", message: "Tick all four Section VI items to attest." });
    a.answers.SV = { ...(a.answers.SV ?? {}), final: "YES", finalSource: "ra_attest", attest: [...attestItems], decidedBy: by, decidedAt: ctx.clock.now().toISOString() };
  }
  a.status = "in_review"; a.audit.push(audit(ctx, by, "Section VI attested"));
  await saveAssessment(ctx, a);
}

export async function acceptAll(ctx: Ctx, epicKey: string, by: string): Promise<number> {
  const a = need(await loadAssessment(ctx, epicKey));
  let n = 0;
  for (const p of outcomeFor(a).path) {
    const st = a.answers[p.node];
    if (p.derived || p.node === "SV" || st === undefined || finalOf(st) !== undefined || (st.proposed !== "YES" && st.proposed !== "NO")) continue;
    a.answers[p.node] = { ...st, final: st.proposed, finalSource: "ra_accept", decidedBy: by, decidedAt: ctx.clock.now().toISOString() }; n += 1;
  }
  if (n > 0) { a.status = "in_review"; a.audit.push(audit(ctx, by, `Accepted ${n} answers`)); await saveAssessment(ctx, a); }
  return n;
}

/** Record RA acceptance: every reached answer needs a final YES/NO and Section VI must be attested. */
export async function recordAcceptance(ctx: Ctx, epicKey: string, by: string, clearanceRef?: string): Promise<Assessment> {
  const a = need(await loadAssessment(ctx, epicKey));
  if (isStale(a)) throw new CoreError({ code: "STALE", message: "The change text moved on since this assessment. Re-assess first." });
  const o = outcomeFor(a);
  if (o.outcome === "INCOMPLETE") throw new CoreError({ code: "INCOMPLETE", message: `Answer ${o.incompleteAt ?? "every question"} first.` });
  if (o.pendingAttestation) throw new CoreError({ code: "AWAITING_RA", message: "Attest FDA's extra checks (Section VI) first." });
  const missing = o.path.filter((p) => !p.derived && a.answers[p.node]?.final === undefined && p.node !== "SV");
  if (missing.length > 0) throw new CoreError({ code: "AWAITING_RA", message: `Accept or override: ${missing.map((m) => m.node).join(", ")}.` });
  a.status = "approved"; a.approvedBy = by; a.approvedAt = ctx.clock.now().toISOString();
  if (clearanceRef !== undefined && clearanceRef.trim() !== "") a.clearanceRef = clearanceRef.trim();
  a.audit.push(audit(ctx, by, "RA accepted"));
  await saveAssessment(ctx, a);
  return a;
}

export const outcomeLabels = decisionGraph.outcomes;
export type { OutcomeCode };
