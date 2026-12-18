import { describe, expect, it } from "vitest";
import type { JiraClient } from "../src/core.js";
import { ensureInfra } from "../src/seed/infra.js";

interface Call { method: string; path: string; body?: unknown }

/** A fake Jira site that has only the Epic type: no Story, Risk, Release, statuses, workflow, schemes or project. */
function fakeSite(existingStatuses: { id: string; name: string }[] = [], kinds = ["software", "service_desk"]): { jira: JiraClient; calls: Call[] } {
  const calls: Call[] = [];
  const types = [{ id: "1", name: "Epic" }];
  let workflowId: string | undefined;
  const schemes: { id: string; name: string }[] = [];
  const wss: { id: number; name: string }[] = [];
  let project = false;
  let n = 100;
  const handle = async (method: string, path: string, o?: { query?: Record<string, unknown>; body?: unknown }): Promise<unknown> => {
    calls.push({ method, path, ...(o?.body === undefined ? {} : { body: o.body }) });
    if (method === "GET" && path === "/rest/api/3/project/type/accessible") return kinds.map((key) => ({ key }));
    if (method === "GET" && path === "/rest/api/3/issuetype") return types;
    if (method === "POST" && path === "/rest/api/3/issuetype") { const b = o?.body as { name: string }; const t = { id: String(n++), name: b.name }; types.push(t); return t; }
    if (method === "GET" && path === "/rest/api/3/workflow/search") return { values: workflowId === undefined ? [] : [{ id: { entityId: workflowId } }] };
    if (method === "GET" && path === "/rest/api/3/statuses/search") return { values: existingStatuses.filter((s) => s.name === o?.query?.searchString).map((s) => ({ ...s, scope: { type: "GLOBAL" } })) };
    if (method === "POST" && path === "/rest/api/3/workflows/create") { workflowId = "wf-1"; return {}; }
    if (method === "GET" && path === "/rest/api/3/issuetypescheme") return { values: schemes };
    if (method === "POST" && path === "/rest/api/3/issuetypescheme") { schemes.push({ id: "s1", name: "GlucoGuide issue type scheme" }); return { issueTypeSchemeId: "s1" }; }
    if (method === "GET" && path === "/rest/api/3/workflowscheme") return { values: wss };
    if (method === "POST" && path === "/rest/api/3/workflowscheme") { wss.push({ id: 7, name: "GlucoGuide workflow scheme" }); return { id: 7 }; }
    if (method === "GET" && path === "/rest/api/3/project/GLUCO") { if (!project) throw new Error("404"); return { id: "50" }; }
    if (method === "POST" && path === "/rest/api/3/project") { project = true; return { id: 50 }; }
    throw new Error(`unexpected ${method} ${path}`);
  };
  const jira = { get: (p: string, o?: never) => handle("GET", p, o), post: (p: string, o?: never) => handle("POST", p, o), put: (p: string, o?: never) => handle("PUT", p, o), delete: (p: string, o?: never) => handle("DELETE", p, o), raw: async () => new Response("{}") } as unknown as JiraClient;
  return { jira, calls };
}

describe("fresh-site infrastructure", () => {
  it("creates Story, Risk and Release types, the workflow with new statuses, schemes and the project led by the clicking user", async () => {
    const { jira, calls } = fakeSite();
    const r = await ensureInfra(jira, "acct-lead");
    expect(r.projectId).toBe("50");
    const created = calls.filter((c) => c.method === "POST" && c.path === "/rest/api/3/issuetype").map((c) => (c.body as { name: string }).name);
    expect(created).toEqual(["Story", "Risk", "Release"]);
    const wf = calls.find((c) => c.path === "/rest/api/3/workflows/create")?.body as { statuses: unknown[] };
    expect(wf.statuses).toHaveLength(3);
    const project = calls.find((c) => c.path === "/rest/api/3/project" && c.method === "POST")?.body as { leadAccountId: string };
    expect(project.leadAccountId).toBe("acct-lead");
    const scheme = calls.find((c) => c.path === "/rest/api/3/issuetypescheme" && c.method === "POST")?.body as { issueTypeIds: string[] };
    expect(scheme.issueTypeIds).toHaveLength(4);
    expect(scheme.issueTypeIds.every((id) => id !== "")).toBe(true);
  });
  it("reuses statuses that already exist by id instead of creating them", async () => {
    const { jira, calls } = fakeSite([{ id: "9001", name: "Planned" }, { id: "9003", name: "Released" }]);
    await ensureInfra(jira, "acct-lead");
    const wf = calls.find((c) => c.path === "/rest/api/3/workflows/create")?.body as { statuses: { name: string; id?: string }[]; workflows: { statuses: { statusReference: string }[] }[] };
    expect(wf.statuses.map((s) => s.name)).toEqual(["Planned", "Release Candidate", "Released"]);
    expect(wf.statuses.filter((s) => "id" in s)).toHaveLength(2);
    expect(wf.workflows[0]?.statuses.map((s) => s.statusReference)[0]).toBe("9001");
  });
  it("is a no-op when run again", async () => {
    const { jira, calls } = fakeSite();
    await ensureInfra(jira, "x"); const before = calls.filter((c) => c.method === "POST").length;
    await ensureInfra(jira, "x");
    expect(calls.filter((c) => c.method === "POST").length).toBe(before);
  });
  it("stops with a plain message and creates nothing on a site without Jira", async () => {
    const { jira, calls } = fakeSite([], ["service_desk"]);
    await expect(ensureInfra(jira, "x")).rejects.toThrow(/needs Jira on this site/);
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(0);
  });
});
