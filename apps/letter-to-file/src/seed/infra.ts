import { getAppContext } from "@forge/api";
import { CoreError, type JiraClient } from "../core.js";

export const WORKFLOW_NAME = "LTF Release Workflow";
export const VALIDATOR_KEY = "ltf-release-gate";
const uuid = (n: number): string => `${String(n).repeat(8)}-${String(n).repeat(4)}-4${String(n).repeat(3)}-8${String(n).repeat(3)}-${String(n).repeat(12)}`;

interface Page<T> { values: T[]; isLast?: boolean }

/** Extension ARI of the validator for the current environment. */
export function validatorAri(): string {
  const env = getAppContext().environmentAri.toString().split("/");
  const appId = env[env.length - 2] ?? "";
  const envId = env[env.length - 1] ?? "";
  return `ari:cloud:ecosystem::extension/${appId}/${envId}/static/${VALIDATOR_KEY}`;
}

interface WorkflowDoc { id: string; version: unknown; name: string; description: string; startPointLayout: unknown; statuses: unknown[]; transitions: { id?: string; name: string; type?: string; toStatusReference?: string; links?: { fromStatusReference: string }[]; actions?: unknown[]; triggers?: unknown[]; properties?: unknown; validators?: { ruleKey: string; parameters?: { key?: string } }[] }[] }

async function findWorkflowId(jira: JiraClient): Promise<string | undefined> {
  const r = await jira.get<Page<{ id: { entityId: string } }>>("/rest/api/3/workflow/search", { query: { workflowName: WORKFLOW_NAME } });
  return r.values[0]?.id.entityId;
}

async function loadWorkflow(jira: JiraClient, id: string): Promise<{ doc: WorkflowDoc; statuses: unknown[] }> {
  const r = await jira.post<{ workflows: WorkflowDoc[]; statuses: unknown[] }>("/rest/api/3/workflows", { body: { workflowIds: [id] } });
  return { doc: r.workflows[0] as WorkflowDoc, statuses: r.statuses };
}

const STATUSES: { name: string; category: string }[] = [{ name: "Planned", category: "TODO" }, { name: "Release Candidate", category: "IN_PROGRESS" }, { name: "Released", category: "DONE" }];

/** Find a global status by name (listed with its id), or add it with a new UUID reference. */
async function statusRefs(jira: JiraClient): Promise<{ refs: string[]; creates: unknown[] }> {
  const refs: string[] = []; const creates: unknown[] = [];
  for (const [i, st] of STATUSES.entries()) {
    const found = await jira.get<Page<{ id: string; name: string; scope?: { type?: string } }>>("/rest/api/3/statuses/search", { query: { searchString: st.name, maxResults: 50 } });
    const hit = found.values.find((v) => v.name === st.name && (v.scope === undefined || v.scope.type === "GLOBAL"));
    if (hit !== undefined) { refs.push(hit.id); creates.push({ id: hit.id, name: st.name, statusCategory: st.category, statusReference: hit.id }); }
    else { const ref = uuid(i + 1); refs.push(ref); creates.push({ name: st.name, statusCategory: st.category, statusReference: ref }); }
  }
  return { refs, creates };
}

/** Shown as is when the site has no Jira (for example a Jira Service Management only site). Nothing has been created yet. */
export const NEEDS_JIRA = "Letter to File needs Jira on this site, and this site only has Jira Service Management. Add Jira (the free plan is fine) in Atlassian Administration under Products, then press Try again. Nothing was created.";

/** Create issue types, workflow, schemes and the GLUCO project when missing (idempotent; works on a site that has none of them). */
export async function ensureInfra(jira: JiraClient, leadAccountId: string): Promise<{ projectId: string; releaseTypeId: string }> {
  const kinds = await jira.get<{ key: string }[]>("/rest/api/3/project/type/accessible");
  if (!kinds.some((k) => k.key === "software")) throw new CoreError({ code: "SEED_NEEDS_SOFTWARE", message: NEEDS_JIRA });
  const types = await jira.get<{ id: string; name: string; scope?: unknown }[]>("/rest/api/3/issuetype");
  const ensureType = async (name: string, description: string): Promise<string> => {
    const hit = types.find((t) => t.name === name && t.scope === undefined);
    if (hit !== undefined) return hit.id;
    return (await jira.post<{ id: string }>("/rest/api/3/issuetype", { body: { name, description, type: "standard" } })).id;
  };
  const epicId = types.find((t) => t.name === "Epic" && t.scope === undefined)?.id;
  if (epicId === undefined) throw new CoreError({ code: "SEED_NEEDS_SOFTWARE", message: NEEDS_JIRA });
  const storyId = await ensureType("Story", "A user story.");
  const riskId = await ensureType("Risk", "A hazard in the risk management file.");
  const releaseTypeId = await ensureType("Release", "A release of the product, gated by Letter to File.");
  let wfId = await findWorkflowId(jira);
  if (wfId === undefined) {
    const { refs, creates } = await statusRefs(jira);
    const [s1, s2, s3] = refs as [string, string, string];
    const t = (id: string, name: string, type: string, to: string, from?: string): unknown => ({ id, name, type, toStatusReference: to, links: from === undefined ? [] : [{ fromStatusReference: from }], actions: [], validators: [], triggers: [], properties: {} });
    await jira.post("/rest/api/3/workflows/create", { body: {
      scope: { type: "GLOBAL" }, statuses: creates,
      workflows: [{ name: WORKFLOW_NAME, description: "Letter to File release workflow", startPointLayout: { x: 0, y: 0 },
        statuses: [s1, s2, s3].map((r, i) => ({ statusReference: r, layout: { x: i * 200, y: 100 }, properties: {} })),
        transitions: [t("1", "Create", "INITIAL", s1), t("11", "Cut RC", "DIRECTED", s2, s1), t("21", "Release", "DIRECTED", s3, s2), t("31", "Back to planned", "DIRECTED", s1, s2)] }],
    } });
    wfId = await findWorkflowId(jira);
  }
  const schemes = await jira.get<Page<{ id: string; name: string }>>("/rest/api/3/issuetypescheme", { query: { maxResults: 100 } });
  let itsId = schemes.values.find((v) => v.name === "GlucoGuide issue type scheme")?.id;
  itsId ??= (await jira.post<{ issueTypeSchemeId: string }>("/rest/api/3/issuetypescheme", { body: { name: "GlucoGuide issue type scheme", defaultIssueTypeId: storyId, issueTypeIds: [epicId, storyId, riskId, releaseTypeId] } })).issueTypeSchemeId;
  const wss = await jira.get<Page<{ id: number; name: string }>>("/rest/api/3/workflowscheme", { query: { maxResults: 100 } });
  let wsId = wss.values.find((v) => v.name === "GlucoGuide workflow scheme")?.id;
  wsId ??= (await jira.post<{ id: number }>("/rest/api/3/workflowscheme", { body: { name: "GlucoGuide workflow scheme", defaultWorkflow: "jira", issueTypeMappings: { [releaseTypeId]: WORKFLOW_NAME } } })).id;
  let projectId: string;
  try {
    projectId = (await jira.get<{ id: string }>("/rest/api/3/project/GLUCO")).id;
  } catch {
    projectId = String((await jira.post<{ id: number }>("/rest/api/3/project", { body: { key: "GLUCO", name: "GlucoGuide", projectTypeKey: "software", description: "Sample data, fictional devices. Not for regulatory use.", leadAccountId, assigneeType: "UNASSIGNED", workflowScheme: wsId, issueTypeScheme: Number(itsId) } })).id);
  }
  void wfId;
  return { projectId, releaseTypeId };
}

/** Attach the release gate validator to the Release transition (done last in the seed). */
export async function attachValidator(jira: JiraClient): Promise<boolean> {
  const id = await findWorkflowId(jira);
  if (id === undefined) return false;
  const { doc, statuses } = await loadWorkflow(jira, id);
  const release = doc.transitions.find((t) => t.name === "Release");
  if (release === undefined) return false;
  const ari = validatorAri();
  let changed = false;
  if (!release.validators?.some((v) => v.parameters?.key === ari)) { release.validators = [{ ruleKey: "forge:expression-validator", parameters: { key: ari } }]; changed = true; }
  const planned = doc.transitions.find((t) => t.name === "Create")?.toStatusReference;
  const released = release.toStatusReference;
  if (!doc.transitions.some((t) => t.name === "Reopen") && planned !== undefined && released !== undefined) {
    doc.transitions.push({ id: "41", name: "Reopen", type: "DIRECTED", toStatusReference: planned, links: [{ fromStatusReference: released }], actions: [], validators: [], triggers: [], properties: {} });
    changed = true;
  }
  if (!changed) return false;
  await jira.post("/rest/api/3/workflows/update", { body: { statuses, workflows: [{ id: doc.id, version: doc.version, name: doc.name, description: doc.description, startPointLayout: doc.startPointLayout, statuses: doc.statuses, transitions: doc.transitions }] } });
  return true;
}
