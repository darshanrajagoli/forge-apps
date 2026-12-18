import { describe, expect, it } from "vitest";
import { fixedClock, memoryKv, type JiraClient } from "../src/core.js";
import { loadAssessment, isStale, outcomeFor, recomputeGate, type Ctx } from "../src/assess/service.js";
import { priorityBySeverity } from "../src/data/severity.js";
import { adf } from "../src/jira/api.js";
import { fxEpics, fxRisks, fxStories } from "../src/seed/fixtures.js";
import { resetLoop } from "../src/seed/reset.js";
import { seedAccept, type Ledger } from "../src/seed/seeder.js";
import { seedAssess } from "../src/seed/polish.js";

interface Issue { key: string; type: string; fields: Record<string, unknown> }
const K = (id: number): string => `GLUCO-${id}`;

/** A small in-memory Jira holding the seeded sample project, enough for the reset to read and write. */
function fakeSite(): { jira: JiraClient; issues: Map<string, Issue>; gates: Record<string, unknown>; linkId: () => number } {
  const issues = new Map<string, Issue>();
  const gates: Record<string, unknown> = {};
  let link = 1000;
  const links: { id: string; a: string; b: string }[] = [];
  const add = (key: string, type: string, fields: Record<string, unknown>): void => { issues.set(key, { key, type, fields: { project: { key: "GLUCO" }, ...fields } }); };
  for (const r of fxRisks) add(K(r.id), "Risk", { summary: r.summary, description: adf(r.description), labels: r.labels, priority: { name: priorityBySeverity[r.changedTo ?? r.severity] } });
  for (const e of fxEpics) add(K(e.id), "Epic", { summary: e.summary, description: adf(e.description), labels: e.labels, fixVersions: [{ name: e.version }] });
  for (const s of fxStories) { add(K(s.id), "Story", { summary: s.summary, labels: s.labels, parent: { key: K(s.epic) } }); for (const r of s.risks) links.push({ id: String(link++), a: K(s.id), b: K(r) }); }
  add("GLUCO-60", "Release", { summary: "Release 4.2", fixVersions: [{ name: "4.2" }] });
  const withLinks = (i: Issue): Issue => ({ ...i, fields: { ...i.fields, issuelinks: links.filter((l) => l.a === i.key || l.b === i.key).map((l) => ({ id: l.id, type: { name: "Relates" }, ...(l.a === i.key ? { outwardIssue: { key: l.b, fields: { issuetype: { name: issues.get(l.b)?.type } } } } : { inwardIssue: { key: l.a, fields: { issuetype: { name: issues.get(l.a)?.type } } } }) })) } });
  const histories = (key: string): unknown => {
    const r = fxRisks.find((x) => K(x.id) === key);
    return r?.changedTo === undefined ? [] : [{ created: "2026-12-09T09:00:00.000+0000", items: [{ field: "priority", fromString: priorityBySeverity[r.severity], toString: priorityBySeverity[r.changedTo] }] }];
  };
  const read = (path: string): unknown => {
    if (path.endsWith("/versions")) return [{ name: "4.1", released: true, releaseDate: "2026-11-25" }, { name: "4.2", released: false }, { name: "4.3", released: false }];
    const m = /\/issue\/(GLUCO-\d+)(\/transitions)?$/.exec(path);
    if (m?.[2] !== undefined) return { transitions: [] };
    const i = issues.get(m?.[1] ?? "");
    if (i === undefined) throw new Error(`404 ${path}`);
    return { key: i.key, fields: withLinks(i).fields, changelog: { histories: histories(i.key) } };
  };
  const query = (jql: string): Issue[] => {
    const all = [...issues.values()];
    let m: RegExpExecArray | null;
    if ((m = /parent = (GLUCO-\d+)/.exec(jql)) !== null) return all.filter((i) => (i.fields.parent as { key?: string } | undefined)?.key === m?.[1]);
    if ((m = /issuetype = Epic AND fixVersion = "([^"]+)"/.exec(jql)) !== null) return all.filter((i) => i.type === "Epic" && (i.fields.fixVersions as { name: string }[]).some((v) => v.name === m?.[1]));
    if ((m = /issuetype = Release AND fixVersion = "([^"]+)"/.exec(jql)) !== null) return all.filter((i) => i.type === "Release" && (i.fields.fixVersions as { name: string }[]).some((v) => v.name === m?.[1]));
    return all;
  };
  const raw = async (path: string, o: { method: string; body?: string }): Promise<unknown> => {
    const ok = (status = 204) => ({ ok: true, status, text: async () => "" });
    let m: RegExpExecArray | null;
    if (o.method === "PUT" && (m = /\/issue\/(GLUCO-\d+)$/.exec(path)) !== null) { Object.assign((issues.get(m[1] as string) as Issue).fields, (JSON.parse(o.body ?? "{}") as { fields: object }).fields); return ok(); }
    if (o.method === "PUT" && path.includes("/properties/")) { gates[path] = JSON.parse(o.body ?? "{}"); return ok(); }
    if (o.method === "POST" && path === "/rest/api/3/issueLink") { const b = JSON.parse(o.body ?? "{}") as { inwardIssue: { key: string }; outwardIssue: { key: string } }; links.push({ id: String(link++), a: b.inwardIssue.key, b: b.outwardIssue.key }); return ok(201); }
    if (o.method === "DELETE" && (m = /issueLink\/(\d+)$/.exec(path)) !== null) { links.splice(links.findIndex((l) => l.id === m?.[1]), 1); return ok(); }
    throw new Error(`unexpected raw ${o.method} ${path}`);
  };
  const jira = {
    get: async (p: string) => read(p),
    post: async (p: string, o?: { body?: { jql: string } }) => { if (p.endsWith("/search/jql")) return { issues: query(o?.body?.jql ?? "").map((i) => ({ key: i.key, id: i.key, fields: withLinks(i).fields })) }; throw new Error(`unexpected post ${p}`); },
    put: async () => ({}), delete: async () => ({}), raw,
  } as unknown as JiraClient;
  return { jira, issues, gates, linkId: () => links.length };
}

async function seeded(): Promise<{ ctx: Ctx; issues: Map<string, Issue>; links: () => number }> {
  const site = fakeSite();
  const kv = memoryKv(); const clock = fixedClock("2026-12-09T10:00:00Z");
  const ctx: Ctx = { jira: site.jira, kv, clock };
  const ids: Record<string, string> = {};
  for (const x of [...fxRisks, ...fxEpics, ...fxStories]) ids[`i${x.id}`] = K(x.id);
  await kv.set("seed:ledger", { done: [], ids, finished: true } satisfies Ledger);
  for (const e of fxEpics) { const a = await seedAssess(ctx, K(e.id), e.id); if (e.id !== 27) await seedAccept(ctx, a, "Sample regulatory lead", undefined); }
  await recomputeGate(ctx, "4.2");
  return { ctx, issues: site.issues, links: site.linkId };
}

describe("Reset demo", () => {
  it("undoes a judge's edits, a risk priority change, a moved change and a removed link, and rebuilds the assessments", async () => {
    const { ctx, issues, links } = await seeded();
    const linksBefore = links();
    const f = (k: string): Record<string, unknown> => (issues.get(k) as Issue).fields;
    await ctx.kv.set("a:GLUCO-26", { ...(await loadAssessment(ctx, "GLUCO-26"))!, rev: 7 });
    f("GLUCO-26").summary = "Quarterly retraining of the dosing model, now adding data from 3 new hospitals.";
    f("GLUCO-27").summary = "Something else entirely";
    f("GLUCO-27").fixVersions = [{ name: "4.3" }];
    f("GLUCO-1").priority = { name: "Low" };
    f("GLUCO-25").description = adf("Edited by a judge");
    f("GLUCO-25").labels = ["extra"];
    const r = await resetLoop(ctx);
    expect(r.ok).toBe(true);
    expect(f("GLUCO-26").summary).toBe(fxEpics.find((e) => e.id === 26)?.summary);
    expect(f("GLUCO-27").summary).toBe(fxEpics.find((e) => e.id === 27)?.summary);
    expect(f("GLUCO-27").fixVersions).toEqual([{ name: "4.2" }]);
    expect(f("GLUCO-1").priority).toEqual({ name: priorityBySeverity[fxRisks.find((x) => x.id === 1)?.changedTo ?? "Minor"] });
    expect(f("GLUCO-25").labels).toEqual([]);
    expect(links()).toBe(linksBefore);
    const a26 = await loadAssessment(ctx, "GLUCO-26");
    expect(a26?.rev).toBe(1);
    expect(a26?.status).toBe("approved");
    expect(isStale(a26!)).toBe(false);
    expect(outcomeFor(a26!).outcome).toBe("WITHIN_PCCP");
    const gate = (await recomputeGate(ctx, "4.2")).gate;
    expect(gate.blocking.map((b) => b.key)).toEqual(["GLUCO-27"]);
    expect(outcomeFor((await loadAssessment(ctx, "GLUCO-27"))!).outcome).toBe("NEEDS_510K");
  });
  it("every sample answer is defensible: the bolus suggestion is a dosing change", async () => {
    const { ctx } = await seeded();
    const a = (await loadAssessment(ctx, "GLUCO-27"))!;
    expect(a.answers.Q4?.proposed).toBe("YES");
    expect(JSON.stringify(a.answers)).not.toMatch(/does not touch dosing/);
    for (const k of ["GLUCO-22", "GLUCO-23", "GLUCO-24", "GLUCO-25"]) expect(JSON.stringify((await loadAssessment(ctx, k))!.answers)).not.toMatch(/does not touch dosing/);
  });
});
