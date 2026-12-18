import { CoreError, type Clock, type JiraClient, type KvStore } from "../core.js";
import { acceptAll, aKey, loadAssessment, outcomeFor, recomputeGate, saveAssessment, PROJECT_KEY, type Assessment, type Ctx } from "../assess/service.js";
import { attestItems, type AnswerState } from "../assess/compose.js";
import { priorityBySeverity } from "../data/severity.js";
import type { OutcomeCode } from "../engine/outcome.js";
import { adf, mapLimit, search, send, setProperty, type SearchIssue } from "../jira/api.js";
import { fxEpics, fxRisks, fxStories, versionNames } from "./fixtures.js";
import { seedAssess } from "./polish.js";
import { attachValidator, ensureInfra } from "./infra.js";

export interface Ledger { leadAccountId?: string; done: string[]; ids: Record<string, string>; projectId?: string; releaseTypeId?: string; finished?: boolean }
export const LEDGER_KEY = "seed:ledger";
export const stepNames = ["infra", "versions", "risks", "epics", "stories", "links", "history", "releases", "assess", "gate", "validator"] as const;
type Step = (typeof stepNames)[number];

export const expected: Record<number, OutcomeCode> = { 22: "LETTER_TO_FILE", 23: "LETTER_TO_FILE", 24: "CYBERSECURITY_ONLY", 25: "LETTER_TO_FILE", 26: "WITHIN_PCCP", 27: "NEEDS_510K" };
const SAMPLE_NOTE = "Sample data, fictional devices. Not for regulatory use.";

async function bulkCreate(jira: JiraClient, fields: unknown[]): Promise<string[]> {
  const r = await jira.post<{ issues: { key: string }[]; errors?: unknown[] }>("/rest/api/3/issue/bulk", { body: { issueUpdates: fields.map((f) => ({ fields: f })) } });
  if (r.issues.length !== fields.length) throw new CoreError({ code: "SEED_FAILED", message: `Bulk create returned ${r.issues.length} of ${fields.length} issues` });
  return r.issues.map((i) => i.key);
}

/**
 * Create only the fixtures that are not already in Jira. A step can be cut off after Jira
 * created its issues but before the ledger was saved; on the retry this finds those issues
 * by `match` and reuses them instead of creating a second copy.
 */
async function createOrReuse<T>(jira: JiraClient, jql: string, fixtures: T[], match: (f: T, i: SearchIssue) => boolean, fields: (f: T) => unknown): Promise<string[]> {
  const have = await search(jira, jql, ["summary", "parent", "fixVersions"], 300);
  const found = fixtures.map((f) => have.find((i) => match(f, i))?.key);
  const missing = fixtures.filter((_, n) => found[n] === undefined);
  const created = missing.length === 0 ? [] : await bulkCreate(jira, missing.map(fields));
  let c = 0;
  return found.map((k) => k ?? (created[c++] as string));
}

const summaryOf = (i: SearchIssue): string | undefined => (i.fields as { summary?: string }).summary;

async function transitionTo(jira: JiraClient, key: string, name: string): Promise<void> {
  const t = await jira.get<{ transitions: { id: string; name: string }[] }>(`/rest/api/3/issue/${key}/transitions`);
  const id = t.transitions.find((x) => x.name === name)?.id;
  if (id === undefined) return;
  await jira.post(`/rest/api/3/issue/${key}/transitions`, { body: { transition: { id } } });
}

async function statusOf(jira: JiraClient, key: string): Promise<string> {
  const r = await jira.get<{ fields: { status: { name: string } } }>(`/rest/api/3/issue/${key}`, { query: { fields: "status" } });
  return r.fields.status.name;
}

/** Accept every reached answer as a seed sample decision and attest Section VI when it is reached. */
export async function seedAccept(ctx: Ctx, a: Assessment, by: string, source: AnswerState["proposedSource"]): Promise<void> {
  await acceptAll(ctx, a.epicKey, by);
  const b = (await loadAssessment(ctx, a.epicKey)) as Assessment;
  if (outcomeFor(b).pendingAttestation) b.answers.SV = { ...(b.answers.SV ?? {}), final: "YES", finalSource: "ra_attest", attest: [...attestItems], decidedBy: by, decidedAt: ctx.clock.now().toISOString() };
  for (const st of Object.values(b.answers)) if (source !== undefined && st.proposedSource === "rules") st.proposedSource = source;
  b.status = "approved"; b.approvedBy = by; b.approvedAt = ctx.clock.now().toISOString(); b.audit.push({ at: b.approvedAt, by, event: "RA accepted (seed sample)" });
  await saveAssessment(ctx, b);
}

const runStep = async (ctx: Ctx, step: Step, L: Ledger): Promise<void> => {
  const { jira, clock } = ctx;
  const key = (id: number): string => L.ids[`i${id}`] ?? "";
  switch (step) {
    case "infra": { const r = await ensureInfra(jira, L.leadAccountId ?? ""); L.projectId = r.projectId; L.releaseTypeId = r.releaseTypeId; return; }
    case "versions": {
      const have = await jira.get<{ name: string }[]>(`/rest/api/3/project/${PROJECT_KEY}/versions`);
      const day = (d: number): string => { const t = structuredClone(clock.now()); t.setUTCDate(t.getUTCDate() + d); return t.toISOString().slice(0, 10); };
      for (const name of versionNames) {
        if (have.some((v) => v.name === name)) continue;
        await jira.post("/rest/api/3/version", { body: { name, projectId: Number(L.projectId), description: SAMPLE_NOTE, ...(name === "4.1" ? { released: true, releaseDate: day(-14) } : {}) } });
      }
      return;
    }
    case "risks": {
      const keys = await bulkCreate(jira, fxRisks.map((r) => ({ project: { key: PROJECT_KEY }, issuetype: { name: "Risk" }, summary: r.summary, description: adf(r.description), labels: r.labels, priority: { name: priorityBySeverity[r.severity] } })));
      fxRisks.forEach((r, i) => { L.ids[`i${r.id}`] = keys[i] as string; });
      return;
    }
    case "epics": {
      const keys = await createOrReuse(jira, `project = ${PROJECT_KEY} AND issuetype = Epic ORDER BY key ASC`, fxEpics,
        (e, i) => summaryOf(i) === e.summary && ((i.fields as { fixVersions?: { name: string }[] }).fixVersions ?? []).some((v) => v.name === e.version),
        (e) => ({ project: { key: PROJECT_KEY }, issuetype: { name: "Epic" }, summary: e.summary, description: adf(e.description), labels: e.labels, fixVersions: [{ name: e.version }] }));
      fxEpics.forEach((e, i) => { L.ids[`i${e.id}`] = keys[i] as string; });
      return;
    }
    case "stories": {
      const parents = [...new Set(fxStories.map((s) => key(s.epic)))].filter((k) => k !== "");
      const keys = await createOrReuse(jira, `project = ${PROJECT_KEY} AND issuetype = Story AND parent in (${parents.join(", ")}) ORDER BY key ASC`, fxStories,
        (s, i) => summaryOf(i) === s.summary && (i.fields as { parent?: { key: string } }).parent?.key === key(s.epic),
        (s) => ({ project: { key: PROJECT_KEY }, issuetype: { name: "Story" }, summary: s.summary, labels: s.labels, parent: { key: key(s.epic) } }));
      fxStories.forEach((s, i) => { L.ids[`i${s.id}`] = keys[i] as string; });
      return;
    }
    case "links": {
      const pairs = fxStories.flatMap((s) => s.risks.map((r) => [key(s.id), key(r)] as const));
      await mapLimit(pairs, 5, ([story, risk]) => send(jira, "POST", "/rest/api/3/issueLink", { type: { name: "Relates" }, inwardIssue: { key: story }, outwardIssue: { key: risk } }));
      return;
    }
    case "history": {
      for (const r of fxRisks) if (r.changedTo !== undefined) await jira.put(`/rest/api/3/issue/${key(r.id)}`, { body: { fields: { priority: { name: priorityBySeverity[r.changedTo] } } } });
      return;
    }
    case "releases": {
      const existing = await search(jira, `project = ${PROJECT_KEY} AND issuetype = Release ORDER BY key ASC`, ["summary"]);
      for (const v of ["4.1", "4.2"]) {
        let rk = existing.find((i) => (i.fields as { summary?: string }).summary === `Release ${v}`)?.key;
        if (rk === undefined && v === "4.1" && existing[0] !== undefined) rk = existing.find((i) => !String((i.fields as { summary?: string }).summary).startsWith("Release 4."))?.key;
        const fields = { summary: `Release ${v}`, description: adf(SAMPLE_NOTE), fixVersions: [{ name: v }] };
        if (rk === undefined) rk = (await bulkCreate(jira, [{ project: { key: PROJECT_KEY }, issuetype: { name: "Release" }, ...fields }]))[0] as string;
        else await jira.put(`/rest/api/3/issue/${rk}`, { body: { fields } });
        L.ids[`rel${v}`] = rk;
        if (v === "4.1") await setProperty(jira, rk, "ltf.gate", { ok: true, message: "seed", blocking: [], computedAt: clock.now().toISOString(), graphVersion: "1.0.0" });
        const st = await statusOf(jira, rk);
        if (st === "Planned") await transitionTo(jira, rk, "Cut RC");
        if (v === "4.1" && st !== "Released") await transitionTo(jira, rk, "Release");
      }
      return;
    }
    case "assess": {
      for (const e of fxEpics) {
        const a = await seedAssess(ctx, key(e.id), e.id);
        if (e.version === "4.1") { await seedAccept(ctx, a, "Sample regulatory lead", "seed_fixture"); continue; }
        const got = outcomeFor(a).outcome;
        const want = expected[e.id];
        if (want !== undefined && got !== want) throw new CoreError({ code: "SEED_GOLDEN_MISMATCH", message: `Epic ${e.id}: expected ${want}, got ${got}` });
        if (e.id !== 27) await seedAccept(ctx, a, "Sample regulatory lead", undefined);
      }
      return;
    }
    case "gate": { await recomputeGate(ctx, "4.1"); await recomputeGate(ctx, "4.2"); return; }
    case "validator": { await attachValidator(jira); return; }
  }
};

export interface SeedStatus { done: string[]; remaining: string[]; finished: boolean; error?: string }

/** Run the remaining seed steps until the time budget is spent. Resumable and safe to call repeatedly. */
export async function runSeed(jira: JiraClient, kv: KvStore, clock: Clock, budgetMs: number, leadAccountId?: string): Promise<SeedStatus> {
  const ctx: Ctx = { jira, kv, clock };
  const L = (await kv.get<Ledger>(LEDGER_KEY)) ?? { done: [], ids: {} };
  if (L.leadAccountId === undefined && leadAccountId !== undefined) L.leadAccountId = leadAccountId;
  const startedAt = clock.now().getTime();
  try {
    for (const step of stepNames) {
      if (L.done.includes(step)) continue;
      if (clock.now().getTime() - startedAt > budgetMs) break;
      await runStep(ctx, step, L);
      L.done.push(step);
      await kv.set(LEDGER_KEY, L);
    }
  } catch (e) {
    await kv.set(LEDGER_KEY, L);
    return { done: L.done, remaining: stepNames.filter((s) => !L.done.includes(s)), finished: false, error: e instanceof Error ? e.message : "Seed failed" };
  }
  const remaining = stepNames.filter((s) => !L.done.includes(s));
  if (remaining.length === 0 && L.finished !== true) { L.finished = true; await kv.set(LEDGER_KEY, L); }
  return { done: L.done, remaining, finished: remaining.length === 0 };
}

export { aKey };
