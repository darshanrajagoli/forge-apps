import { adfToText, type JiraClient } from "../core.js";
import { severityFromPriority } from "../data/severity.js";
import type { RawChange, RawEpic, RawIssue, RawRisk } from "../evidence/pack.js";
import { mapLimit, search } from "../jira/api.js";

interface IssueFields { summary?: string; description?: unknown; labels?: string[]; priority?: { name?: string }; fixVersions?: { name: string }[]; issuelinks?: LinkField[]; project?: { key: string } }
interface LinkField { type?: { name?: string }; inwardIssue?: { key: string; fields?: { issuetype?: { name?: string } } }; outwardIssue?: { key: string; fields?: { issuetype?: { name?: string } } } }
interface IssueResp { key: string; fields: IssueFields; changelog?: { histories: { created: string; items: { field: string; fromString?: string; toString?: string }[] }[] } }

const toIssue = (key: string, f: IssueFields): RawIssue => ({ key, summary: f.summary ?? "", description: adfToText(f.description), labels: f.labels ?? [] });

/** Start of the evidence window: the latest release date among released versions other than the epic's own. */
export async function windowStart(jira: JiraClient, projectKey: string, ownVersion: string | undefined): Promise<string> {
  const versions = await jira.get<{ name: string; released: boolean; releaseDate?: string }[]>(`/rest/api/3/project/${projectKey}/versions`);
  const dates = versions.filter((v) => v.released && v.name !== ownVersion && v.releaseDate !== undefined).map((v) => v.releaseDate as string).sort();
  return dates[dates.length - 1] ?? "1970-01-01";
}

/** Read one epic, its stories, the risks linked from those stories and their severity changes since the window start. */
export async function gatherEpic(jira: JiraClient, epicKey: string): Promise<{ raw: RawEpic; version?: string; projectKey: string }> {
  const epic = await jira.get<IssueResp>(`/rest/api/3/issue/${encodeURIComponent(epicKey)}`, { query: { fields: "summary,description,labels,fixVersions,project" } });
  const projectKey = epic.fields.project?.key ?? epicKey.split("-")[0] ?? "";
  const version = epic.fields.fixVersions?.[0]?.name;
  const start = await windowStart(jira, projectKey, version);
  const storyIssues = await search(jira, `parent = ${epicKey} ORDER BY key ASC`, ["summary", "description", "labels", "issuelinks"]);
  const linkedFrom = new Map<string, string[]>();
  for (const s of storyIssues) {
    for (const link of (s.fields as IssueFields).issuelinks ?? []) {
      const other = link.inwardIssue ?? link.outwardIssue;
      if (other?.fields?.issuetype?.name === "Risk") linkedFrom.set(other.key, [...(linkedFrom.get(other.key) ?? []), s.key]);
    }
  }
  const risks = await mapLimit([...linkedFrom.keys()].sort(), 4, async (key): Promise<RawRisk> => {
    const r = await jira.get<IssueResp>(`/rest/api/3/issue/${key}`, { query: { fields: "summary,description,labels,priority", expand: "changelog" } });
    const changes: RawChange[] = [];
    for (const h of r.changelog?.histories ?? []) {
      for (const item of h.items) {
        const date = h.created.slice(0, 10);
        if (item.field === "priority" && date >= start) changes.push({ date, from: severityFromPriority(item.fromString), to: severityFromPriority(item.toString) });
      }
    }
    return { ...toIssue(key, r.fields), severity: severityFromPriority(r.fields.priority?.name), changes, linkedFrom: linkedFrom.get(key) ?? [] };
  });
  return { raw: { epic: toIssue(epic.key, epic.fields), stories: storyIssues.map((s) => toIssue(s.key, s.fields as IssueFields)), risks }, ...(version === undefined ? {} : { version }), projectKey };
}
