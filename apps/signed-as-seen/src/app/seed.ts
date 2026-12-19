import { recordEntry } from "./guard.js";
import { CFG_KEY, VENDORS_KEY, hashBank, loadConfig, readLive } from "./live.js";
import type { LocalVendor } from "./live.js";
import type { SaaConfig } from "./live.js";
import { installKey } from "./platform.js";
import type { Deps } from "./platform.js";
import { pid } from "../engine/index.js";

const SEED_KEY = "saa:seed";
const APPROVAL_TYPE = "Service Request with Approvals";
const TEMPLATE = "com.atlassian.servicedesk:itil-v2-service-desk-project";
const FIELD_DEFS = [
  { id: "amount", name: "SAA Amount (USD)", type: "com.atlassian.jira.plugin.system.customfieldtypes:float", searcher: "com.atlassian.jira.plugin.system.customfieldtypes:exactnumber" },
  { id: "vendor", name: "SAA Vendor key", type: "com.atlassian.jira.plugin.system.customfieldtypes:textfield", searcher: "com.atlassian.jira.plugin.system.customfieldtypes:textsearcher" },
  { id: "cost", name: "SAA Cost centre", type: "com.atlassian.jira.plugin.system.customfieldtypes:textfield", searcher: "com.atlassian.jira.plugin.system.customfieldtypes:textsearcher" },
  { id: "approver", name: "SAA Approver", type: "com.atlassian.jira.plugin.system.customfieldtypes:multiuserpicker", searcher: "com.atlassian.jira.plugin.system.customfieldtypes:userpickergroupsearcher" },
] as const;
const VENDORS = [
  { name: "Northwind Traders", id: "VEN-1", bank: "00114417", phone: "+1 555 0142", terms: "Net 30" },
  { name: "Brightline IT Supply", id: "VEN-2", bank: "00112208", phone: "+1 555 0143", terms: "Net 30" },
  { name: "Quillon Software", id: "VEN-3", bank: "00119054", phone: "+1 555 0144", terms: "Net 45" },
  { name: "Tessel Hardware", id: "VEN-4", bank: "00113349", phone: "+1 555 0145", terms: "Net 30" },
  { name: "Meridian Facilities", id: "VEN-5", bank: "00118815", phone: "+1 555 0146", terms: "Net 60" },
];
const REQUESTS = [
  { summary: "4 x 14\" laptops", amount: 4800, vendor: "Northwind Traders", cost: "CC-210", by: "Priya Nair" },
  { summary: "Monitor arms x6", amount: 540, vendor: "Brightline IT Supply", cost: "CC-210", by: "Priya Nair" },
  { summary: "USB-C docks x10", amount: 1200, vendor: "Brightline IT Supply", cost: "CC-210", by: "Marcus Webb" },
  { summary: "Annual design-tool licences", amount: 9600, vendor: "Quillon Software", cost: "CC-330", by: "Aiko Tanaka" },
  { summary: "Server rack hardware", amount: 14500, vendor: "Tessel Hardware", cost: "CC-210", by: "Marcus Webb" },
];

interface SeedState {
  done: string[];
  projectKey?: string;
  projectId?: string;
  fieldIds?: Record<string, string>;
  issueTypeId?: string;
  workspaceId?: string;
  vendorMode?: "assets" | "local";
  rtFieldId?: string;
  schemaId?: string;
  typeId?: string;
  attrs?: SaaConfig["attrs"];
  vendors?: Record<string, string>;
  issues?: string[];
  error?: string;
}

const STEPS = ["preflight", "project", "fields", "screens", "workflow", "assets", "config", "requests", "gate"] as const;

export const GATE_KEY = "saa-paid-gate";
/** Extension ARI of the paid gate for the running environment (same form the sibling LTF app uses). */
export async function gateAri(): Promise<string> {
  const api = await import("@forge/api");
  const env = api.getAppContext().environmentAri.toString().split("/");
  return `ari:cloud:ecosystem::extension/${env[env.length - 2] ?? ""}/${env[env.length - 1] ?? ""}/static/${GATE_KEY}`;
}

interface FlowTransition { name: string; validators?: { ruleKey: string; parameters?: { key?: string } }[] }
/** Put the paid gate on the Mark paid step. Returns false when it is already there. Pure, so it can be tested. */
export function withPaidGate(transitions: FlowTransition[], ari: string): boolean {
  const paid = transitions.find((t) => t.name === "Mark paid");
  if (paid === undefined) throw new StepError("The Mark paid step is missing from the workflow");
  if (paid.validators?.some((v) => v.parameters?.key === ari)) return false;
  paid.validators = [...(paid.validators ?? []), { ruleKey: "forge:expression-validator", parameters: { key: ari } }];
  return true;
}

export interface SeedStatus { state: "idle" | "running" | "done" | "failed"; step?: string; done: number; total: number; firstIssueKey?: string; error?: string; vendorMode?: "assets" | "local" }

const PLAIN_ERROR = "Setup stopped before it finished. Click Resume to try again. If it keeps stopping, use Reset demo data under More, then start again.";

/** Errors saved by older versions may hold raw technical text; never show that. */
export function plainError(text: string): string {
  return /HTTP|\{|\}|failed \(/u.test(text) ? PLAIN_ERROR : text;
}

export async function seedStatus(deps: Deps): Promise<SeedStatus> {
  const s = await deps.kv.get<SeedState>(SEED_KEY);
  if (s === undefined) return { state: "idle", done: 0, total: STEPS.length };
  const done = s.done.length;
  if (s.error !== undefined && done < STEPS.length) return { state: "failed", done, total: STEPS.length, error: plainError(s.error) };
  if (done >= STEPS.length) return { state: "done", done, total: STEPS.length, vendorMode: s.vendorMode ?? "assets", ...(s.issues?.[0] === undefined ? {} : { firstIssueKey: s.issues[0] }) };
  return { state: "running", done, total: STEPS.length };
}

/** A message written for the person using the app. */
class StepError extends Error {}
/** Technical failure: the raw reason goes to the logs, never to the screen. */
class TechError extends Error {}
function must<T extends { ok: boolean; status: number; data: unknown }>(res: T, what: string): T {
  if (!res.ok) throw new TechError(`${what} failed (HTTP ${res.status}): ${JSON.stringify(res.data).slice(0, 300)}`);
  return res;
}

/** Can this app use the Assets API on this site with the exact call the seed uses? */
export async function assetsUsable(deps: Deps, workspaceId: string | undefined): Promise<boolean> {
  if (workspaceId === undefined) return false;
  const res = await deps.http("app", "GET", `/jsm/assets/workspace/${workspaceId}/v1/objectschema/list`);
  return res.ok;
}

/** A vendor made before the Phone attribute existed gets its demo number. Only fills an empty value, so a number changed on purpose is never overwritten. */
async function fillPhone(deps: Deps, base: string, s: SeedState, v: (typeof VENDORS)[number]): Promise<void> {
  const phoneAttr = s.attrs?.phone;
  if (phoneAttr === undefined || phoneAttr === "") return;
  const found = await deps.http("app", "POST", `${base}/object/aql?includeAttributes=true`, { qlQuery: `Key = "${String(s.vendors?.[v.name] ?? "").replace(/"/gu, "")}"` });
  const object = found.ok ? (found.data?.values as { id?: string | number; attributes?: { objectTypeAttributeId: string; objectAttributeValues: { value?: string }[] }[] }[] | undefined)?.[0] : undefined;
  if (object?.id === undefined) return;
  const current = object.attributes?.find((a) => String(a.objectTypeAttributeId) === phoneAttr)?.objectAttributeValues[0]?.value ?? "";
  if (current !== "") return;
  await deps.http("app", "PUT", `${base}/object/${encodeURIComponent(String(object.id))}`, { objectTypeId: s.typeId, attributes: [{ objectTypeAttributeId: phoneAttr, objectAttributeValues: [{ value: v.phone }] }] });
}

/** Put the demo vendors in a Jira Assets schema. Throws if Assets refuses any write. */
async function assetsVendors(deps: Deps, s: SeedState): Promise<void> {
  const base = `/jsm/assets/workspace/${s.workspaceId}/v1`;
  const schemas = must(await deps.http("app", "GET", `${base}/objectschema/list`), "Assets schemas");
  let schema = (schemas.data.values as { id: string; objectSchemaKey: string; name: string }[]).find((x) => x.name === "Signed As Seen Vendors");
  if (schema === undefined) {
    const created = must(await deps.http("app", "POST", `${base}/objectschema/create`, { name: "Signed As Seen Vendors", objectSchemaKey: "SAAVND", description: "Vendors for the Signed As Seen demo." }), "Create schema");
    schema = created.data as { id: string; objectSchemaKey: string; name: string };
  }
  s.schemaId = String(schema.id);
  const types = must(await deps.http("app", "GET", `${base}/objectschema/${s.schemaId}/objecttypes`), "Assets types");
  let type = (types.data as { id: string; name: string }[]).find((x) => x.name === "Vendor");
  if (type === undefined) {
    const created = must(await deps.http("app", "POST", `${base}/objecttype/create`, { name: "Vendor", description: "A vendor we pay.", iconId: "1", objectSchemaId: s.schemaId }), "Create type");
    type = created.data as { id: string; name: string };
  }
  s.typeId = String(type.id);
  const attrList = must(await deps.http("app", "GET", `${base}/objecttype/${s.typeId}/attributes`), "Assets attributes");
  const attrId: Record<string, string> = {};
  for (const a of attrList.data as { id: string; name: string }[]) attrId[a.name] = String(a.id);
  for (const name of ["Vendor ID", "Bank account", "Payment terms", "Phone"]) {
    if (attrId[name] !== undefined) continue;
    const created = must(await deps.http("app", "POST", `${base}/objecttypeattribute/${s.typeId}`, { name, type: 0, defaultTypeId: 0 }), "Create attribute");
    attrId[name] = String(created.data.id);
  }
  s.attrs = { name: attrId.Name ?? "", vendorId: attrId["Vendor ID"] ?? "", bank: attrId["Bank account"] ?? "", terms: attrId["Payment terms"] ?? "", phone: attrId.Phone ?? "" };
  s.vendors = s.vendors ?? {};
  for (const v of VENDORS) {
    if (s.vendors[v.name] !== undefined) {
      await fillPhone(deps, base, s, v);
      continue;
    }
    const created = must(await deps.http("app", "POST", `${base}/object/create`, { objectTypeId: s.typeId, attributes: [
      { objectTypeAttributeId: s.attrs.name, objectAttributeValues: [{ value: v.name }] },
      { objectTypeAttributeId: s.attrs.vendorId, objectAttributeValues: [{ value: v.id }] },
      { objectTypeAttributeId: s.attrs.bank, objectAttributeValues: [{ value: v.bank }] },
      { objectTypeAttributeId: s.attrs.terms, objectAttributeValues: [{ value: v.terms }] },
      { objectTypeAttributeId: s.attrs.phone ?? "", objectAttributeValues: [{ value: v.phone }] },
    ] }), "Create vendor");
    s.vendors[v.name] = String(created.data.objectKey);
  }
}

/** Run the next incomplete step. Safe to call repeatedly; each step is idempotent. */
export async function seedStep(deps: Deps, accountId: string): Promise<SeedStatus> {
  const state: SeedState = await deps.kv.get<SeedState>(SEED_KEY) ?? { done: [] };
  const next = STEPS.find((s) => !state.done.includes(s));
  if (next === undefined) return seedStatus(deps);
  try {
    delete state.error;
    await RUN[next](deps, state, accountId);
    state.done.push(next);
  } catch (error) {
    if (error instanceof StepError) state.error = error.message;
    else {
      console.error(`[seed] step ${next} failed: ${error instanceof Error ? error.message : "unknown"}`);
      state.error = PLAIN_ERROR;
    }
  }
  await deps.kv.set(SEED_KEY, state);
  const status = await seedStatus(deps);
  return { ...status, step: next };
}

const RUN: Record<(typeof STEPS)[number], (deps: Deps, s: SeedState, accountId: string) => Promise<void>> = {
  /** Check the site has what the demo needs BEFORE creating anything. */
  async preflight(deps, s) {
    const jsm = await deps.http("app", "GET", "/rest/servicedeskapi/info");
    if (!jsm.ok) throw new StepError("Needs Jira Service Management. It is not available on this site, so nothing was created.");
    const ws = await deps.http("app", "GET", "/rest/servicedeskapi/assets/workspace");
    const workspaceId = ws.ok ? (ws.data?.values as { workspaceId?: string }[] | undefined)?.[0]?.workspaceId : undefined;
    if (workspaceId !== undefined) s.workspaceId = workspaceId;
    s.vendorMode = await assetsUsable(deps, workspaceId) ? "assets" : "local";
    const fields = await deps.http("app", "GET", "/rest/api/3/field");
    const rt = ((fields.data as { id: string; schema?: { custom?: string } }[] | null) ?? []).find((x) => x.schema?.custom === "com.atlassian.servicedesk:vp-origin");
    if (rt === undefined) throw new StepError("Jira Service Management is not set up on this site yet. Open Jira Service Management once and create any service space (the blank template is fine), then press Resume setup. Nothing was created.");
    s.rtFieldId = rt.id;
  },

  async project(deps, s, accountId) {
    for (let n = 1; n < 20 && s.projectKey === undefined; n += 1) {
      const key = n === 1 ? "FIN" : `FIN${n}`;
      const probe = await deps.http("app", "GET", `/rest/api/3/project/${key}`);
      if (probe.status === 404) {
        const created = await deps.http("app", "POST", "/rest/api/3/project", { key, name: n === 1 ? "Finance Requests" : `Finance Requests ${n}`, projectTypeKey: "service_desk", projectTemplateKey: TEMPLATE, leadAccountId: accountId, assigneeType: "UNASSIGNED" });
        if (!created.ok) {
          if (created.status === 400 && n < 19) continue; // key or name already used (for example by a deleted project)
          must(created, "Create project");
        }
        s.projectKey = key;
        s.projectId = String(created.data.id);
      }
    }
    if (s.projectKey === undefined) throw new StepError("No free project key FIN..FIN19");
    const proj = must(await deps.http("app", "GET", `/rest/api/3/project/${s.projectKey}`), "Read project");
    s.projectId = String(proj.data.id);
    const type = (proj.data.issueTypes as { id: string; name: string }[]).find((t) => t.name === APPROVAL_TYPE);
    if (type === undefined) throw new StepError(`Project has no "${APPROVAL_TYPE}" issue type`);
    s.issueTypeId = type.id;
  },

  async fields(deps, s) {
    s.fieldIds = {};
    for (const def of FIELD_DEFS) {
      const found = must(await deps.http("app", "GET", `/rest/api/3/field/search?type=custom&query=${encodeURIComponent(def.name)}&maxResults=50`), "Find field");
      const existing = (found.data.values as { id: string; name: string }[]).find((f) => f.name === def.name);
      if (existing !== undefined) { s.fieldIds[def.id] = existing.id; continue; }
      const created = must(await deps.http("app", "POST", "/rest/api/3/field", { name: def.name, type: def.type, searcherKey: def.searcher }), "Create field");
      s.fieldIds[def.id] = String(created.data.id);
    }
  },

  async screens(deps, s) {
    const schemeRes = must(await deps.http("app", "GET", `/rest/api/3/issuetypescreenscheme/project?projectId=${s.projectId}`), "Screen scheme");
    const itss = String((schemeRes.data.values as { issueTypeScreenScheme: { id: string } }[])[0]?.issueTypeScreenScheme.id);
    const mapping = must(await deps.http("app", "GET", `/rest/api/3/issuetypescreenscheme/mapping?issueTypeScreenSchemeId=${itss}&maxResults=100`), "Screen mapping");
    const rows = mapping.data.values as { issueTypeId: string; screenSchemeId: string }[];
    const row = rows.find((r) => r.issueTypeId === s.issueTypeId) ?? rows.find((r) => r.issueTypeId === "default");
    if (row === undefined) throw new StepError("No screen scheme for the approval issue type");
    const scheme = must(await deps.http("app", "GET", `/rest/api/3/screenscheme?id=${row.screenSchemeId}`), "Screen scheme detail");
    const screens = (scheme.data.values as { screens: Record<string, number> }[])[0]?.screens ?? {};
    for (const screenId of new Set(Object.values(screens))) {
      const tabs = must(await deps.http("app", "GET", `/rest/api/3/screens/${screenId}/tabs`), "Screen tabs");
      const tab = (tabs.data as { id: number }[])[0];
      if (tab === undefined) continue;
      const have = must(await deps.http("app", "GET", `/rest/api/3/screens/${screenId}/tabs/${tab.id}/fields`), "Tab fields");
      const present = new Set((have.data as { id: string }[]).map((f) => f.id));
      for (const fieldId of Object.values(s.fieldIds ?? {})) {
        if (present.has(fieldId)) continue;
        must(await deps.http("app", "POST", `/rest/api/3/screens/${screenId}/tabs/${tab.id}/fields`, { fieldId }), "Add field to screen");
      }
    }
  },

  async workflow(deps, s) {
    const names = ["Ready to pay", "Paid"] as const;
    const ids: Record<string, string> = {};
    for (const name of names) {
      const found = must(await deps.http("app", "GET", `/rest/api/3/statuses/search?searchString=${encodeURIComponent(name)}&maxResults=50`), "Find status");
      const hit = (found.data.values as { id: string; name: string }[]).find((x) => x.name === name);
      if (hit !== undefined) { ids[name] = hit.id; continue; }
      const created = must(await deps.http("app", "POST", "/rest/api/3/statuses", { scope: { type: "GLOBAL" }, statuses: [{ name, statusCategory: name === "Paid" ? "DONE" : "IN_PROGRESS", description: name === "Paid" ? "Paid." : "Approved; waiting for payment." }] }), "Create status");
      ids[name] = String((created.data as { id: string }[])[0]?.id);
    }
    const wf = must(await deps.http("app", "POST", "/rest/api/3/workflows", { projectAndIssueTypes: [{ projectId: s.projectId, issueTypeId: s.issueTypeId }] }), "Read workflow");
    const body = wf.data as { statuses: { statusReference: string; name: string }[]; workflows: Record<string, any>[] }; // eslint-disable-line @typescript-eslint/no-explicit-any
    const w = body.workflows[0];
    if (w === undefined) throw new StepError("Workflow not found");
    const refName = (ref: string): string => body.statuses.find((x) => x.statusReference === ref)?.name ?? "";
    const transitions = w.transitions as { id: string; name: string; toStatusReference: string; links?: unknown[] }[];
    if (transitions.some((t) => t.name === "Void approval")) return; // already applied
    const waiting = (w.statuses as { statusReference: string; properties: Record<string, string>; approvalConfiguration?: { fieldId: string; transitionApproved: string } }[]).find((x) => x.approvalConfiguration !== undefined);
    if (waiting?.approvalConfiguration === undefined) throw new StepError("No approval status in the workflow");
    waiting.approvalConfiguration.fieldId = s.fieldIds?.approver ?? "";
    const approved = transitions.find((t) => t.id === waiting.approvalConfiguration?.transitionApproved);
    if (approved === undefined) throw new StepError("Approved transition not found");
    const ready = ids["Ready to pay"] ?? "";
    const paid = ids.Paid ?? "";
    approved.toStatusReference = ready;
    for (const ref of [ready, paid]) (w.statuses as unknown[]).push({ statusReference: ref, layout: { x: 0, y: 0 }, properties: { "jira.issue.editable": "false" }, deprecated: false });
    transitions.push(
      { id: "1101", type: "DIRECTED", toStatusReference: paid, links: [{ fromStatusReference: ready }], name: "Mark paid", description: "", actions: [], validators: [], triggers: [], properties: {} } as never,
      { id: "1102", type: "DIRECTED", toStatusReference: waiting.statusReference, links: [{ fromStatusReference: ready }], name: "Void approval", description: "", actions: [], validators: [], triggers: [], properties: {} } as never,
    );
    const used = new Set((w.statuses as { statusReference: string }[]).map((x) => x.statusReference));
    const statuses = body.statuses.filter((x) => used.has(x.statusReference));
    for (const [name, id] of Object.entries(ids)) if (!statuses.some((x) => x.statusReference === id)) statuses.push({ id, statusReference: id, name, statusCategory: name === "Paid" ? "DONE" : "IN_PROGRESS", scope: { type: "GLOBAL" } } as never);
    void refName;
    must(await deps.http("app", "POST", "/rest/api/3/workflows/update", { statuses, workflows: [{ id: w.id, version: w.version, name: w.name, description: w.description, startPointLayout: w.startPointLayout, statuses: w.statuses, transitions }] }), "Update workflow");
  },

  /** Last step: attach the paid gate to Mark paid so nothing needs wiring by hand. */
  async gate(deps, s) {
    const wf = must(await deps.http("app", "POST", "/rest/api/3/workflows", { projectAndIssueTypes: [{ projectId: s.projectId, issueTypeId: s.issueTypeId }] }), "Read workflow");
    const body = wf.data as { statuses: { statusReference: string }[]; workflows: Record<string, any>[] }; // eslint-disable-line @typescript-eslint/no-explicit-any
    const w = body.workflows[0];
    if (w === undefined) throw new StepError("Workflow not found");
    const transitions = w.transitions as FlowTransition[];
    if (!withPaidGate(transitions, await gateAri())) return;
    const used = new Set((w.statuses as { statusReference: string }[]).map((x) => x.statusReference));
    must(await deps.http("app", "POST", "/rest/api/3/workflows/update", { statuses: body.statuses.filter((x) => used.has(x.statusReference)), workflows: [{ id: w.id, version: w.version, name: w.name, description: w.description, startPointLayout: w.startPointLayout, statuses: w.statuses, transitions }] }), "Attach paid gate");
  },

  async assets(deps, s) {
    if (s.vendorMode !== "local") {
      try { await assetsVendors(deps, s); return; } catch (error) {
        // Some sites can read Assets but not write to it (for example a free plan with no objects left). Fall back to the app's own vendor list.
        console.error(`[seed] Assets write failed, using the local vendor list: ${error instanceof Error ? error.message : "unknown"}`);
        s.vendorMode = "local";
      }
    }
    const list: Record<string, LocalVendor> = {};
    s.vendors = {};
    for (const v of VENDORS) { list[v.id] = { name: v.name, vendorId: v.id, terms: v.terms, phone: v.phone, ...hashBank(await installKey(deps), v.bank) }; s.vendors[v.name] = v.id; }
    await deps.kv.set(VENDORS_KEY, list);
  },

  async config(deps, s) {
    const f = s.fieldIds ?? {};
    const cfg: SaaConfig = {
      projectKey: s.projectKey ?? "", projectId: s.projectId ?? "", workspaceId: s.workspaceId ?? "", schemaId: s.schemaId ?? "", typeId: s.typeId ?? "",
      attrs: s.attrs ?? { name: "", vendorId: "", bank: "", terms: "", phone: "" },
      fields: { amount: f.amount ?? "", vendor: f.vendor ?? "", cost: f.cost ?? "", approver: f.approver ?? "" },
      authority: 10000, vendors: s.vendors ?? {}, vendorMode: s.vendorMode ?? "assets",
    };
    await deps.kv.set(CFG_KEY, cfg);
  },

  async requests(deps, s, accountId) {
    const cfg = await loadConfig(deps);
    if (cfg === undefined) throw new StepError("Config missing");
    const sd = must(await deps.http("app", "GET", `/rest/servicedeskapi/servicedesk/projectId:${s.projectId}`), "Service desk");
    const types = must(await deps.http("app", "GET", `/rest/servicedeskapi/servicedesk/${sd.data.id}/requesttype?limit=100`), "Request types");
    const rt = (types.data.values as { id: string; issueTypeId: string }[]).find((t) => t.issueTypeId === s.issueTypeId);
    if (rt === undefined) throw new StepError("No request type for the approval issue type");
    s.issues = s.issues ?? [];
    const actor = pid(await installKey(deps), accountId);
    for (let i = s.issues.length; i < REQUESTS.length; i += 1) {
      const r = REQUESTS[i];
      if (r === undefined) break;
      const created = must(await deps.http("app", "POST", "/rest/api/3/issue", { fields: {
        project: { key: s.projectKey }, issuetype: { id: s.issueTypeId }, summary: r.summary, [s.rtFieldId ?? "customfield_10010"]: rt.id,
        description: { type: "doc", version: 1, content: [{ type: "paragraph", content: [{ type: "text", text: `Requested by ${r.by} (${r.cost}). Vendor: ${r.vendor}.` }] }] },
        [cfg.fields.amount]: r.amount, [cfg.fields.vendor]: cfg.vendors[r.vendor], [cfg.fields.cost]: r.cost, [cfg.fields.approver]: [{ accountId }],
      } }), "Create request");
      const key = String(created.data.key);
      s.issues.push(key);
      await deps.kv.set(SEED_KEY, s);
      const live = await readLive(deps, cfg, key);
      if (!("error" in live)) await recordEntry(deps, key, live, actor);
    }
  },
};

/** Remove everything the seed created (project, Assets schema, config). Custom fields and statuses are shared and stay. */
export async function seedReset(deps: Deps): Promise<{ ok: boolean; note: string }> {
  const s = await deps.kv.get<SeedState>(SEED_KEY);
  if (s === undefined) return { ok: true, note: "Nothing to reset." };
  const notes: string[] = [];
  if (s.projectKey !== undefined) {
    const res = await deps.http("app", "DELETE", `/rest/api/3/project/${s.projectKey}?enableUndo=false`);
    notes.push(res.ok || res.status === 404 ? "project removed" : `project not removed (HTTP ${res.status})`);
  }
  if (s.workspaceId !== undefined && s.schemaId !== undefined) {
    const res = await deps.http("app", "DELETE", `/jsm/assets/workspace/${s.workspaceId}/v1/objectschema/${s.schemaId}`);
    notes.push(res.ok || res.status === 404 ? "Assets vendors removed" : `Assets vendors not removed (HTTP ${res.status})`);
  }
  for (const key of s.issues ?? []) {
    for (const prefix of ["saa:entry:", "saa:dec:", "saa:void:", "saa:rcpt:", "saa:lock:", "saa:callback:"]) await deps.kv.delete(`${prefix}${key}`);
    for (const prefix of [`saa:served:${key}:`, `saa:seen:${key}:`]) for (const entry of await deps.kv.list(prefix, 100)) await deps.kv.delete(entry.key);
  }
  // A project the admin pointed the app at stays tracked. Only settings for the seed's own project are cleared.
  const cfg = await loadConfig(deps);
  const keepConfig = cfg?.custom === true && cfg.projectKey !== s.projectKey;
  if (!keepConfig) {
    await deps.kv.delete(VENDORS_KEY);
    await deps.kv.delete(CFG_KEY);
    for (const e of await deps.kv.list("saa:bankby:", 100)) await deps.kv.delete(e.key);
  }
  await deps.kv.delete(SEED_KEY);
  return { ok: true, note: notes.join("; ") };
}

