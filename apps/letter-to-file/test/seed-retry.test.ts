import { describe, expect, it } from "vitest";
import { fixedClock, memoryKv, type JiraClient } from "../src/core.js";
import { fxEpics, fxStories } from "../src/seed/fixtures.js";
import { LEDGER_KEY, runSeed, type Ledger } from "../src/seed/seeder.js";

interface Issue { key: string; type: string; fields: Record<string, unknown> }

/** A Jira that only knows search and bulk create, which is all the epics and stories steps use. */
function fakeSite(): { jira: JiraClient; issues: Issue[] } {
  const issues: Issue[] = [];
  let next = 100;
  const jira = {
    post: async (p: string, o?: { body?: { jql?: string; issueUpdates?: { fields: Record<string, unknown> }[] } }) => {
      if (p.endsWith("/search/jql")) {
        const jql = o?.body?.jql ?? "";
        const type = /issuetype = (\w+)/.exec(jql)?.[1];
        const parents = /parent in \(([^)]*)\)/.exec(jql)?.[1]?.split(",").map((k) => k.trim());
        const hits = issues.filter((i) => i.type === type && (parents === undefined || parents.includes((i.fields.parent as { key?: string } | undefined)?.key ?? "")));
        return { issues: hits.map((i) => ({ key: i.key, id: i.key, fields: i.fields })) };
      }
      if (p.endsWith("/issue/bulk")) {
        const made = (o?.body?.issueUpdates ?? []).map(({ fields }) => {
          const i = { key: `GLUCO-${next++}`, type: (fields.issuetype as { name: string }).name, fields };
          issues.push(i);
          return { key: i.key };
        });
        return { issues: made };
      }
      throw new Error(`stop here: ${p}`);
    },
    get: async (p: string) => { throw new Error(`stop here: ${p}`); },
    put: async () => ({}), delete: async () => ({}),
    raw: async (p: string) => { throw new Error(`stop here: ${p}`); },
  } as unknown as JiraClient;
  return { jira, issues };
}

const count = (issues: Issue[], type: string): number => issues.filter((i) => i.type === type).length;

describe("seed retry after a cut-off step", () => {
  it("reuses epics and stories Jira already created instead of making second copies", async () => {
    const { jira, issues } = fakeSite();
    const kv = memoryKv();
    const clock = fixedClock("2026-12-18T10:00:00.000Z");
    await kv.set(LEDGER_KEY, { done: ["infra", "versions", "risks"], ids: {} } satisfies Ledger);

    // First run creates epics and stories, then stops at the links step.
    const first = await runSeed(jira, kv, clock, 60_000);
    expect(first.done).toEqual(["infra", "versions", "risks", "epics", "stories"]);
    expect(count(issues, "Epic")).toBe(fxEpics.length);
    expect(count(issues, "Story")).toBe(fxStories.length);

    // Simulate the ledger save being lost after Jira created the issues.
    await kv.set(LEDGER_KEY, { done: ["infra", "versions", "risks"], ids: {} } satisfies Ledger);
    await runSeed(jira, kv, clock, 60_000);
    expect(count(issues, "Epic")).toBe(fxEpics.length);
    expect(count(issues, "Story")).toBe(fxStories.length);

    // The ledger points at the original issues.
    const L = (await kv.get<Ledger>(LEDGER_KEY)) as Ledger;
    for (const s of fxStories) expect(issues.find((i) => i.key === L.ids[`i${s.id}`])?.fields.summary).toBe(s.summary);
  });

  it("creates only the stories that are missing", async () => {
    const { jira, issues } = fakeSite();
    const kv = memoryKv();
    const clock = fixedClock("2026-12-18T10:00:00.000Z");
    await kv.set(LEDGER_KEY, { done: ["infra", "versions", "risks"], ids: {} } satisfies Ledger);
    await runSeed(jira, kv, clock, 60_000);
    const dropped = issues.findIndex((i) => i.type === "Story");
    issues.splice(dropped, 1);
    const L = (await kv.get<Ledger>(LEDGER_KEY)) as Ledger;
    await kv.set(LEDGER_KEY, { ...L, done: ["infra", "versions", "risks", "epics"] } satisfies Ledger);
    await runSeed(jira, kv, clock, 60_000);
    expect(count(issues, "Story")).toBe(fxStories.length);
  });
});
