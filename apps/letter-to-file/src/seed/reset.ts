import { adfToText } from "../core.js";
import { priorityBySeverity } from "../data/severity.js";
import { isStale, loadAssessment, outcomeFor, recomputeGate, releaseIssueOf, PROJECT_KEY, type Assessment, type Ctx } from "../assess/service.js";
import { adf, mapLimit, search, send } from "../jira/api.js";
import { fxEpics, fxRisks, fxStories } from "./fixtures.js";
import { seedAccept, expected, type Ledger } from "./seeder.js";
import { seedAssess } from "./polish.js";

interface Fields { summary?: string; description?: unknown; labels?: string[]; priority?: { name?: string }; fixVersions?: { name: string }[]; issuelinks?: { id: string; type?: { name?: string }; inwardIssue?: { key: string }; outwardIssue?: { key: string } }[] }

/** Put the whole sample site back to the post-seed state: every seeded issue's fields and links, the release status, and fresh assessments. Jira's own history (for example priority edits) cannot be erased. */
export async function resetLoop(ctx: Ctx): Promise<{ ok: boolean; notes: string[] }> {
  const L = await ctx.kv.get<Ledger>("seed:ledger");
  if (L?.finished !== true) return { ok: false, notes: ["Seed first."] };
  const notes: string[] = [];
  const key = (id: number): string => L.ids[`i${id}`] ?? "";

  // 1. Restore fields of every seeded issue (one search, then only the differences are written).
  const want = new Map<string, { summary: string; description?: string; labels: string[]; priority?: string; version?: string }>();
  for (const r of fxRisks) want.set(key(r.id), { summary: r.summary, description: r.description, labels: r.labels, priority: priorityBySeverity[r.changedTo ?? r.severity] });
  for (const e of fxEpics) want.set(key(e.id), { summary: e.summary, description: e.description, labels: e.labels, version: e.version });
  for (const s of fxStories) want.set(key(s.id), { summary: s.summary, labels: s.labels });
  const issues = await search(ctx.jira, `project = ${PROJECT_KEY} ORDER BY key ASC`, ["summary", "description", "labels", "priority", "fixVersions", "issuelinks"], 300);
  const byKey = new Map(issues.map((i) => [i.key, i.fields as Fields]));
  let fixed = 0;
  await mapLimit([...want.entries()], 5, async ([k, w]) => {
    const f = byKey.get(k);
    if (f === undefined) { notes.push(`${k} is missing`); return; }
    const out: Record<string, unknown> = {};
    if ((f.summary ?? "") !== w.summary) out.summary = w.summary;
    if (w.description !== undefined && adfToText(f.description).trim() !== w.description.trim()) out.description = adf(w.description);
    if ([...(f.labels ?? [])].sort().join(",") !== [...w.labels].sort().join(",")) out.labels = w.labels;
    if (w.priority !== undefined && f.priority?.name !== w.priority) out.priority = { name: w.priority };
    if (w.version !== undefined && (f.fixVersions ?? []).map((v) => v.name).join(",") !== w.version) out.fixVersions = [{ name: w.version }];
    if (Object.keys(out).length === 0) return;
    await send(ctx.jira, "PUT", `/rest/api/3/issue/${k}`, { fields: out });
    fixed += 1;
  });
  notes.push(`restored ${fixed} issue${fixed === 1 ? "" : "s"}`);

  // 2. Links between stories and risks: add the missing ones, remove extra ones between sample issues.
  const wantPairs = new Set(fxStories.flatMap((s) => s.risks.map((r) => `${key(s.id)}>${key(r)}`)));
  const have = new Map<string, string>();
  for (const s of fxStories) for (const l of byKey.get(key(s.id))?.issuelinks ?? []) {
    const other = l.outwardIssue?.key ?? l.inwardIssue?.key;
    if (other !== undefined && fxRisks.some((r) => key(r.id) === other)) have.set(`${key(s.id)}>${other}`, l.id);
  }
  for (const pair of wantPairs) if (!have.has(pair)) { const [a, b] = pair.split(">"); await send(ctx.jira, "POST", "/rest/api/3/issueLink", { type: { name: "Relates" }, inwardIssue: { key: a }, outwardIssue: { key: b } }); notes.push("link restored"); }
  for (const [pair, id] of have) if (!wantPairs.has(pair)) { await send(ctx.jira, "DELETE", `/rest/api/3/issueLink/${id}`, undefined); notes.push("extra link removed"); }

  // 3. Release 4.2 back to Release Candidate.
  const rel = await releaseIssueOf(ctx, "4.2");
  if (rel !== undefined) {
    const names = async (): Promise<{ id: string; name: string }[]> => (await ctx.jira.get<{ transitions: { id: string; name: string }[] }>(`/rest/api/3/issue/${rel}/transitions`)).transitions;
    const reopen = (await names()).find((x) => x.name === "Reopen")?.id;
    if (reopen !== undefined) { await send(ctx.jira, "POST", `/rest/api/3/issue/${rel}/transitions`, { transition: { id: reopen } }); notes.push("reopened"); }
    const cut = (await names()).find((x) => x.name === "Cut RC")?.id;
    if (cut !== undefined) await send(ctx.jira, "POST", `/rest/api/3/issue/${rel}/transitions`, { transition: { id: cut } });
  }

  // 4. Fresh assessments from the restored data (revision numbers start again), signed by the sample lead except the one change that waits.
  const release42 = fxEpics.filter((e) => e.version === "4.2");
  await mapLimit(release42, 3, async (e) => {
    const a = await seedAssess(ctx, key(e.id), e.id, true);
    const got = outcomeFor(a).outcome;
    if (expected[e.id] !== undefined && got !== expected[e.id]) notes.push(`${key(e.id)}: expected ${expected[e.id]}, got ${got}`);
    if (e.id !== 27) await seedAccept(ctx, a, "Sample regulatory lead", undefined);
  });
  for (const e of fxEpics.filter((x) => x.version === "4.1")) {
    const a = await loadAssessment(ctx, key(e.id));
    if (a !== undefined && !isStale(a) && a.status === "approved") continue;
    const fresh: Assessment = await seedAssess(ctx, key(e.id), e.id, true);
    await seedAccept(ctx, fresh, "Sample regulatory lead", "seed_fixture");
  }
  await recomputeGate(ctx, "4.1"); await recomputeGate(ctx, "4.2"); await recomputeGate(ctx, "4.3");
  return { ok: notes.every((n) => !n.includes("expected")), notes };
}
