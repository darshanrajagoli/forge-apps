import { CoreError, type JiraClient } from "../core.js";

/** Minimal Atlassian Document Format paragraph document. */
export function adf(text: string): unknown {
  return { type: "doc", version: 1, content: text.split("\n").filter((l) => l !== "").map((line) => ({ type: "paragraph", content: [{ type: "text", text: line }] })) };
}

export interface SearchIssue { key: string; id: string; fields: Record<string, unknown> }

/** Run a JQL search, following pages (Jira allows at most 100 per page) until `max` issues. */
export async function search(jira: JiraClient, jql: string, fields: string[], max = 100): Promise<SearchIssue[]> {
  const out: SearchIssue[] = [];
  let token: string | undefined;
  do {
    const result: { issues: SearchIssue[]; nextPageToken?: string } = await jira.post("/rest/api/3/search/jql", { body: { jql, fields, maxResults: Math.min(100, max - out.length), ...(token === undefined ? {} : { nextPageToken: token }) } });
    out.push(...result.issues);
    token = result.nextPageToken;
  } while (token !== undefined && out.length < max);
  return out;
}

/** Send a write whose success response may have an empty body (core client would fail parsing it). */
export async function send(jira: JiraClient, method: string, path: string, body: unknown): Promise<void> {
  const res = await jira.raw(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!res.ok) throw new CoreError({ code: `JIRA_${res.status}`, message: `Jira rejected ${method} ${path.split("?")[0]} (HTTP ${res.status}): ${(await res.text()).slice(0, 300)}` });
}

export async function setProperty(jira: JiraClient, issueKey: string, name: string, value: unknown): Promise<void> {
  await send(jira, "PUT", `/rest/api/3/issue/${encodeURIComponent(issueKey)}/properties/${name}`, value);
}

export async function getProperty<T>(jira: JiraClient, issueKey: string, name: string): Promise<T | undefined> {
  try {
    const r = await jira.get<{ value: T }>(`/rest/api/3/issue/${encodeURIComponent(issueKey)}/properties/${name}`);
    return r.value;
  } catch { return undefined; }
}

/** Run async work over items with a small concurrency limit. */
export async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array<R>(items.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i] as T); }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}
