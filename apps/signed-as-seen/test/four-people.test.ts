import { describe, expect, it } from "vitest";
import { fixedClock, memoryKv } from "@forge-core/core-common";
import { decide, getPacket, recordCallback, refresh } from "../src/app/guard.js";
import type { SaaConfig } from "../src/app/live.js";
import { setLocalBank, setLocalPhone } from "../src/app/live.js";
import type { Deps, Http } from "../src/app/platform.js";
import { paidGate } from "../src/validator/paid-gate.js";

const cfg: SaaConfig = {
  projectKey: "FIN", projectId: "1", workspaceId: "ws", schemaId: "s", typeId: "t",
  attrs: { name: "n", vendorId: "v", bank: "b", terms: "p", phone: "ph" },
  fields: { amount: "cf_amount", vendor: "cf_vendor", cost: "cf_cost", approver: "cf_app" },
  authority: 10000, vendors: {},
};
const local: SaaConfig = { ...cfg, vendorMode: "local" };
const NOW = "2026-12-09T00:00:00Z";
// eslint-disable-next-line no-restricted-globals -- test fixture dates relative to a fixed clock
const DAYS = (n: number): string => new Date(Date.parse(NOW) - n * 86_400_000).toISOString().replace("Z", "+0000");

interface Row { actor?: { accountId: string; displayName?: string }; created: string; affectedAttribute: string; oldValue?: string; newValue?: string; type?: string }
const bankRow = (who: string, ago: number): Row => ({ actor: { accountId: who, displayName: `${who} Name` }, created: DAYS(ago), affectedAttribute: "Bank account", oldValue: "00114417", newValue: "00119902" });
const phoneRow = (who: string, ago: number): Row => ({ actor: { accountId: who, displayName: `${who} Name` }, created: DAYS(ago), affectedAttribute: "Phone", oldValue: "+1 555 0142", newValue: "+1 555 0999" });
const creationRows: Row[] = [
  { actor: { accountId: "app" }, created: DAYS(90), affectedAttribute: "Bank account", oldValue: "", newValue: "00114417" },
  { actor: { accountId: "app" }, created: DAYS(1), affectedAttribute: "Phone", oldValue: "", newValue: "+1 555 0142" },
  { actor: { accountId: "app" }, created: DAYS(2), affectedAttribute: "Bank account", type: "CREATED", newValue: "00114417" },
];

function fakeJira(opts: { reporter?: string; history?: Row[]; phone?: string | undefined } = {}) {
  const s = {
    status: "Waiting for approval", amount: 4800, bank: "00114417", historyBroken: false,
    reporter: opts.reporter ?? "rita", history: opts.history ?? ([] as Row[]), phone: "phone" in opts ? opts.phone : "+1 555 0142",
    approvals: [{ id: "1", finalDecision: "pending", approvers: [{ approver: { accountId: "carol" } }] }] as { id: string; finalDecision: string; approvers: { approver: { accountId: string }; approverDecision?: string }[] }[],
  };
  const http: Http = async (identity, method, path, body) => {
    const ok = (data: unknown) => ({ ok: true, status: 200, data });
    if (path.startsWith("/rest/api/3/issue/FIN-1?fields=summary")) return ok({ fields: { summary: "Laptops", status: { name: s.status }, attachment: [], reporter: { accountId: s.reporter, displayName: `${s.reporter} Name` }, cf_amount: s.amount, cf_vendor: "VEN-K", cf_cost: "CC-210" } });
    if (path.startsWith("/jsm/assets/") && path.endsWith("/history")) return s.historyBroken ? { ok: false, status: 500, data: null } : ok(s.history);
    if (path.startsWith("/jsm/assets/")) return ok({ values: [{ id: "77", attributes: [
      { objectTypeAttributeId: "n", objectAttributeValues: [{ value: "Northwind Traders" }] },
      { objectTypeAttributeId: "v", objectAttributeValues: [{ value: "VEN-1" }] },
      { objectTypeAttributeId: "b", objectAttributeValues: [{ value: s.bank }] },
      { objectTypeAttributeId: "p", objectAttributeValues: [{ value: "Net 30" }] },
      ...(s.phone === undefined ? [] : [{ objectTypeAttributeId: "ph", objectAttributeValues: [{ value: s.phone }] }])] }] });
    if (path.includes("/changelog")) return ok({ values: [] });
    if (path.endsWith("/approval") && method === "GET") return ok({ values: s.approvals.map((a) => ({ ...a, canAnswerApproval: identity === "user" && a.finalDecision === "pending" })) });
    if (path.includes("/approval/") && method === "POST") {
      const decision = (body as { decision: string }).decision;
      s.approvals[0] = { ...s.approvals[0]!, finalDecision: decision === "approve" ? "approved" : "declined", approvers: [{ approver: { accountId: "carol" }, approverDecision: decision }] };
      s.status = decision === "approve" ? "Ready to pay" : "Resolved";
      return ok(null);
    }
    if (path === "/rest/api/3/issue/FIN-1?fields=status") return ok({ fields: { status: { name: s.status } } });
    if (path.endsWith("/transitions") && method === "GET") return ok({ transitions: [{ id: "9", name: "Void approval" }] });
    if (path.endsWith("/transitions") && method === "POST") { s.status = "Waiting for approval"; s.approvals = [{ id: "2", finalDecision: "pending", approvers: [{ approver: { accountId: "carol" } }] }]; return ok(null); }
    if (path.endsWith("/comment")) return ok({});
    return { ok: false, status: 404, data: path };
  };
  return { s, http };
}

function deps(http: Http): Deps {
  const secrets = new Map<string, string>();
  return { http, kv: memoryKv(), clock: fixedClock(NOW), secrets: { get: async (k) => secrets.get(k), set: async (k, v) => { secrets.set(k, v); } } };
}

const packet = async (d: Deps, c: SaaConfig, who: string) => { const p = await getPacket(d, c, "FIN-1", who); if (!p.ok) throw new Error("packet"); return p; };
const approve = async (d: Deps, c: SaaConfig, who: string) => decide(d, c, "FIN-1", { decision: "approve", hash: (await packet(d, c, who)).hash, justification: "checked the quote" }, who);
const call = async (d: Deps, c: SaaConfig, who: string, onFile = false) => recordCallback(d, c, "FIN-1", { hash: (await packet(d, c, who)).hash, contact: "Ana, AP lead", onFile }, who);
const nativeApprove = (s: ReturnType<typeof fakeJira>["s"], by = "carol") => { s.status = "Ready to pay"; s.approvals[0] = { ...s.approvals[0]!, finalDecision: "approved", approvers: [{ approver: { accountId: by }, approverDecision: "approved" }] }; };
const gate = async (d: Deps, c: SaaConfig) => { await d.kv.set("saa:cfg", c); return paidGate(d, { issue: { key: "FIN-1" } }); };

describe("self-approval", () => {
  it("refuses the person who raised the request and says why in the packet", async () => {
    const { http } = fakeJira({ reporter: "carol" });
    const d = deps(http);
    const p = await packet(d, cfg, "carol");
    expect(p.canDecide).toBe(false);
    expect(p.cannotDecideReason).toBe("You raised this request, so someone else has to approve it.");
    const res = await decide(d, cfg, "FIN-1", { decision: "approve", hash: p.hash, justification: "my own request" }, "carol");
    expect(res).toMatchObject({ ok: false, code: "REQUESTER_SELF" });
    const after = await packet(d, cfg, "carol");
    expect(after.receipts.some((r) => r.event === "SAME_PERSON_REFUSED")).toBe(true);
  });

  it("lets a different person approve the same request", async () => {
    const { http } = fakeJira({ reporter: "rita" });
    expect(await approve(deps(http), cfg, "carol")).toEqual({ ok: true, state: "VERIFIED" });
  });

  it("voids Jira's own Approve click by the requester, and the paid gate refuses meanwhile", async () => {
    const { s, http } = fakeJira({ reporter: "carol" });
    const d = deps(http);
    await packet(d, cfg, "dave");
    nativeApprove(s, "carol");
    expect((await gate(d, cfg)).errorMessage).toContain("person who raised the request");
    const out = await refresh(d, cfg, "FIN-1");
    expect(out.state).toBe("VOIDED");
    expect(out.changes?.[0]?.from).toBe("Approved by the person who raised the request");
    expect(s.status).toBe("Waiting for approval");
  });

  it("works the same on the local vendor list", async () => {
    const { http } = fakeJira({ reporter: "carol" });
    const d = deps(http);
    await d.kv.set("saa:vendors", { "VEN-K": { name: "Northwind Traders", vendorId: "VEN-1", bankHmac: "", bankLast4: "4417", terms: "Net 30" } });
    expect(await approve(d, local, "carol")).toMatchObject({ ok: false, code: "REQUESTER_SELF" });
  });
});

describe("a recent bank change needs a callback, even on a first approval (Assets)", () => {
  it("blocks approval until a second person calls, then allows it", async () => {
    const { http } = fakeJira({ history: [...creationRows, bankRow("mallory", 5)] });
    const d = deps(http);
    const p = await packet(d, cfg, "carol");
    expect(p.reapproval).toMatchObject({ callbackNeeded: true, reason: "recent_bank_change", reasonText: "recent bank change", bankChangedAt: DAYS(5) });
    expect(await approve(d, cfg, "carol")).toMatchObject({ ok: false, code: "CALLBACK_NEEDED" });
    expect(await call(d, cfg, "dave")).toEqual({ ok: true });
    expect(await approve(d, cfg, "carol")).toEqual({ ok: true, state: "VERIFIED" });
  });

  it("does not ask for a callback when the change is older than 30 days, or is only the creation", async () => {
    const { http } = fakeJira({ history: [...creationRows, bankRow("mallory", 45)] });
    const d = deps(http);
    expect((await packet(d, cfg, "carol")).reapproval).toBeUndefined();
    expect(await approve(d, cfg, "carol")).toEqual({ ok: true, state: "VERIFIED" });
  });

  it("fails closed when the history cannot be read", async () => {
    const { s, http } = fakeJira();
    const d = deps(http);
    s.historyBroken = true;
    expect(await approve(d, cfg, "carol")).toMatchObject({ ok: false, code: "HISTORY_UNREADABLE" });
    expect(await call(d, cfg, "dave")).toMatchObject({ ok: false, code: "HISTORY_UNREADABLE" });
    expect(s.status).toBe("Waiting for approval");
  });

  it("the bank changer can neither call nor approve", async () => {
    const { http } = fakeJira({ history: [bankRow("carol", 3)] });
    const d = deps(http);
    expect(await call(d, cfg, "carol")).toMatchObject({ ok: false, code: "SAME_PERSON" });
    expect(await call(d, cfg, "dave")).toEqual({ ok: true });
    expect(await approve(d, cfg, "carol")).toMatchObject({ ok: false, code: "SAME_PERSON" });
  });

  it("the requester cannot make the callback", async () => {
    const { http } = fakeJira({ reporter: "rita", history: [bankRow("mallory", 3)] });
    expect(await call(deps(http), cfg, "rita")).toMatchObject({ ok: false, code: "REQUESTER_SELF", message: "You raised this request, so someone else has to make the callback." });
  });

  it("the caller cannot approve", async () => {
    const { http } = fakeJira({ history: [bankRow("mallory", 3)] });
    const d = deps(http);
    expect(await call(d, cfg, "carol")).toEqual({ ok: true });
    expect(await approve(d, cfg, "carol")).toMatchObject({ ok: false, code: "CALLBACK_SELF" });
  });

  it("refuses an approval when the requester also changed the bank account", async () => {
    const { http } = fakeJira({ reporter: "rita", history: [bankRow("rita", 3)] });
    const d = deps(http);
    expect(await call(d, cfg, "dave")).toEqual({ ok: true });
    expect(await approve(d, cfg, "carol")).toMatchObject({ ok: false, code: "REQUESTER_CHANGED_BANK" });
    expect((await packet(d, cfg, "carol")).reapproval?.blockedReason).toContain("also changed the vendor's bank account");
  });

  it("shows the four people with names read live, and who is waiting", async () => {
    const { http } = fakeJira({ reporter: "rita", history: [bankRow("mallory", 3)] });
    const d = deps(http);
    const before = await packet(d, cfg, "carol");
    expect(before.people).toEqual([
      { role: "Asked for payment", who: "rita Name", state: "ok" },
      { role: "Changed bank account", who: "mallory Name", state: "ok" },
      { role: "Called the vendor", who: "Not yet called", state: "waiting" },
      { role: "Approves", who: "You", state: "waiting" },
    ]);
    await call(d, cfg, "dave");
    const after = await packet(d, cfg, "carol");
    expect(after.people?.[2]).toEqual({ role: "Called the vendor", who: "A colleague", state: "ok" });
    expect(after.people?.[3]?.state).toBe("ok");
    const asCaller = await packet(d, cfg, "dave");
    expect(asCaller.people?.[2]).toMatchObject({ who: "You", state: "same" });
    expect(JSON.stringify(await d.kv.get("saa:callback:FIN-1"))).not.toContain("Name");
  });

  it("voids a native Approve click on a request that needed the callback, and Mark paid is refused", async () => {
    const { s, http } = fakeJira({ history: [bankRow("mallory", 3)] });
    const d = deps(http);
    await packet(d, cfg, "dave");
    nativeApprove(s);
    expect((await gate(d, cfg)).errorMessage).toContain("callback");
    const out = await refresh(d, cfg, "FIN-1");
    expect(out.state).toBe("VOIDED");
    expect(s.status).toBe("Waiting for approval");
    expect((await packet(d, cfg, "carol")).reapproval).toMatchObject({ callbackNeeded: true, reason: "recent_bank_change" });
  });

  it("does not guess when the history is unreadable on a native approval: Mark paid is refused", async () => {
    const { s, http } = fakeJira();
    const d = deps(http);
    await packet(d, cfg, "dave");
    nativeApprove(s);
    s.historyBroken = true;
    expect((await gate(d, cfg)).result).toBe(false);
    expect((await refresh(d, cfg, "FIN-1")).state).toBe("ERROR");
  });
});

describe("the callback number must have been on file for 14 days (Assets)", () => {
  it("refuses a callback when the phone number changed 2 days ago", async () => {
    const { http } = fakeJira({ history: [bankRow("mallory", 2), phoneRow("mallory", 2)] });
    const d = deps(http);
    const p = await packet(d, cfg, "carol");
    expect(p.reapproval?.callbackPhone).toMatchObject({ number: "+1 555 0142", tooNew: true, daysAgo: 2 });
    const res = await call(d, cfg, "dave", true);
    expect(res).toMatchObject({ ok: false, code: "PHONE_TOO_NEW" });
    expect(res.ok ? "" : res.message).toBe("This vendor's phone number changed 2 days ago. A fraudster who changes the bank account often changes the phone number too. Call a number that has been on file for at least 14 days.");
  });

  it("allows it when the number has been on file since the vendor was created, with no tick box", async () => {
    const { http } = fakeJira({ history: [...creationRows, bankRow("mallory", 2)] });
    const d = deps(http);
    expect((await packet(d, cfg, "carol")).reapproval?.callbackPhone).toMatchObject({ number: "+1 555 0142", tooNew: false });
    expect(await call(d, cfg, "dave", false)).toEqual({ ok: true });
  });

  it("allows it when the number changed more than 14 days ago", async () => {
    const { http } = fakeJira({ history: [phoneRow("x", 20), bankRow("mallory", 2)] });
    expect(await call(deps(http), cfg, "dave")).toEqual({ ok: true });
  });

  it("keeps the tick box when the vendor has no phone on file", async () => {
    const { http } = fakeJira({ history: [bankRow("mallory", 2)], phone: undefined });
    const d = deps(http);
    expect(await call(d, cfg, "dave", false)).toMatchObject({ ok: false, code: "ON_FILE" });
    expect(await call(d, cfg, "dave", true)).toEqual({ ok: true });
  });
});

describe("the same rules on the local vendor list", () => {
  async function localSite(reporter = "rita") {
    const { s, http } = fakeJira({ reporter });
    const d = deps(http);
    await d.kv.set("saa:vendors", { "VEN-K": { name: "Northwind Traders", vendorId: "VEN-1", bankHmac: "", bankLast4: "4417", terms: "Net 30", phone: "+1 555 0142" } });
    return { s, d };
  }

  it("bank only: a callback is needed and works, because the phone has been on file since the vendor was added", async () => {
    const { d } = await localSite();
    await setLocalBank(d, "VEN-K", "00119902", "mallory");
    const p = await packet(d, local, "carol");
    expect(p.reapproval).toMatchObject({ callbackNeeded: true, reason: "recent_bank_change" });
    expect(await approve(d, local, "carol")).toMatchObject({ ok: false, code: "CALLBACK_NEEDED" });
    expect(await call(d, local, "mallory")).toMatchObject({ ok: false, code: "SAME_PERSON" });
    expect(await call(d, local, "rita")).toMatchObject({ ok: false, code: "REQUESTER_SELF" });
    expect(await call(d, local, "dave")).toEqual({ ok: true });
    expect(await approve(d, local, "mallory")).toMatchObject({ ok: false, code: "SAME_PERSON" });
    expect(await approve(d, local, "carol")).toEqual({ ok: true, state: "VERIFIED" });
  });

  it("bank plus phone together: the callback is refused as PHONE_TOO_NEW", async () => {
    const { d } = await localSite();
    await setLocalBank(d, "VEN-K", "00119902", "mallory");
    await setLocalPhone(d, "VEN-K", "+1 555 0999");
    expect(await call(d, local, "dave", true)).toMatchObject({ ok: false, code: "PHONE_TOO_NEW" });
    expect(await approve(d, local, "carol")).toMatchObject({ ok: false, code: "CALLBACK_NEEDED" });
  });

  it("a phone number changed 20 days ago is old enough", async () => {
    const { d } = await localSite();
    await d.kv.set("saa:vendors", { "VEN-K": { name: "Northwind Traders", vendorId: "VEN-1", bankHmac: "", bankLast4: "4417", terms: "Net 30", phone: "+1 555 0999", phoneAt: DAYS(20) } });
    await setLocalBank(d, "VEN-K", "00119902", "mallory");
    expect(await call(d, local, "dave")).toEqual({ ok: true });
  });

  it("refuses an approval when the requester changed the bank account", async () => {
    const { d } = await localSite("rita");
    await setLocalBank(d, "VEN-K", "00119902", "rita");
    expect(await call(d, local, "dave")).toEqual({ ok: true });
    expect(await approve(d, local, "carol")).toMatchObject({ ok: false, code: "REQUESTER_CHANGED_BANK" });
  });

  it("voids a native approval of a request that needed the callback, and Mark paid is refused", async () => {
    const { s, d } = await localSite();
    await packet(d, local, "dave");
    await setLocalBank(d, "VEN-K", "00119902", "mallory");
    nativeApprove(s);
    expect((await gate(d, local)).result).toBe(false);
    expect((await refresh(d, local, "FIN-1")).state).toBe("VOIDED");
  });

  it("stores no names or account ids with the callback", async () => {
    const { d } = await localSite();
    await setLocalBank(d, "VEN-K", "00119902", "mallory");
    await call(d, local, "dave");
    const raw = JSON.stringify(await d.kv.get("saa:callback:FIN-1")) + JSON.stringify(await d.kv.get("saa:bankby:VEN-K"));
    expect(raw).not.toMatch(/dave|mallory|rita/u);
  });
});
