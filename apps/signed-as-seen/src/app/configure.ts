import { CFG_KEY, READY, WAITING, addLocalVendor, loadConfig } from "./live.js";
import type { SaaConfig } from "./live.js";
import type { Deps } from "./platform.js";

export interface ConfigInput { projectKey: string; fields: { amount: string; vendor: string; cost: string; approver: string } }
export interface ProjectOption { key: string; name: string; id: string }
export interface FieldOption { id: string; name: string; kind: "number" | "text" | "user" | "other" }

export async function isAdmin(deps: Deps): Promise<boolean> {
  const res = await deps.http("user", "GET", "/rest/api/3/mypermissions?permissions=ADMINISTER");
  return res.ok && res.data?.permissions?.ADMINISTER?.havePermission === true;
}

const FIELD_ID = /^customfield_\d{4,9}$/u;
const PROJECT_KEY = /^[A-Z][A-Z0-9_]{1,9}$/u;
const KINDS = ["amount", "vendor", "cost", "approver"] as const;

const kindOf = (schema: { type?: string; items?: string } | undefined): FieldOption["kind"] => {
  if (schema?.type === "number") return "number";
  if (schema?.type === "string") return "text";
  if (schema?.type === "array" && schema.items === "user") return "user";
  if (schema?.type === "user") return "user";
  return "other";
};

/** What the form needs: service projects and the custom fields on the site. */
export async function configOptions(deps: Deps): Promise<{ ok: boolean; message?: string; projects: ProjectOption[]; fields: FieldOption[]; current: { projectKey: string; custom: boolean; fields: Record<string, string> } | null }> {
  const projects: ProjectOption[] = [];
  for (let start = 0; start < 200; start += 50) {
    const res = await deps.http("user", "GET", `/rest/api/3/project/search?typeKey=service_desk&maxResults=50&startAt=${start}`);
    if (!res.ok) return { ok: false, message: "Could not load your projects.", projects: [], fields: [], current: null };
    const values = (res.data?.values ?? []) as { key: string; name: string; id: string }[];
    projects.push(...values.map((p) => ({ key: String(p.key), name: String(p.name), id: String(p.id) })));
    if (res.data?.isLast !== false || values.length === 0) break;
  }
  const fieldRes = await deps.http("user", "GET", "/rest/api/3/field");
  if (!fieldRes.ok) return { ok: false, message: "Could not load your fields.", projects, fields: [], current: null };
  const fields = ((fieldRes.data ?? []) as { id: string; name: string; custom?: boolean; schema?: { type?: string; items?: string } }[])
    .filter((f) => f.custom === true && FIELD_ID.test(f.id))
    .map((f) => ({ id: f.id, name: f.name, kind: kindOf(f.schema) }));
  const cfg = await loadConfig(deps);
  return { ok: true, projects, fields, current: cfg === undefined ? null : { projectKey: cfg.projectKey, custom: cfg.custom === true, fields: { ...cfg.fields } } };
}

/** Validate and save the settings for an existing project. Never deletes or edits anything in Jira. */
export async function configure(deps: Deps, input: unknown): Promise<{ ok: boolean; message: string }> {
  const i = (input ?? {}) as Partial<ConfigInput>;
  const projectKey = String(i.projectKey ?? "").trim();
  if (!PROJECT_KEY.test(projectKey)) return { ok: false, message: "Choose a project." };
  const raw = (i.fields ?? {}) as Record<string, unknown>;
  const fields = {} as Record<(typeof KINDS)[number], string>;
  for (const k of KINDS) {
    const id = String(raw[k] ?? "").trim();
    if (!FIELD_ID.test(id)) return { ok: false, message: `Choose a field for ${k}.` };
    fields[k] = id;
  }
  if (new Set(Object.values(fields)).size !== KINDS.length) return { ok: false, message: "Use a different field for each of the four." };

  const proj = await deps.http("user", "GET", `/rest/api/3/project/${encodeURIComponent(projectKey)}`);
  if (!proj.ok) return { ok: false, message: "That project was not found, or you cannot see it." };
  if (proj.data?.projectTypeKey !== "service_desk") return { ok: false, message: "Choose a service project." };

  const st = await deps.http("user", "GET", `/rest/api/3/project/${encodeURIComponent(projectKey)}/statuses`);
  if (!st.ok) return { ok: false, message: "Could not read the project's workflow. Try again." };
  const names = new Set(((st.data ?? []) as { statuses?: { name?: string }[] }[]).flatMap((t) => (t.statuses ?? []).map((x) => String(x.name ?? ""))));
  const missing = [WAITING, READY].filter((n) => !names.has(n));
  if (missing.length > 0) return { ok: false, message: `The project's workflow needs a status named ${missing.map((m) => `"${m}"`).join(" and ")}. See the setup steps below.` };

  const fieldRes = await deps.http("user", "GET", "/rest/api/3/field");
  if (!fieldRes.ok) return { ok: false, message: "Could not check the fields. Try again." };
  const known = new Map(((fieldRes.data ?? []) as { id: string; schema?: { type?: string; items?: string } }[]).map((f) => [f.id, kindOf(f.schema)]));
  const want: Record<(typeof KINDS)[number], FieldOption["kind"]> = { amount: "number", vendor: "text", cost: "text", approver: "user" };
  for (const k of KINDS) {
    const kind = known.get(fields[k]);
    if (kind === undefined) return { ok: false, message: `The ${k} field was not found.` };
    if (kind !== want[k]) return { ok: false, message: `The ${k} field must be a ${want[k] === "user" ? "user picker" : want[k]} field.` };
  }

  const prev = await loadConfig(deps);
  const cfg: SaaConfig = {
    projectKey, projectId: String(proj.data.id ?? ""), workspaceId: "", schemaId: "", typeId: "",
    attrs: { name: "", vendorId: "", bank: "", terms: "", phone: "" },
    fields, authority: prev?.authority ?? 10000, vendors: prev?.vendorMode === "local" ? prev.vendors : {}, vendorMode: "local", custom: true,
  };
  await deps.kv.set(CFG_KEY, cfg);
  return { ok: true, message: `Signed As Seen now watches ${projectKey}.` };
}

const ADMIN_ONLY = "Only a Jira site admin can change this.";

/** Admin-only wrappers used by the resolvers. */
export async function configOptionsAsAdmin(deps: Deps): Promise<Awaited<ReturnType<typeof configOptions>> & { forbidden?: boolean }> {
  if (!(await isAdmin(deps))) return { ok: false, forbidden: true, message: ADMIN_ONLY, projects: [], fields: [], current: null };
  return configOptions(deps);
}

export async function configureAsAdmin(deps: Deps, input: unknown): Promise<{ ok: boolean; message: string }> {
  if (!(await isAdmin(deps))) return { ok: false, message: ADMIN_ONLY };
  return configure(deps, input);
}

const VENDOR_KEY = /^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/u;

/** Admin-only: add a vendor to the app's own list. */
export async function addVendorAsAdmin(deps: Deps, input: unknown): Promise<{ ok: boolean; message: string }> {
  if (!(await isAdmin(deps))) return { ok: false, message: "Only a Jira site admin can change a vendor." };
  const cfg = await loadConfig(deps);
  if (cfg === undefined || cfg.vendorMode !== "local") return { ok: false, message: "This site keeps vendors in Assets." };
  const i = (input ?? {}) as Record<string, unknown>;
  const v = { key: String(i.key ?? "").trim(), name: String(i.name ?? "").trim(), vendorId: String(i.vendorId ?? "").trim(), bank: String(i.bank ?? "").replace(/\s+/gu, ""), terms: String(i.terms ?? "").trim(), phone: String(i.phone ?? "").trim().slice(0, 25) };
  if (!VENDOR_KEY.test(v.key)) return { ok: false, message: "Enter the vendor key exactly as it appears in the request's vendor field." };
  if (v.name.length === 0 || v.name.length > 120) return { ok: false, message: "Enter the vendor's legal name." };
  if (!/^[0-9A-Za-z-]{6,34}$/u.test(v.bank)) return { ok: false, message: "Enter the bank account number (6 to 34 letters or digits)." };
  const added = await addLocalVendor(deps, { ...v, vendorId: v.vendorId.slice(0, 40) || v.key, terms: v.terms.slice(0, 40) || "Net 30" });
  return added ? { ok: true, message: `Added ${v.name}.` } : { ok: false, message: "A vendor with that key is already on the list." };
}
