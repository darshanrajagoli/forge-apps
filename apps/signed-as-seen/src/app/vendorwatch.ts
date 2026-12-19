import { jiraTimeMs, pid } from "../engine/index.js";
import { bankByKey } from "./live.js";
import type { BankEdit, LiveRead, SaaConfig } from "./live.js";
import { installKey } from "./platform.js";
import type { Deps } from "./platform.js";

export const BANK_WINDOW_DAYS = 30;
export const PHONE_MIN_DAYS = 14;
const DAY = 86_400_000;

/** The latest change to the vendor's bank account inside the window. Only pseudonyms are kept; names are read live and never stored. */
export interface BankChange { at: string; actorPid?: string; actorName?: string; actorPids: string[] }

export interface VendorFacts {
  bank?: BankChange;
  /** When the phone number last changed (any age), not counting the vendor's creation. Undefined = unchanged since the vendor was added. */
  phoneChangedAt?: string;
}

interface HistoryRow {
  actor?: { accountId?: string; key?: string; name?: string; displayName?: string };
  affectedAttribute?: string;
  created?: string;
  type?: string;
  oldValue?: unknown;
}

/** Creation rows (the first value an attribute ever gets) are not changes. A row that does not say is counted, so the check errs toward asking for a callback. */
function isCreation(r: HistoryRow): boolean {
  if (/creat/iu.test(String(r.type ?? ""))) return true;
  return r.oldValue === "" || r.oldValue === null || (Array.isArray(r.oldValue) && r.oldValue.length === 0);
}

async function assetsRows(deps: Deps, cfg: SaaConfig, live: LiveRead): Promise<HistoryRow[] | "unreadable" | undefined> {
  if (live.vendorObjectId === undefined) return undefined;
  const res = await deps.http("app", "GET", `/jsm/assets/workspace/${cfg.workspaceId}/v1/object/${encodeURIComponent(live.vendorObjectId)}/history`);
  if (!res.ok) return "unreadable";
  return (Array.isArray(res.data) ? res.data : (res.data?.values as unknown[] | undefined) ?? []) as HistoryRow[];
}

/** What the vendor's history says about the bank account and the phone number. "unreadable" when the history cannot be read, so callers can fail closed. */
export async function vendorFacts(deps: Deps, cfg: SaaConfig, live: LiveRead, sinceMs = Number.NaN): Promise<VendorFacts | "unreadable"> {
  if (live.vendor === null) return {};
  const now = deps.clock.now().getTime();
  const start = Number.isFinite(sinceMs) ? Math.min(now - BANK_WINDOW_DAYS * DAY, sinceMs) : now - BANK_WINDOW_DAYS * DAY;
  const key = await installKey(deps);

  if (cfg.vendorMode === "local") {
    const edit = await deps.kv.get<BankEdit>(bankByKey(live.vendor.key));
    const facts: VendorFacts = {};
    const at = edit === undefined ? Number.NaN : jiraTimeMs(edit.at);
    if (edit !== undefined && Number.isFinite(at) && at >= start) facts.bank = { at: edit.at, actorPid: edit.pid, actorPids: [edit.pid] };
    if (live.phoneAt !== undefined) facts.phoneChangedAt = live.phoneAt;
    return facts;
  }

  const rows = await assetsRows(deps, cfg, live);
  if (rows === "unreadable") return "unreadable";
  if (rows === undefined) return {};
  const facts: VendorFacts = {};
  const actors = new Set<string>();
  let bestBank = Number.NEGATIVE_INFINITY;
  let bestPhone = Number.NEGATIVE_INFINITY;
  for (const r of rows) {
    if (isCreation(r)) continue;
    const at = jiraTimeMs(r.created ?? "");
    if (!Number.isFinite(at)) continue;
    const attr = r.affectedAttribute ?? "";
    if (/bank/iu.test(attr) && at >= start && at <= now + DAY) {
      const id = r.actor?.accountId ?? r.actor?.key ?? r.actor?.name;
      if (id !== undefined) actors.add(pid(key, id));
      if (at > bestBank) {
        bestBank = at;
        const name = r.actor?.displayName;
        facts.bank = { at: r.created ?? "", ...(id === undefined ? {} : { actorPid: pid(key, id) }), ...(name === undefined || name === "" ? {} : { actorName: name }), actorPids: [] };
      }
    }
    if (/phone/iu.test(attr) && at > bestPhone) {
      bestPhone = at;
      facts.phoneChangedAt = r.created ?? "";
    }
  }
  if (facts.bank !== undefined) facts.bank.actorPids = [...actors];
  return facts;
}

/** The bank account change inside the last 30 days (or since `sinceMs`, if that is older), if any. */
export async function recentBankChange(deps: Deps, cfg: SaaConfig, live: LiveRead, sinceMs = Number.NaN): Promise<BankChange | undefined | "unreadable"> {
  const facts = await vendorFacts(deps, cfg, live, sinceMs);
  return facts === "unreadable" ? "unreadable" : facts.bank;
}

/** Days since the vendor's phone number last changed, when that is under 14 days ago. */
export function phoneTooNew(deps: Deps, facts: VendorFacts): number | undefined {
  if (facts.phoneChangedAt === undefined) return undefined;
  const at = jiraTimeMs(facts.phoneChangedAt);
  if (!Number.isFinite(at)) return undefined;
  const age = deps.clock.now().getTime() - at;
  return age < PHONE_MIN_DAYS * DAY ? Math.max(0, Math.floor(age / DAY)) : undefined;
}

export function agoText(days: number): string {
  return days === 0 ? "today" : days === 1 ? "1 day ago" : `${days} days ago`;
}
