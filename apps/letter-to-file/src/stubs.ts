import { forgeJira, forgeKv, systemClock } from "./core.js";
import { loadAssessment, recomputeGate, refreshEpic, PROJECT_KEY, type Ctx } from "./assess/service.js";

interface IssueEvent { issue?: { key?: string; fields?: { issuetype?: { name?: string }; project?: { key?: string }; parent?: { key?: string } } } }
interface Linked { fields: { issuelinks?: { inwardIssue?: { key: string }; outwardIssue?: { key: string } }[]; parent?: { key: string }; fixVersions?: { name: string }[] } }

async function refreshAndGate(ctx: Ctx, epicKey: string): Promise<void> {
  const assessed = (await loadAssessment(ctx, epicKey)) !== undefined;
  if (assessed) {
    const r = await refreshEpic(ctx, epicKey);
    if (r.changed) for (const v of new Set([r.version, r.previous])) if (v !== undefined) await recomputeGate(ctx, v);
    return;
  }
  const issue = await ctx.jira.get<Linked>(`/rest/api/3/issue/${epicKey}`, { query: { fields: "fixVersions" } });
  for (const v of issue.fields.fixVersions ?? []) await recomputeGate(ctx, v.name);
}

/** Issue event accelerator: re-hash the affected change and recompute its release gate (the release view and the validator also check). */
export async function onIssueEvent(event: IssueEvent): Promise<void> {
  const f = event.issue?.fields;
  if (f?.project?.key !== PROJECT_KEY || event.issue?.key === undefined) return;
  const ctx: Ctx = { jira: await forgeJira("app"), kv: forgeKv(), clock: systemClock };
  const type = f.issuetype?.name;
  const epics = new Set<string>();
  if (type === "Epic") epics.add(event.issue.key);
  else if (type === "Story" && f.parent?.key !== undefined) epics.add(f.parent.key);
  else if (type === "Risk") {
    const risk = await ctx.jira.get<Linked>(`/rest/api/3/issue/${event.issue.key}`, { query: { fields: "issuelinks" } });
    for (const l of risk.fields.issuelinks ?? []) {
      const sk = l.inwardIssue?.key ?? l.outwardIssue?.key;
      if (sk === undefined) continue;
      const parent = (await ctx.jira.get<Linked>(`/rest/api/3/issue/${sk}`, { query: { fields: "parent" } })).fields.parent?.key;
      if (parent !== undefined) epics.add(parent);
    }
  }
  for (const key of epics) await refreshAndGate(ctx, key);
}

/** The seed runs through the Seed demo button in slices; no queue consumer is needed. */
export async function seedConsumer(): Promise<void> { return; }
