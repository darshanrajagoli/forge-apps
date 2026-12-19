import type { JiraClient } from "../core.js";
import { adf } from "../jira/api.js";
import { postedLetterHash } from "./letter.js";
import { shipRecordLines } from "./record.js";
import { epicsOfVersion, loadAssessment, PROJECT_KEY, releaseIssueOf, type Ctx } from "./service.js";

const HEADER = (version: string): string => `Letter to File record for ${version}.`;

/** Changes in this release plus the ones moved out of it, as lines for the record. Built before anything is changed in Jira. */
export async function recordText(ctx: Ctx, version: string): Promise<string> {
  const epics = await epicsOfVersion(ctx, version);
  const byKey = new Map(await Promise.all(epics.map(async (e) => [e.key, await loadAssessment(ctx, e.key)] as const)));
  const versions = await ctx.jira.get<{ name: string }[]>(`/rest/api/3/project/${PROJECT_KEY}/versions`);
  const movedOut: { key: string; to: string }[] = [];
  for (const v of versions.filter((x) => x.name !== version)) {
    for (const e of await epicsOfVersion(ctx, v.name)) {
      const a = await loadAssessment(ctx, e.key);
      if (a?.audit.some((l) => l.event === `Moved from ${version} to ${v.name}`) === true) movedOut.push({ key: e.key, to: v.name });
    }
  }
  const letters = new Set<string>();
  for (const [k, a] of byKey) if (a !== undefined && await postedLetterHash(ctx, k) === a.evidenceHash) letters.add(k);
  return `${HEADER(version)} Decision support; regulatory affairs decides.\n${shipRecordLines(version, epics, byKey, movedOut, letters).join("\n")}`;
}

async function hasRecord(ctx: Ctx, key: string, version: string): Promise<boolean> {
  const c = await ctx.jira.get<{ comments?: unknown[] }>(`/rest/api/3/issue/${key}/comment`, { query: { maxResults: 100 } });
  return JSON.stringify(c.comments ?? []).includes(HEADER(version));
}

/** Ship a release: build the record first, transition as the user, then write the record. A release that is already shipped without a record gets the record. */
export async function shipRelease(ctx: Ctx, user: JiraClient, version: string): Promise<{ ok: boolean; message: string }> {
  const key = await releaseIssueOf(ctx, version);
  if (key === undefined) return { ok: false, message: "No release issue found for this version." };
  const text = await recordText(ctx, version);
  const write = (): Promise<unknown> => ctx.jira.post(`/rest/api/3/issue/${key}/comment`, { body: { body: adf(text) } });
  const t = await user.get<{ transitions: { id: string; name: string }[] }>(`/rest/api/3/issue/${key}/transitions`);
  const id = t.transitions.find((x) => x.name === "Release")?.id;
  if (id === undefined) {
    const st = await ctx.jira.get<{ fields: { status?: { name?: string } } }>(`/rest/api/3/issue/${key}`, { query: { fields: "status" } });
    if (st.fields.status?.name === "Released") {
      if (await hasRecord(ctx, key, version)) return { ok: true, message: `Release ${version} is already shipped and its record is on ${key}.` };
      await write();
      return { ok: true, message: `Release ${version} was already shipped. The missing record was added to ${key}.` };
    }
    return { ok: false, message: `${key} cannot be released from its current state.` };
  }
  const res = await user.raw(`/rest/api/3/issue/${key}/transitions`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ transition: { id } }) });
  if (!res.ok) {
    const body = await res.json().catch(() => ({})) as { errorMessages?: string[] };
    return { ok: false, message: body.errorMessages?.[0] ?? `Jira refused the transition (HTTP ${res.status}).` };
  }
  try { await write(); } catch { return { ok: true, message: `Release ${version} shipped, but the record could not be written. Press Ship again to add it.` }; }
  return { ok: true, message: `Release ${version} shipped. A record of each decision was added to ${key}.` };
}
