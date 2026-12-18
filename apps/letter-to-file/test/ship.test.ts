import { describe, expect, it } from "vitest";
import { fixedClock, memoryKv, type JiraClient } from "../src/core.js";
import { search } from "../src/jira/api.js";
import { shipRelease } from "../src/assess/ship.js";
import { type Assessment, type Ctx } from "../src/assess/service.js";
import { screenPack } from "../src/assess/compose.js";
import { buildPack } from "../src/evidence/pack.js";
import { rawFromFixtures } from "../src/seed/raw.js";

/** Fake Jira that rejects page sizes above 100 the way Forge does. */
function site(state: { status: string; comments: string[]; blocked?: string }): { jira: JiraClient; user: JiraClient; epics: Record<string, string[]> } {
  const epics: Record<string, string[]> = { "4.2": ["GLUCO-22", "GLUCO-27"], "4.3": ["GLUCO-26"] };
  const jira = {
    get: async (p: string) => {
      if (p.endsWith("/versions")) return [{ name: "4.1" }, { name: "4.2" }, { name: "4.3" }];
      if (p.endsWith("/comment")) return { comments: state.comments };
      if (/\/issue\/GLUCO-59$/.test(p)) return { fields: { status: { name: state.status } } };
      throw new Error(`unexpected get ${p}`);
    },
    post: async (p: string, o?: { body?: { jql?: string; maxResults?: number; body?: unknown } }) => {
      if (p.endsWith("/search/jql")) {
        const n = o?.body?.maxResults ?? 0;
        if (n > 100) throw new Error(`Limit for list query should be below 100, instead received ${n}`);
        const jql = o?.body?.jql ?? "";
        if (jql.includes("issuetype = Release")) return { issues: [{ key: "GLUCO-59", id: "1", fields: {} }] };
        const v = /fixVersion = "([^"]+)"/.exec(jql)?.[1] ?? "";
        return { issues: (epics[v] ?? []).map((k) => ({ key: k, id: k, fields: { summary: `Change ${k}` } })) };
      }
      if (p.endsWith("/comment")) { state.comments.push(JSON.stringify(o?.body?.body)); return {}; }
      throw new Error(`unexpected post ${p}`);
    },
  } as unknown as JiraClient;
  const user = {
    get: async () => ({ transitions: state.status === "Released" ? [] : [{ id: "31", name: "Release" }] }),
    raw: async () => (state.blocked === undefined ? (state.status = "Released", { ok: true, status: 204 }) : { ok: false, status: 400, json: async () => ({ errorMessages: [state.blocked] }) }),
  } as unknown as JiraClient;
  return { jira, user, epics };
}

function assessment(key: string, version: string, approved: boolean, audit: Assessment["audit"] = []): Assessment {
  const pack = buildPack(rawFromFixtures(22, { changeDate: "2026-12-09" }));
  return { epicKey: key, rev: 1, status: approved ? "approved" : "proposed", evidenceHash: "a".repeat(64), currentHash: "a".repeat(64), version, items: pack.items, structure: pack.structure, answers: screenPack(pack).answers, ...(approved ? { approvedBy: "Sample regulatory lead" } : {}), createdAt: "", audit };
}

async function ctxFor(s: ReturnType<typeof site>): Promise<Ctx> {
  const kv = memoryKv();
  await kv.set("a:GLUCO-22", assessment("GLUCO-22", "4.2", true));
  await kv.set("a:GLUCO-27", assessment("GLUCO-27", "4.2", false));
  await kv.set("a:GLUCO-26", assessment("GLUCO-26", "4.3", false, [{ at: "", by: "x", event: "Moved from 4.2 to 4.3" }]));
  return { jira: s.jira, kv, clock: fixedClock("2026-12-09T10:00:00Z") };
}

describe("search paging", () => {
  it("never asks for more than 100 per page and follows the page token", async () => {
    const asked: number[] = [];
    const jira = { post: async (_p: string, o: { body: { maxResults: number; nextPageToken?: string } }) => { asked.push(o.body.maxResults); if (o.body.maxResults > 100) throw new Error("too big"); return { issues: Array.from({ length: o.body.maxResults }, (_, i) => ({ key: `K-${asked.length}-${i}`, id: "1", fields: {} })), ...(o.body.nextPageToken === undefined ? { nextPageToken: "t" } : {}) }; } } as unknown as JiraClient;
    const r = await search(jira, "project = X", ["summary"], 250);
    expect(asked).toEqual([100, 100]);
    expect(r.length).toBe(200);
  });
});

describe("Ship release", () => {
  it("builds the record, ships, and writes a record with the moved change listed separately", async () => {
    const state = { status: "Release Candidate", comments: [] as string[] };
    const s = site(state);
    const r = await shipRelease(await ctxFor(s), s.user, "4.2");
    expect(r.ok).toBe(true);
    expect(state.status).toBe("Released");
    expect(state.comments).toHaveLength(1);
    expect(state.comments[0]).toContain("Letter to File record for 4.2");
    expect(state.comments[0]).toContain("GLUCO-26: moved to 4.3");
    expect(state.comments[0]).toContain("GLUCO-27 Change GLUCO-27: not decided");
  });
  it("writes nothing when Jira refuses the release", async () => {
    const state = { status: "Release Candidate", comments: [] as string[], blocked: "Letter to File: release 4.2 can't ship." };
    const s = site(state);
    const r = await shipRelease(await ctxFor(s), s.user, "4.2");
    expect(r).toEqual({ ok: false, message: "Letter to File: release 4.2 can't ship." });
    expect(state.comments).toHaveLength(0);
  });
  it("half-done case: already Released without a record gets the record on the next Ship, and a third Ship adds nothing", async () => {
    const state = { status: "Released", comments: [] as string[] };
    const s = site(state);
    const ctx = await ctxFor(s);
    const first = await shipRelease(ctx, s.user, "4.2");
    expect(first.ok).toBe(true);
    expect(first.message).toContain("missing record was added");
    expect(state.comments).toHaveLength(1);
    const again = await shipRelease(ctx, s.user, "4.2");
    expect(again.message).toContain("already shipped");
    expect(state.comments).toHaveLength(1);
  });
});
