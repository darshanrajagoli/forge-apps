import { forgeKv, systemClock } from "@forge-core/core-common";
import { CoreError } from "@forge-core/core-common";
import { defineInput } from "@forge-core/core-agentkit";
import { createRegistry, defineAction, exportHandlers, genManifest as generateManifest } from "@forge-core/core-agent";
import { sha256Hex } from "@forge-core/core-common";
import { pid, verifyReceiptChain } from "./engine/index.js";
import type { ReceiptRow } from "./engine/index.js";
import { humanDiff } from "./app/diff-view.js";
import type { ShownChange } from "./app/diff-view.js";
import { k } from "./app/guard.js";
import type { Stored, VoidRecord } from "./app/guard.js";
import { READY, WAITING, loadConfig, readLive } from "./app/live.js";
import { forgeHttp, forgeSecrets, installKey } from "./app/platform.js";
import type { Deps } from "./app/platform.js";

const KEY_PATTERN = /^[A-Z][A-Z0-9_]+-\d+$/u;
const issueProp = { type: "string", title: "Issue key", description: "Jira issue key of the payment request, such as FIN-1.", required: true, maxLength: 40, trim: true, pattern: "^[A-Z][A-Z0-9_]+-\\d+$" } as const;

export type ApprovalState = "valid" | "voided" | "awaiting" | "changed" | "unchecked" | "closed";

export interface ApprovalStatus {
  issueKey: string;
  state: ApprovalState;
  answer: string;
  jiraStatus: string;
  approvedBy?: string;
  approvedAt?: string;
  approvedHash12?: string;
  currentHash12: string;
  vendor?: { name: string; bankLast4: string };
  voidedAt?: string;
  changes?: ShownChange[];
}

const fail = (code: string, message: string, hint?: string): CoreError => new CoreError({ code, message, retriable: false, ...(hint === undefined ? {} : { hint }) });

/** Display name for the approver, found by pseudonym: only a person whose pid matches the stored one is named. Falls back to the short reference. */
async function approverName(deps: Deps, issueKey: string, storedPid: string): Promise<string> {
  const fallback = `approver ref ${storedPid.slice(0, 8)}`;
  if (storedPid === "baseline" || storedPid === "app") return storedPid;
  try {
    const res = await deps.http("app", "GET", `/rest/servicedeskapi/request/${encodeURIComponent(issueKey)}/approval`);
    const list = (res.ok ? res.data?.values : undefined) as { finalDecision?: string; approvers?: { approver?: { accountId?: string; displayName?: string }; approverDecision?: string }[] }[] | undefined;
    const approved = [...(list ?? [])].reverse().find((a) => a.finalDecision === "approved");
    const who = approved?.approvers?.find((a) => a.approverDecision === "approved" || a.approverDecision === "approve")?.approver;
    if (who?.accountId === undefined) return fallback;
    if (pid(await installKey(deps), who.accountId) !== storedPid) return fallback;
    if (who.displayName !== undefined && who.displayName !== "") return who.displayName;
    const user = await deps.http("app", "GET", `/rest/api/3/user?accountId=${encodeURIComponent(who.accountId)}`);
    const name = user.ok ? user.data?.displayName : undefined;
    return typeof name === "string" && name !== "" ? name : fallback;
  } catch { return fallback; }
}

/** Read-only: is the approval on this request still the one the approver gave, and if not, what changed. Writes nothing. */
export async function approvalStatusImpl(deps: Deps, issueKey: string): Promise<ApprovalStatus> {
  if (!KEY_PATTERN.test(issueKey)) throw fail("VALIDATION", "Give an issue key such as FIN-1.");
  const cfg = await loadConfig(deps);
  if (cfg === undefined) throw fail("NOT_SET_UP", "Signed As Seen is not set up on this site.", "A site admin opens Apps > Signed As Seen > Set up demo site.");
  if (!issueKey.startsWith(`${cfg.projectKey}-`)) throw fail("NOT_TRACKED", `Signed As Seen only watches ${cfg.projectKey} requests.`);
  const visible = await deps.http("user", "GET", `/rest/api/3/issue/${encodeURIComponent(issueKey)}?fields=status`);
  if (!visible.ok) throw fail("NOT_FOUND_OR_FORBIDDEN", "Issue not found or you cannot see it.");
  const live = await readLive(deps, cfg, issueKey);
  if ("error" in live) throw fail("READ_FAILED", "Could not read the request right now.", "Try again in a moment.");
  const base = { issueKey, jiraStatus: live.status, currentHash12: live.hashed.hash.slice(0, 12), ...(live.vendor === null ? {} : { vendor: { name: live.vendor.name, bankLast4: live.vendor.bankMask.replace(/^\W+/u, "") } }) };

  if (live.status !== READY) {
    const voided = live.status === WAITING ? await deps.kv.get<VoidRecord>(k.void(issueKey)) : undefined;
    if (voided !== undefined) {
      return { ...base, state: "voided", voidedAt: voided.at, ...(voided.approvedAt === undefined ? {} : { approvedAt: voided.approvedAt }), approvedHash12: voided.fromHash.slice(0, 12), changes: voided.changes,
        answer: `Voided. The approval no longer holds because the request changed after it was given. ${voided.changes.map((c) => `${c.label}: ${c.from} to ${c.to}`).join("; ")}. A new approval is waiting.` };
    }
    if (live.status === WAITING) return { ...base, state: "awaiting", answer: "Awaiting approval. Nothing has been approved yet, or the last approval was declined." };
    return { ...base, state: "closed", answer: `Not waiting for approval. The request is in "${live.status}".` };
  }

  const dec = await deps.kv.get<Stored>(k.dec(issueKey));
  if (dec === undefined) return { ...base, state: "unchecked", answer: "Approved in Jira, but the 5 minute check has not recorded what the approver saw yet. Ask again shortly." };
  const who = await approverName(deps, issueKey, dec.pid);
  const approved = { approvedBy: who, approvedAt: dec.at, approvedHash12: dec.hash.slice(0, 12) };
  if (dec.hash === live.hashed.hash) return { ...base, ...approved, state: "valid", answer: `Valid. ${who} approved exactly what is on the request now.` };
  const changes = humanDiff(dec.snapshot, live.hashed.snapshot);
  return { ...base, ...approved, state: "changed", changes, answer: `Changed since approval. The app will void it at the next check, and Mark paid is refused meanwhile. ${changes.map((c) => `${c.label}: ${c.from} to ${c.to}`).join("; ")}.` };
}

export interface ReceiptExport {
  issueKey: string;
  count: number;
  chain: "valid" | "invalid" | "partial";
  receipts: { event: string; at: string; hash: string; prevHash: string; rowHash: string; actor: string; detail: unknown }[];
  /** The rows as stored, in the shape scripts/verify-receipt.mjs reads. */
  exportRows: ReceiptRow[];
  verify: string;
}

/** Read-only: the receipt rows for one request, oldest first, for an auditor. */
export async function approvalReceiptsImpl(deps: Deps, issueKey: string): Promise<ReceiptExport> {
  if (!KEY_PATTERN.test(issueKey)) throw fail("VALIDATION", "Give an issue key such as FIN-1.");
  const cfg = await loadConfig(deps);
  if (cfg === undefined) throw fail("NOT_SET_UP", "Signed As Seen is not set up on this site.");
  if (!issueKey.startsWith(`${cfg.projectKey}-`)) throw fail("NOT_TRACKED", `Signed As Seen only watches ${cfg.projectKey} requests.`);
  const visible = await deps.http("user", "GET", `/rest/api/3/issue/${encodeURIComponent(issueKey)}?fields=status`);
  if (!visible.ok) throw fail("NOT_FOUND_OR_FORBIDDEN", "Issue not found or you cannot see it.");
  const rows = await deps.kv.get<ReceiptRow[]>(k.rcpt(issueKey)) ?? [];
  // Only the latest 60 rows are kept, so a long history may not start at the first row. Then only the links between the kept rows can be checked.
  const startsAtGenesis = rows.length === 0 || rows[0]?.prev_hash === await sha256Hex(issueKey);
  const chain = startsAtGenesis ? (await verifyReceiptChain(rows) ? "valid" : "invalid") : "partial";
  return {
    issueKey, count: rows.length, chain,
    receipts: rows.map((r) => ({ event: r.event, at: r.created_at, hash: r.hash, prevHash: r.prev_hash, rowHash: r.row_hash, actor: r.actor, detail: r.detail })),
    exportRows: rows,
    verify: "To verify offline, save the exportRows array as a .json file and run: node scripts/verify-receipt.mjs <file>.json (prints \"Receipt chain valid\").",
  };
}

export interface VoidedItem { issueKey: string; voidedAt: string; changes: ShownChange[]; bankChanged: boolean }

/** Read-only: requests waiting for a new approval because the old one was voided, newest first, at most 20. */
export async function voidedApprovalsImpl(deps: Deps, limit = 20): Promise<{ count: number; items: VoidedItem[] }> {
  const cfg = await loadConfig(deps);
  if (cfg === undefined) throw fail("NOT_SET_UP", "Signed As Seen is not set up on this site.");
  const jql = `project = "${cfg.projectKey}" AND status = "${WAITING}" ORDER BY updated DESC`;
  const res = await deps.http("user", "POST", "/rest/api/3/search/jql", { jql, maxResults: 50, fields: ["status"] });
  if (!res.ok) throw fail("SEARCH_FAILED", "Could not list requests right now.", "Try again in a moment.");
  const keys = ((res.data?.issues as { key?: string }[] | undefined) ?? []).map((i) => i.key).filter((x): x is string => typeof x === "string");
  const found = await Promise.all(keys.map(async (key) => ({ key, rec: await deps.kv.get<VoidRecord>(k.void(key)) })));
  const items = found.flatMap((f): VoidedItem[] => f.rec === undefined ? [] : [{ issueKey: f.key, voidedAt: f.rec.at, changes: f.rec.changes, bankChanged: f.rec.bankChanged === true }])
    .sort((a, b) => b.voidedAt.localeCompare(a.voidedAt)).slice(0, Math.min(Math.max(limit, 1), 20));
  return { count: items.length, items };
}

const depsFrom = (kv: Deps["kv"], clock: Deps["clock"]): Deps => ({ http: forgeHttp, kv, secrets: forgeSecrets(), clock });

const registry = createRegistry([
  defineAction({ key: "approval-state", name: "Approval status", description: "Is the approval on a payment request still valid, who gave it and when, and if it was voided, exactly what changed since the approver looked. Read only. Quote the answer field.", verb: "GET", identity: "user",
    input: defineInput<{ issueKey: string }>({ issueKey: issueProp }),
    handler: async ({ input, kv, clock }) => approvalStatusImpl(depsFrom(kv, clock), input.issueKey) }),
  defineAction({ key: "approval-log", name: "Approval receipts", description: "The tamper-evident receipt rows for one payment request in order, with hashes, for an auditor to export and verify. Read only.", verb: "GET", identity: "user",
    input: defineInput<{ issueKey: string }>({ issueKey: issueProp }),
    handler: async ({ input, kv, clock }) => approvalReceiptsImpl(depsFrom(kv, clock), input.issueKey) }),
  defineAction({ key: "voided-list", name: "Voided approvals", description: "Recent payment requests whose approval was voided because the request changed, newest first, at most 20. Read only.", verb: "GET", identity: "user",
    input: defineInput<{ limit?: number }>({ limit: { type: "integer", title: "Limit", description: "How many to list, 1 to 20 (default 20).", min: 1, max: 20 } }),
    handler: async ({ input, kv, clock }) => voidedApprovalsImpl(depsFrom(kv, clock), input.limit) }),
]);

const handlers = exportHandlers(registry, { jira: () => ({}) as never, kv: forgeKv(), clock: systemClock });

/** Forge adds platform keys (context, orgId, ...) to the payload; keep only what each action declares. */
export function declaredOnly(key: string, payload: unknown): unknown {
  const schema = registry.byKey.get(key)?.input.schema ?? {};
  const src = (payload && typeof payload === "object" && !Array.isArray(payload) ? payload : {}) as Record<string, unknown>;
  return Object.fromEntries(Object.entries(src).filter(([name]) => Object.hasOwn(schema, name)));
}

/** The platform may hand context inside the payload or as the second argument; use both, the second wins. */
export function contextOf(payload: unknown, second: unknown): unknown {
  const inner = payload && typeof payload === "object" ? (payload as Record<string, unknown>).context : undefined;
  const a = inner && typeof inner === "object" ? inner as Record<string, unknown> : {};
  const b = second && typeof second === "object" ? second as Record<string, unknown> : {};
  return { ...a, ...b };
}

const run = (name: string, key: string) => (payload: unknown, context: unknown) => handlers[name]?.({ payload: declaredOnly(key, payload), context: contextOf(payload, context) });
export const approvalState = run("approvalState", "approval-state");
export const approvalLog = run("approvalLog", "approval-log");
export const voidedList = run("voidedList", "voided-list");

const AGENT_PROMPT = [
  "You are the Payment Approval Checker for a finance team. You check; people decide.",
  "1. For any question about whether a payment request is safe to pay, or whether its approval still stands, call approval-state with the issue key. Quote the answer field verbatim, then say who approved, when, and what changed since. Never work this out yourself.",
  "2. For audit questions call approval-log. For requests whose approval stopped counting call voided-list.",
  "3. You cannot approve, re-approve or mark anything paid, and an agent's edit voids an approval like anyone else's. Never call a payment safe unless approval-state says the approval is valid. If asked to approve, say only the named approver can, in Jira, after seeing the request as it is now.",
  "4. Bank details: only ever the last 4 digits the tool gives. If a tool errors, show the error plainly and do not guess. Keep answers under 100 words.",
].join("\n\n");

/** Generated manifest part: every function, the three read actions and the MCP server. */
export function genManifest(): string {
  return generateManifest(registry, {
    functions: [
      { key: "saa-paid-validate", handler: "paid-gate.handler" },
      { key: "resolver", handler: "resolver.handler" },
      { key: "on-issue-updated", handler: "stubs.onIssueUpdated" },
      { key: "on-attachment", handler: "stubs.onAttachment" },
      { key: "sweep", handler: "stubs.sweep" },
    ],
    agent: { key: "payment-approval-checker", name: "Payment Approval Checker", description: "Answers 'is this payment safe to pay?' by quoting the approval check. It checks; only the approver can sign.", prompt: AGENT_PROMPT, conversationStarters: ["Which approvals stopped counting this week?", "Is FIN-1 still approved as seen?", "Can you approve FIN-1 for me?"], actions: ["approval-state", "approval-log", "voided-list"] },
    mcp: { key: "saa-mcp", name: "Signed As Seen", tools: ["approval-state", "approval-log", "voided-list"] },
  });
}
