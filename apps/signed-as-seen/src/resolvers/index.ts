import ResolverModule from "@forge/resolver";
import { configOptionsAsAdmin, configureAsAdmin, addVendorAsAdmin, isAdmin } from "../app/configure.js";
import { decide, getPacket, recordCallback, refresh } from "../app/guard.js";
import { loadConfig, readLocalVendors, setLocalBank, setLocalPhone } from "../app/live.js";
import { checkPayFile } from "../app/payfile.js";
import { forgeDeps } from "../app/platform.js";
import type { Deps } from "../app/platform.js";
import { seedReset, seedStatus, seedStep } from "../app/seed.js";

interface Req {
  payload?: Record<string, unknown>;
  context: { accountId?: string; extension?: { issue?: { key?: string }; request?: { key?: string } } };
}

const resolver = new ResolverModule.default();

const issueOf = (req: Req): string => req.context.extension?.issue?.key ?? req.context.extension?.request?.key ?? "";

/** The full-page view has no issue in its context; it shows request #1 of the demo site. */
async function keyOf(deps: Deps, req: Req): Promise<string> {
  const fromContext = issueOf(req);
  if (fromContext !== "") return fromContext;
  if (req.payload?.issueKey !== "first") return "";
  return (await seedStatus(deps)).firstIssueKey ?? "";
}

async function untracked(deps: Deps, key: string): Promise<boolean> {
  const cfg = await loadConfig(deps);
  return cfg === undefined || !key.startsWith(`${cfg.projectKey}-`);
}

resolver.define("saa.packet", async (req: Req) => {
  const deps = forgeDeps();
  const key = await keyOf(deps, req);
  const cfg = await loadConfig(deps);
  if (cfg === undefined || !key.startsWith(`${cfg.projectKey}-`)) return { ok: false, code: "UNTRACKED", message: "Not tracked." };
  return getPacket(deps, cfg, key, req.context.accountId ?? "");
});

resolver.define("saa.decide", async (req: Req) => {
  const deps = forgeDeps();
  const key = await keyOf(deps, req);
  const cfg = await loadConfig(deps);
  if (cfg === undefined || await untracked(deps, key)) return { ok: false, code: "UNTRACKED", message: "Not tracked." };
  const p = req.payload ?? {};
  const decision = p.decision === "decline" ? "decline" : "approve";
  return decide(deps, cfg, key, { decision, hash: String(p.hash ?? ""), justification: String(p.justification ?? "") }, req.context.accountId ?? "");
});

/** A second person records that they phoned the vendor on a number already on file. Not the approver, not whoever changed the bank account. */
resolver.define("saa.callback", async (req: Req) => {
  const deps = forgeDeps();
  const key = await keyOf(deps, req);
  const cfg = await loadConfig(deps);
  if (cfg === undefined || await untracked(deps, key)) return { ok: false, code: "UNTRACKED", message: "Not tracked." };
  const p = req.payload ?? {};
  return recordCallback(deps, cfg, key, { hash: String(p.hash ?? ""), contact: String(p.contact ?? ""), onFile: p.onFile === true }, req.context.accountId ?? "");
});

resolver.define("saa.refresh", async (req: Req) => {
  const deps = forgeDeps();
  const key = await keyOf(deps, req);
  const cfg = await loadConfig(deps);
  if (cfg === undefined || await untracked(deps, key)) return { state: "NOT_APPROVED" };
  return refresh(deps, cfg, key);
});

resolver.define("saa.seed.status", async () => {
  const deps = forgeDeps();
  if (!(await isAdmin(deps))) return { forbidden: true, state: "idle", done: 0, total: 0 };
  return seedStatus(deps);
});

resolver.define("saa.seed.step", async (req: Req) => {
  const deps = forgeDeps();
  if (!(await isAdmin(deps))) return { forbidden: true, state: "idle", done: 0, total: 0 };
  return seedStep(deps, req.context.accountId ?? "");
});

resolver.define("saa.seed.reset", async () => {
  const deps = forgeDeps();
  if (!(await isAdmin(deps))) return { ok: false, note: "Admins only." };
  return seedReset(deps);
});

resolver.define("saa.configOptions", async () => {
  const deps = forgeDeps();
  return configOptionsAsAdmin(deps);
});

resolver.define("saa.configure", async (req: Req) => {
  const deps = forgeDeps();
  return configureAsAdmin(deps, req.payload);
});

/** The vendor list shown on sites where Assets is not available (admins only to change). Bank numbers are never sent back, only the last 4 digits. */
resolver.define("saa.vendors.list", async () => {
  const deps = forgeDeps();
  const cfg = await loadConfig(deps);
  if (cfg === undefined || cfg.vendorMode !== "local") return { mode: "assets", vendors: [] };
  const all = await readLocalVendors(deps);
  return { mode: "local", custom: cfg.custom === true, vendors: Object.entries(all).map(([key, v]) => ({ key, name: v.name, vendorId: v.vendorId, bankMask: `••${v.bankLast4}`, terms: v.terms, phone: v.phone ?? "" })) };
});

/** Demo hook: change a local vendor's bank account, its phone number, or both at once (the fraud pattern). Admins only. */
resolver.define("saa.vendors.save", async (req: Req) => {
  const deps = forgeDeps();
  if (!(await isAdmin(deps))) return { ok: false, message: "Only a Jira site admin can change a vendor." };
  const cfg = await loadConfig(deps);
  const key = String(req.payload?.key ?? "");
  const bank = String(req.payload?.bank ?? "").replace(/\s+/gu, "");
  const phone = String(req.payload?.phone ?? "").trim();
  if (cfg === undefined || cfg.vendorMode !== "local") return { ok: false, message: "This site keeps vendors in Assets." };
  if (bank === "" && phone === "") return { ok: false, message: "Enter a new account number, a new phone number, or both." };
  if (bank !== "" && !/^[0-9A-Za-z-]{6,34}$/u.test(bank)) return { ok: false, message: "Enter the new account number (6 to 34 letters or digits)." };
  if (phone !== "" && !/^\+?[0-9][0-9 ()-]{5,24}$/u.test(phone)) return { ok: false, message: "Enter the new phone number, for example +1 555 0142." };
  if (bank !== "" && !(await setLocalBank(deps, key, bank, req.context.accountId))) return { ok: false, message: "Unknown vendor." };
  if (phone !== "" && !(await setLocalPhone(deps, key, phone))) return { ok: false, message: "Unknown vendor." };
  return { ok: true };
});

/** Check a payment file against what was approved, before it goes to the bank. Read-only; account numbers are hashed in memory and never kept. */
resolver.define("saa.payfile", async (req: Req) => {
  const deps = forgeDeps();
  if (!(await isAdmin(deps))) return { ok: false, message: "Only a Jira site admin can check a payment file." };
  const cfg = await loadConfig(deps);
  if (cfg === undefined) return { ok: false, message: "Set up the demo site or choose a project first." };
  return checkPayFile(deps, cfg, String(req.payload?.text ?? ""));
});

resolver.define("saa.vendors.add", async (req: Req) => addVendorAsAdmin(forgeDeps(), req.payload));

export const handler = resolver.getDefinitions();
