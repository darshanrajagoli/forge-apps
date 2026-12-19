import { withLock } from "@forge-core/core-common";
import { bankAccountChanged, changedByPerson, createNotes, createReceipt, jiraTimeMs, pid, refusalMessage, sameHandMessage } from "../engine/index.js";
import type { ChangelogEntry } from "../engine/index.js";
import type { CanonicalSnapshot, ReceiptRow } from "../engine/index.js";
import { humanDiff } from "./diff-view.js";
import type { ShownChange } from "./diff-view.js";
import { READY, WAITING, bankByKey, readLive } from "./live.js";
import type { BankEdit } from "./live.js";
import type { LiveRead, SaaConfig } from "./live.js";
import { installKey } from "./platform.js";
import type { Deps } from "./platform.js";

export interface Stored { hash: string; snapshot: CanonicalSnapshot; at: string; pid: string; via?: string; phoneChecked?: boolean; callbackBy?: string }
/** A callback to the vendor after a bank change, recorded by someone who is neither the person who changed the bank account nor the approver. Bound to the exact request and void it answers. */
export interface Callback { pid: string; at: string; hash: string; voidAt: string; contact: string }
export interface VoidRecord { at: string; changes: ShownChange[]; fromHash: string; bankChanged?: boolean; approvedAt?: string }

/** Who changed what since the last approval, as far as the approver is concerned. */
interface Reapproval { bankChanged: boolean; youChanged: { amount: boolean; vendor: boolean; bank: boolean }; unreadable: boolean }

async function reapproval(deps: Deps, cfg: SaaConfig, key: string, live: LiveRead, accountId: string, voided: VoidRecord): Promise<Reapproval> {
  const since = voided.approvedAt === undefined ? Number.NaN : jiraTimeMs(voided.approvedAt);
  const youChanged = { amount: false, vendor: false, bank: false };
  const log = await deps.http("app", "GET", `/rest/api/3/issue/${encodeURIComponent(key)}/changelog?maxResults=100`);
  if (!log.ok) return { bankChanged: voided.bankChanged ?? bankAccountChanged(voided.changes), youChanged, unreadable: true };
  const mine = changedByPerson((log.data?.values as ChangelogEntry[] | undefined) ?? [], { amount: cfg.fields.amount, vendor: cfg.fields.vendor }, accountId, since);
  youChanged.amount = mine.amount;
  youChanged.vendor = mine.vendor;
  youChanged.bank = await bankChangedBy(deps, cfg, live, accountId, since);
  return { bankChanged: voided.bankChanged ?? bankAccountChanged(voided.changes), youChanged, unreadable: false };
}

/** Did this person change the vendor's bank account after the approval? Local vendors record the editor; Assets is read from the object history (best effort: an unreadable history counts as "not you"). */
async function bankChangedBy(deps: Deps, cfg: SaaConfig, live: LiveRead, accountId: string, since: number): Promise<boolean> {
  if (live.vendor === null) return false;
  if (cfg.vendorMode === "local") {
    const edit = await deps.kv.get<BankEdit>(bankByKey(live.vendor.key));
    const at = edit === undefined ? Number.NaN : jiraTimeMs(edit.at);
    return edit !== undefined && edit.pid === pid(await installKey(deps), accountId) && !(Number.isFinite(since) && Number.isFinite(at) && at < since);
  }
  if (live.vendorObjectId === undefined) return false;
  const res = await deps.http("app", "GET", `/jsm/assets/workspace/${cfg.workspaceId}/v1/object/${encodeURIComponent(live.vendorObjectId)}/history`);
  if (!res.ok) return false;
  const rows = (Array.isArray(res.data) ? res.data : (res.data?.values as unknown[] | undefined) ?? []) as { actor?: { accountId?: string; key?: string; name?: string }; affectedAttribute?: string; created?: string }[];
  return rows.some((r) => {
    if (!/bank/iu.test(r.affectedAttribute ?? "")) return false;
    if (r.actor?.accountId !== accountId && r.actor?.key !== accountId && r.actor?.name !== accountId) return false;
    const at = jiraTimeMs(r.created ?? "");
    return !(Number.isFinite(since) && Number.isFinite(at) && at < since);
  });
}

const CALLBACK_SELF = "You recorded the callback to the vendor, so someone else has to approve.";
const CALLBACK_NEEDED = "The vendor's bank account changed. Before anyone can approve, a colleague who did not change it phones the vendor on a number already on file and records it in this packet.";

export const k = {
  entry: (key: string) => `saa:entry:${key}`,
  served: (key: string, p: string) => `saa:served:${key}:${p}`,
  seen: (key: string, hash: string) => `saa:seen:${key}:${hash}`,
  dec: (key: string) => `saa:dec:${key}`,
  void: (key: string) => `saa:void:${key}`,
  rcpt: (key: string) => `saa:rcpt:${key}`,
  lock: (key: string) => `saa:lock:${key}`,
  callback: (key: string) => `saa:callback:${key}`,
};

/** The callback that answers this void and this exact request, if there is one. Anything changed after it was recorded makes it stale. */
async function currentCallback(deps: Deps, key: string, voided: VoidRecord, hash: string): Promise<Callback | undefined> {
  const cb = await deps.kv.get<Callback>(k.callback(key));
  return cb !== undefined && cb.voidAt === voided.at && cb.hash === hash ? cb : undefined;
}

export type CallbackResult = { ok: true } | Failure;

/** Someone other than the approver and the person who changed the bank account phones the vendor on a number already on file, and records it here. */
export async function recordCallback(deps: Deps, cfg: SaaConfig, key: string, input: { hash: string; contact: string; onFile: boolean }, accountId: string): Promise<CallbackResult> {
  if (accountId === "") return { ok: false, code: "FORBIDDEN", message: "Sign in to record a callback." };
  const contact = input.contact.trim();
  if (!input.onFile) return { ok: false, code: "ON_FILE", message: "Only a number you already had on file counts. Tick the box to confirm." };
  if (contact.length < 3) return { ok: false, code: "CONTACT", message: "Write who at the vendor confirmed the new account." };
  const live = await readLive(deps, cfg, key);
  if ("error" in live) return { ok: false, code: live.error, message: "Could not read this request." };
  if (live.status !== WAITING) return { ok: false, code: "NOT_WAITING", message: "This request is not waiting for approval." };
  if (live.hashed.hash !== input.hash) return { ok: false, code: "STALE", message: "The request changed while you were reading. Reload and check the new details." };
  const voided = await deps.kv.get<VoidRecord>(k.void(key));
  if (voided === undefined || !(voided.bankChanged ?? bankAccountChanged(voided.changes))) return { ok: false, code: "NOT_NEEDED", message: "No bank account change is waiting for a callback." };
  const since = voided.approvedAt === undefined ? Number.NaN : jiraTimeMs(voided.approvedAt);
  if (await bankChangedBy(deps, cfg, live, accountId, since)) return { ok: false, code: "SAME_PERSON", message: "You changed the vendor's bank account, so someone else has to make the callback." };
  const me = pid(await installKey(deps), accountId);
  const at = deps.clock.now().toISOString();
  await deps.kv.set(k.callback(key), { pid: me, at, hash: live.hashed.hash, voidAt: voided.at, contact: contact.slice(0, 120) } satisfies Callback);
  await addReceipt(deps, key, "CALLBACK_VERIFIED", live.hashed.hash, me, { contact: contact.slice(0, 120) });
  return { ok: true };
}

export async function addReceipt(deps: Deps, key: string, event: string, hash: string, actor: string, detail: unknown): Promise<void> {
  const rows = await deps.kv.get<ReceiptRow[]>(k.rcpt(key)) ?? [];
  const prev = rows[rows.length - 1]?.row_hash;
  const row = await createReceipt({ issueKey: key, event, hash, actor, detail, createdAt: deps.clock.now().toISOString(), ...(prev === undefined ? {} : { prevHash: prev }) });
  await deps.kv.set(k.rcpt(key), [...rows, row].slice(-60));
}

interface Approval { id: string; finalDecision: string; canAnswerApproval: boolean; approvers: { approver: { accountId: string }; approverDecision?: string }[] }

async function approvals(deps: Deps, key: string, identity: "app" | "user"): Promise<Approval[] | undefined> {
  const res = await deps.http(identity, "GET", `/rest/servicedeskapi/request/${encodeURIComponent(key)}/approval`);
  return res.ok ? (res.data.values as Approval[]) : undefined;
}

/** Record the first snapshot of a request, used as the reference when nobody has opened it yet. */
export async function recordEntry(deps: Deps, key: string, live: LiveRead, actor: string): Promise<void> {
  if (await deps.kv.get(k.entry(key)) !== undefined) return;
  await deps.kv.set(k.entry(key), { hash: live.hashed.hash, snapshot: live.hashed.snapshot, at: deps.clock.now().toISOString(), pid: actor } satisfies Stored);
  await addReceipt(deps, key, "ENTRY", live.hashed.hash, actor, { amount: live.amount });
}

export interface Packet {
  ok: true;
  issueKey: string;
  status: string;
  hash: string;
  hash12: string;
  fields: { label: string; value: string }[];
  vendor: LiveRead["vendor"];
  attachments: { name: string; size: number }[];
  notes: string[];
  canDecide: boolean;
  cannotDecideReason?: string;
  overLimit: boolean;
  authority: number;
  voided?: VoidRecord;
  changedSinceLastView?: ShownChange[];
  declined?: boolean;
  receipts: { event: string; at: string; note?: string; phoneChecked?: boolean; callbackChecked?: boolean }[];
  /** Set on a re-approval after a change: whether a callback is needed, whether it was recorded (and by you), and whether you are barred from approving. */
  reapproval?: { bankChanged: boolean; blockedReason?: string; callback?: { at: string; contact: string; byYou: boolean }; youChangedBank?: boolean };
}
export type Failure = { ok: false; code: string; message: string; changes?: ShownChange[] };

/** What the approver sees, frozen and fingerprinted. Records what was served to this person. */
export async function getPacket(deps: Deps, cfg: SaaConfig, key: string, accountId: string): Promise<Packet | Failure> {
  const live = await readLive(deps, cfg, key);
  if ("error" in live) return { ok: false, code: live.error, message: "Could not read this request." };
  const me = pid(await installKey(deps), accountId);
  let changedSinceLastView: ShownChange[] | undefined;
  if (live.status === WAITING) {
    await recordEntry(deps, key, live, me);
    const prior = await deps.kv.get<Stored>(k.served(key, me));
    if (prior !== undefined && prior.hash !== live.hashed.hash) changedSinceLastView = humanDiff(prior.snapshot, live.hashed.snapshot);
    if (await deps.kv.get(k.seen(key, live.hashed.hash)) === undefined) await deps.kv.set(k.seen(key, live.hashed.hash), { hash: live.hashed.hash, snapshot: live.hashed.snapshot, at: deps.clock.now().toISOString(), pid: me } satisfies Stored);
    if (prior?.hash !== live.hashed.hash) {
      await deps.kv.set(k.served(key, me), { hash: live.hashed.hash, snapshot: live.hashed.snapshot, at: deps.clock.now().toISOString(), pid: me } satisfies Stored);
      await deps.kv.set(k.seen(key, live.hashed.hash), { hash: live.hashed.hash, snapshot: live.hashed.snapshot, at: deps.clock.now().toISOString(), pid: me } satisfies Stored);
      await addReceipt(deps, key, "SERVED", live.hashed.hash, me, { amount: live.amount });
    }
  }
  const list = await approvals(deps, key, "user");
  const pending = list?.find((a) => a.finalDecision === "pending");
  let cannotDecideReason: string | undefined;
  if (live.status !== WAITING) cannotDecideReason = live.status === READY ? "Already approved. Watching for changes." : "This request is not waiting for approval.";
  else if (pending === undefined) cannotDecideReason = "No approval is waiting on this request.";
  else if (!pending.canAnswerApproval) cannotDecideReason = "You are not an approver for this request.";
  const overLimit = live.amount > cfg.authority;
  const notes = createNotes({ amount: live.amount, peerAmounts: [], costCentre: live.costCentre, overLimit, authority: cfg.authority, ...(changedSinceLastView === undefined ? {} : { changedSinceServed: true }) });
  const voided = live.status === WAITING ? await deps.kv.get<VoidRecord>(k.void(key)) : undefined;
  const rows = await deps.kv.get<ReceiptRow[]>(k.rcpt(key)) ?? [];
  let again: Packet["reapproval"];
  if (voided !== undefined) {
    const re = await reapproval(deps, cfg, key, live, accountId, voided);
    const any = re.youChanged.amount || re.youChanged.vendor || re.youChanged.bank;
    const cb = re.bankChanged ? await currentCallback(deps, key, voided, live.hashed.hash) : undefined;
    const byYou = cb !== undefined && cb.pid === me;
    const blockedReason = any ? sameHandMessage(re.youChanged) : byYou ? CALLBACK_SELF : undefined;
    again = { bankChanged: re.bankChanged, ...(blockedReason === undefined ? {} : { blockedReason }), ...(cb === undefined ? {} : { callback: { at: cb.at, contact: cb.contact, byYou } }), ...(re.youChanged.bank ? { youChangedBank: true } : {}) };
  }
  return {
    ok: true, issueKey: key, status: live.status, hash: live.hashed.hash, hash12: live.hashed.hash.slice(0, 12),
    fields: live.fields, vendor: live.vendor, attachments: live.attachments, notes,
    canDecide: cannotDecideReason === undefined, ...(cannotDecideReason === undefined ? {} : { cannotDecideReason }),
    overLimit, authority: cfg.authority,
    ...(voided === undefined ? {} : { voided }),
    ...(again === undefined ? {} : { reapproval: again }),
    ...(changedSinceLastView === undefined ? {} : { changedSinceLastView }),
    ...(rows.some((r) => r.event === "DECLINED") && live.status !== WAITING && live.status !== READY ? { declined: true } : {}),
    receipts: rows.filter((r) => r.event !== "ENTRY" && r.event !== "SERVED").slice(-6).map((r) => { const detail = r.detail as { reason?: string; contact?: string; phoneChecked?: boolean; callbackBy?: string } | null; const note = detail?.reason ?? detail?.contact; return { event: r.event, at: r.created_at, ...(note === undefined ? {} : { note }), ...(detail?.phoneChecked === true ? { phoneChecked: true } : {}), ...(detail?.callbackBy === undefined ? {} : { callbackChecked: true }) }; }),
  };
}

export type DecideResult =
  | { ok: true; state: "VERIFIED" | "DECLINED" | "VOIDED"; changes?: ShownChange[] }
  | Failure;

/** Approve or decline what the person saw. Refused if the request changed since they opened it. */
export async function decide(deps: Deps, cfg: SaaConfig, key: string, input: { decision: "approve" | "decline"; hash: string; justification: string }, accountId: string): Promise<DecideResult> {
  const me = pid(await installKey(deps), accountId);
  const list = await approvals(deps, key, "user");
  const pending = list?.find((a) => a.finalDecision === "pending");
  if (list === undefined) return { ok: false, code: "APPROVAL_READ_FAILED", message: "Could not read Jira's approval. Try again." };
  if (pending === undefined || !pending.canAnswerApproval) return { ok: false, code: "FORBIDDEN", message: "You are not an approver for this request, or nothing is waiting." };
  if (input.justification.trim().length < 10) return { ok: false, code: "JUSTIFY", message: "Write at least 10 characters about why." };
  const live = await readLive(deps, cfg, key);
  if ("error" in live) return { ok: false, code: live.error, message: "Could not read this request." };
  if (live.status !== WAITING) return { ok: false, code: "NOT_WAITING", message: "This request is no longer waiting for approval." };
  if (live.hashed.hash !== input.hash) {
    const seen = await deps.kv.get<Stored>(k.seen(key, input.hash));
    const changes = seen === undefined ? [] : humanDiff(seen.snapshot, live.hashed.snapshot);
    await addReceipt(deps, key, "STALE_REJECTED", live.hashed.hash, me, { changes: changes.map((c) => c.label) });
    return { ok: false, code: "STALE", message: "The request changed while you were reading. Nothing was recorded.", changes };
  }
  let callbackBy: string | undefined;
  const voided = input.decision === "approve" ? await deps.kv.get<VoidRecord>(k.void(key)) : undefined;
  if (voided !== undefined) {
    const re = await reapproval(deps, cfg, key, live, accountId, voided);
    if (re.unreadable) return { ok: false, code: "HISTORY_UNREADABLE", message: "Could not check who changed this request. Try again." };
    if (re.youChanged.amount || re.youChanged.vendor || re.youChanged.bank) {
      await addReceipt(deps, key, "SAME_PERSON_REFUSED", live.hashed.hash, me, { amount: re.youChanged.amount, vendor: re.youChanged.vendor, bank: re.youChanged.bank });
      return { ok: false, code: "SAME_PERSON", message: sameHandMessage(re.youChanged) };
    }
    if (re.bankChanged) {
      const cb = await currentCallback(deps, key, voided, live.hashed.hash);
      if (cb === undefined) return { ok: false, code: "CALLBACK_NEEDED", message: CALLBACK_NEEDED };
      if (cb.pid === me) return { ok: false, code: "CALLBACK_SELF", message: CALLBACK_SELF };
      callbackBy = cb.pid;
    }
  }
  if (input.decision === "approve" && live.amount > cfg.authority) return { ok: false, code: "OVER_AUTHORITY", message: `Exceeds your limit ($${cfg.authority.toLocaleString("en-US")}).` };
  const locked = await withLock(deps.kv, k.lock(key), 30000, async () => {
    const res = await deps.http("user", "POST", `/rest/servicedeskapi/request/${encodeURIComponent(key)}/approval/${pending.id}`, { decision: input.decision });
    return res;
  });
  if (!locked.ok) return locked.error.code === "LOCK_HELD" ? { ok: false, code: "BUSY", message: "Another decision is in progress. Try again." } : { ok: false, code: "NATIVE_FAILED", message: "Jira did not accept the decision. Your decision was not recorded." };
  if (!locked.value.ok) return { ok: false, code: "NATIVE_FAILED", message: "Jira did not accept the decision. Your decision was not recorded." };
  if (input.decision === "decline") {
    await addReceipt(deps, key, "DECLINED", live.hashed.hash, me, { reason: input.justification.trim().slice(0, 500) });
    return { ok: true, state: "DECLINED" };
  }
  await deps.kv.set(k.dec(key), { hash: live.hashed.hash, snapshot: live.hashed.snapshot, at: deps.clock.now().toISOString(), pid: me, via: "packet", ...(callbackBy === undefined ? {} : { callbackBy }) } satisfies Stored);
  await deps.kv.delete(k.void(key));
  await deps.kv.delete(k.callback(key));
  await addReceipt(deps, key, "APPROVED", live.hashed.hash, me, { amount: live.amount, reason: input.justification.trim().slice(0, 500), ...(callbackBy === undefined ? {} : { callbackBy }) });
  const after = await verify(deps, cfg, key);
  if (after.state === "VOIDED") return { ok: true, state: "VOIDED", changes: after.changes ?? [] };
  return { ok: true, state: "VERIFIED" };
}

export type VerifyResult = { state: "NOT_APPROVED" | "OK" | "VOIDED" | "ERROR" | "BUSY"; changes?: ShownChange[]; status?: string; hash?: string };

async function reference(deps: Deps, key: string): Promise<Stored | undefined> {
  const dec = await deps.kv.get<Stored>(k.dec(key));
  if (dec !== undefined) return dec;
  const list = await approvals(deps, key, "app");
  const approved = [...(list ?? [])].reverse().find((a) => a.finalDecision === "approved");
  const approver = approved?.approvers.find((a) => a.approverDecision === "approved" || a.approverDecision === "approve")?.approver.accountId;
  const key0 = await installKey(deps);
  if (approver !== undefined) {
    const served = await deps.kv.get<Stored>(k.served(key, pid(key0, approver)));
    if (served !== undefined) return { ...served, via: "native" };
  }
  const entry = await deps.kv.get<Stored>(k.entry(key));
  return entry === undefined ? undefined : { ...entry, via: "native-entry" };
}

/** If an approved request no longer matches what the approver saw, void the approval. Idempotent. */
export async function verify(deps: Deps, cfg: SaaConfig, key: string): Promise<VerifyResult> {
  const live = await readLive(deps, cfg, key);
  if ("error" in live) return { state: "ERROR" };
  const seenNow = { status: live.status, hash: live.hashed.hash };
  if (live.status !== READY) return { state: "NOT_APPROVED", ...seenNow };
  let ref = await reference(deps, key);
  if (ref === undefined) {
    ref = { hash: live.hashed.hash, snapshot: live.hashed.snapshot, at: deps.clock.now().toISOString(), pid: "baseline", via: "baseline" };
  }
  const firstSight = !(await deps.kv.get(k.dec(key)));
  const earlier = firstSight ? await deps.kv.get<VoidRecord>(k.void(key)) : undefined;
  const needsPhone = earlier !== undefined && (earlier.bankChanged ?? bankAccountChanged(earlier.changes));
  if (firstSight && ref.via !== "packet" && (live.amount > cfg.authority || needsPhone)) {
    // Jira's own Approve button was used where the packet's rules apply (over the limit, or a re-approval after a bank change): they cannot be bypassed.
    const why = live.amount > cfg.authority ? "Over your limit ($" + cfg.authority.toLocaleString("en-US") + ")" : "Bank account changed: a callback by a second person is needed";
    const outside: ShownChange[] = [{ label: "Approved outside the packet", from: why, to: "Voided. Approve it in the packet" }];
    const done = await withLock(deps.kv, k.lock(key), 30000, async () => voidApproval(deps, key, ref.hash, live.hashed.hash, outside, needsPhone));
    if (done.ok && done.value) return { state: "VOIDED", changes: outside, status: WAITING };
  }
  if (firstSight) {
    await deps.kv.set(k.dec(key), ref);
    await addReceipt(deps, key, "APPROVED_NATIVE", ref.hash, ref.pid, { via: ref.via });
  }
  if (live.hashed.hash === ref.hash) return { state: "OK", ...seenNow };
  const changes = humanDiff(ref.snapshot, live.hashed.snapshot);
  const result = await withLock(deps.kv, k.lock(key), 30000, async () => voidApproval(deps, key, ref.hash, live.hashed.hash, changes));
  if (!result.ok) return { state: "BUSY", ...seenNow };
  return result.value ? { state: "VOIDED", changes, status: WAITING } : { state: "NOT_APPROVED", ...seenNow };
}

/** Send the request back to Waiting for approval. Only acts if it is still Ready to pay when called. */
async function voidApproval(deps: Deps, key: string, fromHash: string, toHash: string, changes: ShownChange[], carryBank = false): Promise<boolean> {
  const current = await deps.http("app", "GET", `/rest/api/3/issue/${encodeURIComponent(key)}?fields=status`);
  if (!current.ok || current.data.fields.status.name !== READY) return false;
  const transitions = await deps.http("app", "GET", `/rest/api/3/issue/${encodeURIComponent(key)}/transitions`);
  const target = (transitions.data?.transitions as { id: string; name: string }[] | undefined)?.find((t) => t.name === "Void approval");
  if (target === undefined) {
    await addReceipt(deps, key, "REVERT_FAILED", toHash, "app", { reason: "no Void approval transition" });
    return false;
  }
  const moved = await deps.http("app", "POST", `/rest/api/3/issue/${encodeURIComponent(key)}/transitions`, { transition: { id: target.id } });
  if (!moved.ok) {
    await addReceipt(deps, key, "REVERT_FAILED", toHash, "app", { status: moved.status });
    return false;
  }
  const prior = await deps.kv.get<Stored>(k.dec(key));
  const before = await deps.kv.get<VoidRecord>(k.void(key));
  const approvedAt = prior?.at ?? before?.approvedAt;
  await deps.kv.set(k.void(key), { at: deps.clock.now().toISOString(), changes, fromHash, bankChanged: bankAccountChanged(changes) || carryBank, ...(approvedAt === undefined ? {} : { approvedAt }) } satisfies VoidRecord);
  await deps.kv.delete(k.dec(key));
  await addReceipt(deps, key, "VOID", toHash, "app", { changes });
  const line = changes.map((c) => `${c.label}: ${c.from} -> ${c.to}`).join("; ");
  await deps.http("app", "POST", `/rest/api/3/issue/${encodeURIComponent(key)}/comment`, { body: { type: "doc", version: 1, content: [{ type: "paragraph", content: [{ type: "text", text: `Signed As Seen: approval voided because the facts changed after approval. ${line}. A new approval was requested. Open the Approval packet to see the new details before you decide.` }] }] } });
  return true;
}

export type PaidCheck = { ok: true } | { ok: false; message: string };

/** The read-only twin of verify, used by the "Mark paid" step: does the approval still match what the approver saw? Never changes anything. */
export async function checkBeforePaid(deps: Deps, cfg: SaaConfig, key: string): Promise<PaidCheck> {
  const live = await readLive(deps, cfg, key);
  if ("error" in live) return { ok: false, message: "Signed As Seen could not read this request, so it cannot confirm the approval. Try again in a moment." };
  if (live.status !== READY) return { ok: true };
  const ref = await reference(deps, key);
  if (ref === undefined) return { ok: true };
  const firstSight = await deps.kv.get(k.dec(key)) === undefined;
  if (firstSight && ref.via !== "packet") {
    const earlier = await deps.kv.get<VoidRecord>(k.void(key));
    if (live.amount > cfg.authority) return { ok: false, message: "This was approved outside the approval packet and is over the approver's limit. Open the approval packet and approve it there." };
    if (earlier !== undefined && (earlier.bankChanged ?? bankAccountChanged(earlier.changes))) return { ok: false, message: "The vendor's bank account changed, so this needs a callback to the vendor by a second person and a new approval from the approval packet." };
  }
  if (live.hashed.hash === ref.hash) return { ok: true };
  return { ok: false, message: refusalMessage(humanDiff(ref.snapshot, live.hashed.snapshot)) };
}

/** Called by the open packet every few seconds, by issue-updated triggers, and by the sweep. */
export async function refresh(deps: Deps, cfg: SaaConfig, key: string): Promise<VerifyResult> {
  const result = await verify(deps, cfg, key);
  return result;
}

/** Verify every request currently in Ready to pay (bounded). */
export async function sweep(deps: Deps, cfg: SaaConfig, max = 50): Promise<{ checked: number; voided: number }> {
  const jql = `project = "${cfg.projectKey}" AND status = "${READY}"`;
  const res = await deps.http("app", "POST", "/rest/api/3/search/jql", { jql, maxResults: max, fields: ["status"] });
  const keys = ((res.data?.issues as { key: string }[] | undefined) ?? []).map((i) => i.key);
  let voided = 0;
  for (const key of keys) if ((await verify(deps, cfg, key)).state === "VOIDED") voided += 1;
  return { checked: keys.length, voided };
}
