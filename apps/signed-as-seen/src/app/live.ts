import { buildSnapshot } from "../engine/index.js";
import type { HashedSnapshot, SnapshotInput } from "../engine/index.js";
import { installKey } from "./platform.js";
import { pid } from "../engine/index.js";
import { hmacHex } from "@forge-core/core-common";
import type { Deps } from "./platform.js";

export interface SaaConfig {
  projectKey: string;
  projectId: string;
  workspaceId: string;
  schemaId: string;
  typeId: string;
  attrs: { name: string; vendorId: string; bank: string; terms: string; phone?: string };
  fields: { amount: string; vendor: string; cost: string; approver: string };
  authority: number;
  vendors: Record<string, string>;
  /** "assets" = the vendor's record lives in Assets; "local" = this site has no Assets API access, so vendors live in the app's own list. */
  vendorMode?: "assets" | "local";
  /** True when an admin pointed the app at an existing project (not created by the demo seed). Demo reset leaves it alone. */
  custom?: boolean;
}

export const VENDORS_KEY = "saa:vendors";
/** A vendor kept in the app (only when the Assets API is not available). The bank account is a keyed hash plus the last 4 characters; the full number is never stored. */
export interface LocalVendor { name: string; vendorId: string; bankHmac: string; bankLast4: string; terms: string; phone?: string; /** When the phone number last changed. Undefined = since the vendor was added. */ phoneAt?: string }
type StoredVendor = Partial<LocalVendor> & { name: string; vendorId: string; terms: string; bank?: string };

export function hashBank(key: string, raw: string): { bankHmac: string; bankLast4: string } {
  return { bankHmac: hmacHex(key, `val:${raw}`), bankLast4: raw.slice(-4) };
}

const phoneOf = (v: { phone?: string; phoneAt?: string }): { phone?: string; phoneAt?: string } => ({ ...(v.phone === undefined || v.phone === "" ? {} : { phone: v.phone }), ...(v.phoneAt === undefined ? {} : { phoneAt: v.phoneAt }) });

/** Read the vendor list. Records written by older versions that still hold a raw number are converted to hash plus last 4 and rewritten. */
export async function readLocalVendors(deps: Deps): Promise<Record<string, LocalVendor>> {
  const stored = await deps.kv.get<Record<string, StoredVendor>>(VENDORS_KEY) ?? {};
  const key = await installKey(deps);
  let changed = false;
  const out: Record<string, LocalVendor> = {};
  for (const [id, v] of Object.entries(stored)) {
    if (v.bank !== undefined) {
      out[id] = { name: v.name, vendorId: v.vendorId, terms: v.terms, ...hashBank(key, v.bank), ...phoneOf(v) };
      changed = true;
    } else out[id] = { name: v.name, vendorId: v.vendorId, terms: v.terms, bankHmac: v.bankHmac ?? "", bankLast4: v.bankLast4 ?? "", ...phoneOf(v) };
  }
  if (changed) await deps.kv.set(VENDORS_KEY, out);
  return out;
}

/** Change a local vendor's bank account. The number is hashed here and then discarded. */
export async function setLocalBank(deps: Deps, vendorKey: string, rawBank: string, accountId?: string): Promise<boolean> {
  const all = await readLocalVendors(deps);
  const v = all[vendorKey];
  if (v === undefined) return false;
  const key = await installKey(deps);
  await deps.kv.set(VENDORS_KEY, { ...all, [vendorKey]: { ...v, ...hashBank(key, rawBank) } });
  if (accountId !== undefined) await deps.kv.set(bankByKey(vendorKey), { pid: pid(key, accountId), at: deps.clock.now().toISOString() } satisfies BankEdit);
  return true;
}

/** Change a local vendor's phone number and remember when. */
export async function setLocalPhone(deps: Deps, vendorKey: string, phone: string): Promise<boolean> {
  const all = await readLocalVendors(deps);
  const v = all[vendorKey];
  if (v === undefined) return false;
  await deps.kv.set(VENDORS_KEY, { ...all, [vendorKey]: { ...v, phone, phoneAt: deps.clock.now().toISOString() } });
  return true;
}

/** Add a vendor to the app's own list (used on sites without Assets, or on a project an admin chose). The bank number is hashed here and then discarded. */
export async function addLocalVendor(deps: Deps, v: { key: string; name: string; vendorId: string; bank: string; terms: string; phone?: string }): Promise<boolean> {
  const all = await readLocalVendors(deps);
  if (all[v.key] !== undefined) return false;
  const key = await installKey(deps);
  await deps.kv.set(VENDORS_KEY, { ...all, [v.key]: { name: v.name, vendorId: v.vendorId, terms: v.terms, ...hashBank(key, v.bank), ...(v.phone === undefined || v.phone === "" ? {} : { phone: v.phone }) } });
  return true;
}

/** Who last changed a local vendor's bank account (pseudonymised), so the same person cannot give the new approval. */
export interface BankEdit { pid: string; at: string }
export const bankByKey = (vendorKey: string): string => `saa:bankby:${vendorKey}`;

export const CFG_KEY = "saa:cfg";
export const WAITING = "Waiting for approval";
export const READY = "Ready to pay";

export async function loadConfig(deps: Deps): Promise<SaaConfig | undefined> {
  return await deps.kv.get<SaaConfig>(CFG_KEY);
}

export interface LiveRead {
  hashed: HashedSnapshot;
  status: string;
  amount: number;
  vendor: { key: string; name: string; bankMask: string; vendorId: string; terms: string; phone?: string } | null;
  fields: { label: string; value: string }[];
  attachments: { name: string; size: number }[];
  summary: string;
  costCentre: string;
  /** Assets object id of the vendor, used to read who last changed it. Not shown to the approver. */
  vendorObjectId?: string;
  /** Keyed hash of the vendor's bank account, used to check a payment file. Never sent to the browser. */
  bankHmac?: string;
  /** Who raised the request. Read live for the self-approval rule; never hashed and never stored. */
  reporter?: { accountId: string; displayName?: string };
  /** Local vendors only: when the phone number last changed (undefined = since the vendor was added). */
  phoneAt?: string;
}

interface AssetValue { objectTypeAttributeId: string; objectAttributeValues: { value?: string }[] }

/** Read the request and the vendor's Assets record right now (never cached) and hash exactly what an approver would see. */
export async function readLive(deps: Deps, cfg: SaaConfig, issueKey: string): Promise<LiveRead | { error: string }> {
  const ids = [cfg.fields.amount, cfg.fields.vendor, cfg.fields.cost];
  const issue = await deps.http("app", "GET", `/rest/api/3/issue/${encodeURIComponent(issueKey)}?fields=summary,status,issuetype,attachment,reporter,${ids.join(",")}`);
  if (!issue.ok) return { error: `ISSUE_${issue.status}` };
  const f = issue.data.fields as Record<string, unknown>;
  const summary = String(f.summary ?? "");
  const amount = Number(f[cfg.fields.amount] ?? 0);
  const costCentre = String(f[cfg.fields.cost] ?? "");
  const vendorKey = String(f[cfg.fields.vendor] ?? "").trim();
  const status = String((f.status as { name?: string } | undefined)?.name ?? "");
  const attachments = ((f.attachment as { id: string; filename: string; size: number }[] | undefined) ?? []).map((a) => ({ id: String(a.id), name: a.filename, size: Number(a.size), sha256: null }));

  let vendor: LiveRead["vendor"] = null;
  let vendorObjectId: string | undefined;
  let bankHmac: string | undefined;
  let phoneAt: string | undefined;
  const assets: NonNullable<SnapshotInput["assets"]> = [];
  if (vendorKey.length > 0 && cfg.vendorMode === "local") {
    const local = (await readLocalVendors(deps))[vendorKey];
    if (local !== undefined) {
      vendor = { key: vendorKey, name: local.name, bankMask: `••${local.bankLast4}`, vendorId: local.vendorId, terms: local.terms, ...(local.phone === undefined ? {} : { phone: local.phone }) };
      phoneAt = local.phoneAt;
      bankHmac = local.bankHmac;
      assets.push({ objectKey: vendorKey, attrs: {
        "Legal name": { value: local.name },
        "Vendor ID": { value: local.vendorId },
        "Bank account": { value: "", hashed: { hmac: local.bankHmac, mask: `••${local.bankLast4}` } },
        "Payment terms": { value: local.terms },
      } });
    }
  } else if (vendorKey.length > 0) {
    const aql = await deps.http("app", "POST", `/jsm/assets/workspace/${cfg.workspaceId}/v1/object/aql?includeAttributes=true`, { qlQuery: `Key = "${vendorKey.replace(/"/gu, "")}"` });
    if (!aql.ok) return { error: `ASSETS_${aql.status}` };
    const object = (aql.data.values as { id?: string | number; attributes?: AssetValue[] }[] | undefined)?.[0];
    if (object?.attributes !== undefined) {
      if (object.id !== undefined) vendorObjectId = String(object.id);
      const val = (id: string): string => object.attributes?.find((a) => String(a.objectTypeAttributeId) === id)?.objectAttributeValues[0]?.value ?? "";
      const bank = val(cfg.attrs.bank);
      bankHmac = hashBank(await installKey(deps), bank.replace(/\s+/gu, "")).bankHmac;
      vendor = { key: vendorKey, name: val(cfg.attrs.name), bankMask: `••${bank.slice(-4)}`, vendorId: val(cfg.attrs.vendorId), terms: val(cfg.attrs.terms) };
      const phone = cfg.attrs.phone === undefined || cfg.attrs.phone === "" ? "" : val(cfg.attrs.phone).trim();
      if (phone !== "") vendor.phone = phone;
      assets.push({ objectKey: vendorKey, attrs: {
        "Legal name": { value: vendor.name },
        "Vendor ID": { value: vendor.vendorId },
        "Bank account": { value: bank, sensitive: true },
        "Payment terms": { value: vendor.terms },
      } });
    }
  }
  const input: SnapshotInput = {
    issue: issueKey,
    requestTypeId: "purchase",
    fields: [
      { key: "summary", label: "Request", type: "summary", value: summary },
      { key: "amount", label: "Amount (USD)", type: "number", value: amount },
      { key: "cost", label: "Cost centre", type: "text", value: costCentre },
      { key: "vendor", label: "Vendor", type: "assets-reference", value: vendorKey },
    ],
    assets,
    attachments,
  };
  const hashed = await buildSnapshot(input, await installKey(deps));
  const rep = f.reporter as { accountId?: string; displayName?: string } | null | undefined;
  return {
    ...(rep?.accountId === undefined ? {} : { reporter: { accountId: rep.accountId, ...(rep.displayName === undefined ? {} : { displayName: rep.displayName }) } }),
    ...(phoneAt === undefined ? {} : { phoneAt }),
    hashed, status, amount, vendor, summary, costCentre,
    ...(vendorObjectId === undefined ? {} : { vendorObjectId }),
    ...(bankHmac === undefined ? {} : { bankHmac }),
    attachments: attachments.map((a) => ({ name: a.name, size: a.size })),
    fields: [
      { label: "Request", value: summary },
      { label: "Amount (USD)", value: `$${amount.toLocaleString("en-US")}` },
      { label: "Cost centre", value: costCentre },
    ],
  };
}
