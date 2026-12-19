import { withLock } from "@forge-core/core-common";
import { bankAccountChanged, changedByPerson, createNotes, createReceipt, evaluateApprovalPolicy, jiraTimeMs, pid, refusalMessage, sameHandMessage } from "../engine/index.js";
import type { ChangelogEntry } from "../engine/index.js";
import type { CanonicalSnapshot, ReceiptRow } from "../engine/index.js";
import { humanDiff } from "./diff-view.js";
import type { ShownChange } from "./diff-view.js";
import { READY, WAITING, readLive } from "./live.js";
import type { LiveRead, SaaConfig } from "./live.js";
import { installKey } from "./platform.js";
import type { Deps } from "./platform.js";
import { agoText, phoneTooNew, vendorFacts } from "./vendorwatch.js";
import type { BankChange, VendorFacts } from "./vendorwatch.js";

export interface Stored { hash: string; snapshot: CanonicalSnapshot; at: string; pid: string; via?: string; phoneChecked?: boolean; callbackBy?: string }
/** A callback to the vendor after a bank change, recorded by someone who is not the requester, the person who changed the bank account or the approver. Bound to the exact request and to the bank change it answers: `basis` is "void:<time>" (changed after approval) or "bank:<time>" (changed recently). Older records carry only voidAt. */
export interface Callback { pid: string; at: string; hash: string; basis?: string; voidAt?: string; contact: string }
export interface VoidRecord { at: string; changes: ShownChange[]; fromHash: string; bankChanged?: boolean; approvedAt?: string }

/** Who changed what since the last approval, as far as the approver is concerned. */
interface Reapproval { bankChanged: boolean; youChanged: { amount: boolean; vendor: boolean; bank: boolean }; unreadable: boolean }

async function reapproval(deps: Deps, cfg: SaaConfig, key: string, me: string, accountId: string, voided: VoidRecord, facts: VendorFacts): Promise<Reapproval> {
  const since = voided.approvedAt === undefined ? Number.NaN : jiraTimeMs(voided.approvedAt);
  const youChanged = { amount: false, vendor: false, bank: facts.bank?.actorPids.includes(me) === true };
  const log = await deps.http("app", "GET", `/rest/api/3/issue/${encodeURIComponent(key)}/changelog?maxResults=100`);
  if (!log.ok) return { bankChanged: voided.bankChanged ?? bankAccountChanged(voided.changes), youChanged, unreadable: true };
  const mine = changedByPerson((log.data?.values as ChangelogEntry[] | undefined) ?? [], { amount: cfg.fields.amount, vendor: cfg.fields.vendor }, accountId, since);
  youChanged.amount = mine.amount;
  youChanged.vendor = mine.vendor;
  return { bankChanged: voided.bankChanged ?? bankAccountChanged(voided.changes), youChanged, unreadable: false };
}

/** Does this request need a callback by a second person before anyone approves it, and why? */
type Need =
  | { needed: false }
  | { needed: true; reason: "recent_bank_change" | "changed_after_approval"; basis: string; bank?: BankChange };

function needOf(voided: VoidRecord | undefined, facts: VendorFacts): Need {
  if (voided !== undefined && (voided.bankChanged ?? bankAccountChanged(voided.changes))) return { needed: true, reason: "changed_after_approval", basis: `void:${voided.at}`, ...(facts.bank === undefined ? {} : { bank: facts.bank }) };
  if (facts.bank !== undefined) return { needed: true, reason: "recent_bank_change", basis: `bank:${facts.bank.at}`, bank: facts.bank };
  return { needed: false };
}

const sinceOf = (voided: VoidRecord | undefined): number => voided?.approvedAt === undefined ? Number.NaN : jiraTimeMs(voided.approvedAt);

const CALLBACK_SELF = "You recorded the callback to the vendor, so someone else has to approve.";
const CALLBACK_NEEDED = "The vendor's bank account changed. Before anyone can approve, a colleague who did not change it phones the vendor on a number already on file and records it in this packet.";
const CALLBACK_NEEDED_RECENT = "The vendor's bank account changed in the last 30 days. Before anyone can approve, a colleague who did not raise this request or change the account phones the vendor on a number already on file and records it in this packet.";
const REQUESTER_SELF = "You raised this request, so someone else has to approve it.";
const REQUESTER_CALLER = "You raised this request, so someone else has to make the callback.";
const REQUESTER_CHANGED_BANK = "The person who raised this request also changed the vendor's bank account, so it cannot be approved. Raise it again from someone else.";
const UNREADABLE_FACTS = "Could not check the vendor's recent changes. Try again.";
const neededText = (n: Extract<Need, { needed: true }>): string => n.reason === "recent_bank_change" ? CALLBACK_NEEDED_RECENT : CALLBACK_NEEDED;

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

/** The callback that answers this bank change and this exact request, if there is one. Anything changed after it was recorded makes it stale. */
async function currentCallback(deps: Deps, key: string, basis: string, hash: string): Promise<Callback | undefined> {
  const cb = await deps.kv.get<Callback>(k.callback(key));
  return cb !== undefined && (cb.basis ?? `void:${cb.voidAt ?? ""}`) === basis && cb.hash === hash ? cb : undefined;
}

export type CallbackResult = { ok: true } | Failure;

/** Someone other than the requester, the approver and the person who changed the bank account phones the vendor and records it here. The number must have been on file for 14 days. */
export async function recordCallback(deps: Deps, cfg: SaaConfig, key: string, input: { hash: string; contact: string; onFile: boolean }, accountId: string): Promise<CallbackResult> {
  if (accountId === "") return { ok: false, code: "FORBIDDEN", message: "Sign in to record a callback." };
  const contact = input.contact.trim();
  if (contact.length < 3) return { ok: false, code: "CONTACT", message: "Write who at the vendor confirmed the new account." };
  const live = await readLive(deps, cfg, key);
  if ("error" in live) return { ok: false, code: live.error, message: "Could not read this request." };
  if (live.status !== WAITING) return { ok: false, code: "NOT_WAITING", message: "This request is not waiting for approval." };
  if (live.hashed.hash !== input.hash) return { ok: false, code: "STALE", message: "The request changed while you were reading. Reload and check the new details." };
  const voided = await deps.kv.get<VoidRecord>(k.void(key));
  const facts = await vendorFacts(deps, cfg, live, sinceOf(voided));
  if (facts === "unreadable") return { ok: false, code: "HISTORY_UNREADABLE", message: UNREADABLE_FACTS };
  const need = needOf(voided, facts);
  if (!need.needed) return { ok: false, code: "NOT_NEEDED", message: "No bank account change is waiting for a callback." };
  const key0 = await installKey(deps);
  const me = pid(key0, accountId);
  if (need.bank?.actorPids.includes(me) === true) return { ok: false, code: "SAME_PERSON", message: "You changed the vendor's bank account, so someone else has to make the callback." };
  if (live.reporter !== undefined && pid(key0, live.reporter.accountId) === me) return { ok: false, code: "REQUESTER_SELF", message: REQUESTER_CALLER };
  const young = live.vendor?.phone === undefined ? undefined : phoneTooNew(deps, facts);
  if (young !== undefined) return { ok: false, code: "PHONE_TOO_NEW", message: `This vendor's phone number changed ${agoText(young)}. A fraudster who changes the bank account often changes the phone number too. Call a number that has been on file for at least 14 days.` };
  if (live.vendor?.phone === undefined && !input.onFile) return { ok: false, code: "ON_FILE", message: "Only a number you already had on file counts. Tick the box to confirm." };
  const at = deps.clock.now().toISOString();
  await deps.kv.set(k.callback(key), { pid: me, at, hash: live.hashed.hash, basis: need.basis, ...(voided === undefined ? {} : { voidAt: voided.at }), contact: contact.slice(0, 120) } satisfies Callback);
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
  reapproval?: {
    bankChanged: boolean;
    /** True when a callback by a second person is needed before anyone approves (a recent bank change, or one after an approval). */
    callbackNeeded: boolean;
    reason?: "recent_bank_change" | "changed_after_approval";
    reasonText?: string;
    bankChangedAt?: string;
    blockedReason?: string;
    callback?: { at: string; contact: string; byYou: boolean };
    youChangedBank?: boolean;
    /** The number to call, and how long it has been on file. Absent when the vendor has no phone number on file. */
    callbackPhone?: { number: string; since?: string; tooNew: boolean; daysAgo?: number };
  };
  /** The four people the callback rule keeps apart. Only present when a callback is needed. Names are read live and never stored. */
  people?: { role: "Asked for payment" | "Changed bank account" | "Called the vendor" | "Approves"; who: string; state: "ok" | "same" | "waiting" }[];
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
  const key0 = await installKey(deps);
  const requesterPid = live.reporter === undefined ? undefined : pid(key0, live.reporter.accountId);
  const voided = live.status === WAITING ? await deps.kv.get<VoidRecord>(k.void(key)) : undefined;
  const facts = live.status === WAITING ? await vendorFacts(deps, cfg, live, sinceOf(voided)) : {};
  let cannotDecideReason: string | undefined;
  if (live.status !== WAITING) cannotDecideReason = live.status === READY ? "Already approved. Watching for changes." : "This request is not waiting for approval.";
  else if (pending === undefined) cannotDecideReason = "No approval is waiting on this request.";
  else if (!pending.canAnswerApproval) cannotDecideReason = "You are not an approver for this request.";
  else if (requesterPid === me) cannotDecideReason = REQUESTER_SELF;
  else if (facts === "unreadable") cannotDecideReason = UNREADABLE_FACTS;
  const overLimit = live.amount > cfg.authority;
  const notes = createNotes({ amount: live.amount, peerAmounts: [], costCentre: live.costCentre, overLimit, authority: cfg.authority, ...(changedSinceLastView === undefined ? {} : { changedSinceServed: true }) });
  const rows = await deps.kv.get<ReceiptRow[]>(k.rcpt(key)) ?? [];
  let again: Packet["reapproval"];
  let people: Packet["people"];
  if (facts !== "unreadable") {
    const need = needOf(voided, facts);
    if (voided !== undefined || need.needed) {
      const re = voided === undefined ? undefined : await reapproval(deps, cfg, key, me, accountId, voided, facts);
      const bankPids = need.needed ? need.bank?.actorPids ?? [] : [];
      const youBank = bankPids.includes(me) || re?.youChanged.bank === true;
      const any = re !== undefined && (re.youChanged.amount || re.youChanged.vendor || re.youChanged.bank);
      const cb = need.needed ? await currentCallback(deps, key, need.basis, live.hashed.hash) : undefined;
      const byYou = cb !== undefined && cb.pid === me;
      const reqBank = requesterPid !== undefined && bankPids.includes(requesterPid);
      const blockedReason = any && re !== undefined ? sameHandMessage(re.youChanged) : youBank ? "You changed the vendor's bank account, so someone else has to approve it and someone else has to make the callback." : reqBank ? REQUESTER_CHANGED_BANK : byYou ? CALLBACK_SELF : undefined;
      const phone = live.vendor?.phone;
      const young = phone === undefined ? undefined : phoneTooNew(deps, facts);
      const callbackPhone = phone === undefined || !need.needed ? undefined : { number: phone, tooNew: young !== undefined, ...(facts.phoneChangedAt === undefined ? {} : { since: facts.phoneChangedAt }), ...(young === undefined ? {} : { daysAgo: young }) };
      again = {
        bankChanged: need.needed, callbackNeeded: need.needed,
        ...(need.needed ? { reason: need.reason, reasonText: need.reason === "recent_bank_change" ? "recent bank change" : "changed after approval" } : {}),
        ...(need.needed && need.bank !== undefined ? { bankChangedAt: need.bank.at } : {}),
        ...(blockedReason === undefined ? {} : { blockedReason }),
        ...(cb === undefined ? {} : { callback: { at: cb.at, contact: cb.contact, byYou } }),
        ...(youBank ? { youChangedBank: true } : {}),
        ...(callbackPhone === undefined ? {} : { callbackPhone }),
      };
      if (need.needed) {
        const name = (p: string | undefined, shown: string | undefined): string => p === me ? "You" : shown ?? "A colleague";
        const bankPid = need.bank?.actorPid;
        const caller = cb?.pid;
        const clash = (p: string | undefined, others: (string | undefined)[]): boolean => p !== undefined && others.includes(p);
        const bankSame = bankPids.length > 0 && (requesterPid !== undefined && bankPids.includes(requesterPid) || (caller !== undefined && bankPids.includes(caller)));
        people = [
          { role: "Asked for payment", who: name(requesterPid, live.reporter?.displayName), state: clash(requesterPid, [caller]) || (requesterPid !== undefined && bankPids.includes(requesterPid)) ? "same" : "ok" },
          { role: "Changed bank account", who: name(bankPid, need.bank?.actorName), state: bankSame ? "same" : "ok" },
          { role: "Called the vendor", who: cb === undefined ? "Not yet called" : name(caller, undefined), state: cb === undefined ? "waiting" : clash(caller, [requesterPid, ...bankPids, me]) ? "same" : "ok" },
          { role: "Approves", who: "You", state: me === requesterPid || youBank || byYou ? "same" : cb === undefined ? "waiting" : "ok" },
        ];
      }
    }
  }
  return {
    ok: true, issueKey: key, status: live.status, hash: live.hashed.hash, hash12: live.hashed.hash.slice(0, 12),
    fields: live.fields, vendor: live.vendor, attachments: live.attachments, notes,
    canDecide: cannotDecideReason === undefined, ...(cannotDecideReason === undefined ? {} : { cannotDecideReason }),
    overLimit, authority: cfg.authority,
    ...(voided === undefined ? {} : { voided }),
    ...(again === undefined ? {} : { reapproval: again }),
    ...(people === undefined ? {} : { people }),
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
  if (input.decision === "approve") {
    const key0 = await installKey(deps);
    const requesterPid = live.reporter === undefined ? undefined : pid(key0, live.reporter.accountId);
    const policy = evaluateApprovalPolicy({ requesterPid: requesterPid ?? "", approverPid: me, amount: live.amount, authority: cfg.authority });
    if (policy.isRequester) {
      await addReceipt(deps, key, "SAME_PERSON_REFUSED", live.hashed.hash, me, { requester: true });
      return { ok: false, code: "REQUESTER_SELF", message: REQUESTER_SELF };
    }
    const voided = await deps.kv.get<VoidRecord>(k.void(key));
    const facts = await vendorFacts(deps, cfg, live, sinceOf(voided));
    if (facts === "unreadable") return { ok: false, code: "HISTORY_UNREADABLE", message: UNREADABLE_FACTS };
    if (voided !== undefined) {
      const re = await reapproval(deps, cfg, key, me, accountId, voided, facts);
      if (re.unreadable) return { ok: false, code: "HISTORY_UNREADABLE", message: "Could not check who changed this request. Try again." };
      if (re.youChanged.amount || re.youChanged.vendor || re.youChanged.bank) {
        await addReceipt(deps, key, "SAME_PERSON_REFUSED", live.hashed.hash, me, { amount: re.youChanged.amount, vendor: re.youChanged.vendor, bank: re.youChanged.bank });
        return { ok: false, code: "SAME_PERSON", message: sameHandMessage(re.youChanged) };
      }
    }
    const need = needOf(voided, facts);
    if (need.needed) {
      const bankPids = need.bank?.actorPids ?? [];
      if (bankPids.includes(me)) {
        await addReceipt(deps, key, "SAME_PERSON_REFUSED", live.hashed.hash, me, { bank: true });
        return { ok: false, code: "SAME_PERSON", message: sameHandMessage({ amount: false, vendor: false, bank: true }) };
      }
      if (requesterPid !== undefined && bankPids.includes(requesterPid)) return { ok: false, code: "REQUESTER_CHANGED_BANK", message: REQUESTER_CHANGED_BANK };
      const cb = await currentCallback(deps, key, need.basis, live.hashed.hash);
      if (cb === undefined) return { ok: false, code: "CALLBACK_NEEDED", message: neededText(need) };
      if (cb.pid === me) return { ok: false, code: "CALLBACK_SELF", message: CALLBACK_SELF };
      callbackBy = cb.pid;
    }
    if (policy.reasons.includes("OVER_AUTHORITY")) return { ok: false, code: "OVER_AUTHORITY", message: `Exceeds your limit ($${cfg.authority.toLocaleString("en-US")}).` };
  }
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

interface Breach { why: string; paid: string; carryBank: boolean }

/** A request that reached Ready to pay through Jira's own Approve button must still obey the packet's rules. Read-only. */
async function nativeBreach(deps: Deps, cfg: SaaConfig, key: string, live: LiveRead): Promise<Breach | undefined | "unreadable"> {
  const earlier = await deps.kv.get<VoidRecord>(k.void(key));
  const afterApproval = earlier !== undefined && (earlier.bankChanged ?? bankAccountChanged(earlier.changes));
  const key0 = await installKey(deps);
  const list = await approvals(deps, key, "app");
  const approved = [...(list ?? [])].reverse().find((a) => a.finalDecision === "approved");
  const approver = approved?.approvers.find((a) => a.approverDecision === "approved" || a.approverDecision === "approve")?.approver.accountId;
  const policy = evaluateApprovalPolicy({ requesterPid: live.reporter === undefined ? "" : pid(key0, live.reporter.accountId), approverPid: approver === undefined ? "-" : pid(key0, approver), amount: live.amount, authority: cfg.authority });
  if (!policy.withinAuthority) return { why: `Over your limit ($${cfg.authority.toLocaleString("en-US")})`, paid: "This was approved outside the approval packet and is over the approver's limit. Open the approval packet and approve it there.", carryBank: afterApproval };
  if (policy.isRequester) return { why: "Approved by the person who raised the request", paid: "This was approved by the person who raised the request. Open the approval packet and ask someone else to approve it.", carryBank: afterApproval };
  const facts = await vendorFacts(deps, cfg, live, sinceOf(earlier));
  if (facts === "unreadable") return "unreadable";
  const need = needOf(earlier, facts);
  if (!need.needed) return undefined;
  return { why: "Bank account changed: a callback by a second person is needed", paid: need.reason === "recent_bank_change" ? "The vendor's bank account changed in the last 30 days, so this needs a callback to the vendor by a second person and a new approval from the approval packet." : "The vendor's bank account changed, so this needs a callback to the vendor by a second person and a new approval from the approval packet.", carryBank: need.reason === "changed_after_approval" };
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
  if (firstSight && ref.via !== "packet") {
    // Jira's own Approve button was used where the packet's rules apply (over the limit, approved by the requester, or a callback is needed): they cannot be bypassed.
    const breach = await nativeBreach(deps, cfg, key, live);
    if (breach === "unreadable") return { state: "ERROR" };
    if (breach !== undefined) {
      const outside: ShownChange[] = [{ label: "Approved outside the packet", from: breach.why, to: "Voided. Approve it in the packet" }];
      const done = await withLock(deps.kv, k.lock(key), 30000, async () => voidApproval(deps, key, ref.hash, live.hashed.hash, outside, breach.carryBank));
      if (done.ok && done.value) return { state: "VOIDED", changes: outside, status: WAITING };
    }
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
    const breach = await nativeBreach(deps, cfg, key, live);
    if (breach === "unreadable") return { ok: false, message: "Signed As Seen could not check the vendor's recent changes, so it cannot confirm the approval. Try again in a moment." };
    if (breach !== undefined) return { ok: false, message: breach.paid };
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
