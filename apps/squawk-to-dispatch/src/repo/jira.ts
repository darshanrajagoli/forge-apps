import type { JiraClient } from "@forge-core/core-common";
import { adfToText } from "@forge-core/core-agentkit";

export interface IssueFacts { key: string; summary: string; description: string; createdAt: number }

/** Normalise Jira's "+0000" offset so Date parsing is reliable. */
export function parseJiraTime(raw: string, fallback: number): number {
  const t = globalThis.Date.parse(raw.replace(/([+-]\d\d)(\d\d)$/, "$1:$2"));
  return Number.isFinite(t) ? t : fallback;
}

/** Read an issue as the clicking user (so access rules apply). */
export async function readIssue(jira: JiraClient, key: string, fallbackNow: number): Promise<IssueFacts | null> {
  if (!/^[A-Z][A-Z0-9_]+-\d+$/.test(key)) return null;
  try {
    const issue = await jira.get<{ key: string; fields: { summary?: string; description?: unknown; created?: string } }>(`/rest/api/3/issue/${encodeURIComponent(key)}`, { query: { fields: "summary,description,created" } });
    return {
      key: issue.key, summary: issue.fields.summary ?? "",
      description: typeof issue.fields.description === "string" ? issue.fields.description : adfToText(issue.fields.description),
      createdAt: parseJiraTime(issue.fields.created ?? "", fallbackNow),
    };
  } catch { return null; }
}

/** True when the caller may edit the issue (Jira decides, not us). */
export async function canEditIssue(jira: JiraClient, key: string): Promise<boolean> {
  try {
    const r = await jira.get<{ permissions?: { EDIT_ISSUES?: { havePermission?: boolean } } }>("/rest/api/3/mypermissions", { query: { permissions: "EDIT_ISSUES", issueKey: key } });
    return r.permissions?.EDIT_ISSUES?.havePermission === true;
  } catch { return false; }
}

/** Global check of a Jira permission for the current user (any project for project permissions). */
export async function hasPermission(jira: JiraClient, permission: "ADMINISTER" | "EDIT_ISSUES"): Promise<boolean> {
  try {
    const r = await jira.get<{ permissions?: Record<string, { havePermission?: boolean }> }>("/rest/api/3/mypermissions", { query: { permissions: permission } });
    return r.permissions?.[permission]?.havePermission === true;
  } catch { return false; }
}
