import { describe, expect, it } from "vitest";
import { fixedClock, memoryKv } from "@forge-core/core-common";
import { decide, getPacket, recordCallback, refresh } from "../src/app/guard.js";
import type { SaaConfig } from "../src/app/live.js";
import { setLocalBank } from "../src/app/live.js";
import type { Deps, Http } from "../src/app/platform.js";
import { withPaidGate } from "../src/app/seed.js";
import { bankAccountChanged, changedByPerson, jiraTimeMs, refusalMessage } from "../src/engine/index.js";
import { paidGate } from "../src/validator/paid-gate.js";

const cfg: SaaConfig = {
  projectKey: "FIN", projectId: "1", workspaceId: "ws", schemaId: "s", typeId: "t",
  attrs: { name: "n", vendorId: "v", bank: "b", terms: "p" },
  fields: { amount: "cf_amount", vendor: "cf_vendor", cost: "cf_cost", approver: "cf_app" },
  authority: 10000, vendors: {},
};
const LATER = "2026-12-09T00:05:00.000+0000";

/** A small in-memory Jira with a changelog, like loop.test.ts but able to say who edited what. */
function fakeJira() {
  const s = {
    status: "Waiting for approval", amount: 4800, bank: "00114417", broken: false,
    approvals: [{ id: "1", finalDecision: "pending", approvers: [{ approver: { accountId: "boss" } }] }] as { id: string; finalDecision: string; approvers: { approver: { accountId: string }; approverDecision?: string }[] }[],
    changelog: [] as { created: string; author: { accountId: string }; items: { fieldId: string }[] }[],
  };
  const http: Http = async (identity, method, path, body) => {
    const ok = (data: unknown) => ({ ok: true, status: 200, data });
    if (s.broken) return { ok: false, status: 500, data: null };
    if (path.startsWith("/rest/api/3/issue/FIN-1?fields=summary")) return ok({ fields: { summary: "4 x 14\" laptops", status: { name: s.status }, attachment: [], cf_amount: s.amount, cf_vendor: "VEN-K", cf_cost: "CC-210" } });
    if (path.startsWith("/jsm/assets/") && path.endsWith("/history")) return ok([]);
    if (path.startsWith("/jsm/assets/")) return ok({ values: [{ id: "77", attributes: [
      { objectTypeAttributeId: "n", objectAttributeValues: [{ value: "Northwind Traders" }] },
      { objectTypeAttributeId: "v", objectAttributeValues: [{ value: "VEN-1" }] },
      { objectTypeAttributeId: "b", objectAttributeValues: [{ value: s.bank }] },
      { objectTypeAttributeId: "p", objectAttributeValues: [{ value: "Net 30" }] }] }] });
    if (path.includes("/changelog")) return ok({ values: s.changelog });
    if (path.endsWith("/approval") && method === "GET") return ok({ values: s.approvals.map((a) => ({ ...a, canAnswerApproval: identity === "user" && a.finalDecision === "pending" })) });
    if (path.includes("/approval/") && method === "POST") {
      const decision = (body as { decision: string }).decision;
      s.approvals[0] = { ...s.approvals[0]!, finalDecision: decision === "approve" ? "approved" : "declined", approvers: [{ approver: { accountId: "boss" }, approverDecision: decision }] };
      s.status = decision === "approve" ? "Ready to pay" : "Resolved";
      return ok(null);
    }
    if (path === "/rest/api/3/issue/FIN-1?fields=status") return ok({ fields: { status: { name: s.status } } });
    if (path.endsWith("/transitions") && method === "GET") return ok({ transitions: [{ id: "9", name: "Void approval" }] });
    if (path.endsWith("/transitions") && method === "POST") { s.status = "Waiting for approval"; s.approvals = [{ id: "2", finalDecision: "pending", approvers: [{ approver: { accountId: "boss" } }] }]; return ok(null); }
    if (path.endsWith("/comment")) return ok({});
    return { ok: false, status: 404, data: path };
  };
  return { s, http };
}

function deps(http: Http): Deps {
  const secrets = new Map<string, string>();
  return { http, kv: memoryKv(), clock: fixedClock("2026-12-09T00:00:00Z"), secrets: { get: async (k) => secrets.get(k), set: async (k, v) => { secrets.set(k, v); } } };
}

async function approvedOnce() {
  const { s, http } = fakeJira();
  const d = deps(http);
  const p = await getPacket(d, cfg, "FIN-1", "boss");
  if (!p.ok) throw new Error("packet");
  const res = await decide(d, cfg, "FIN-1", { decision: "approve", hash: p.hash, justification: "checked the quote" }, "boss");
  if (!res.ok) throw new Error("approve");
  return { s, d };
}

/** The gate calls the app's own config through the same store. */
async function gate(d: Deps) {
  await d.kv.set("saa:cfg", cfg);
  return paidGate(d, { issue: { key: "FIN-1" } });
}

describe("Mark paid gate", () => {
  it("lets Mark paid through when the approval still matches", async () => {
    const { d } = await approvedOnce();
    expect(await gate(d)).toEqual({ result: true, errorMessage: "" });
  });

  it("refuses with the amount change named, before any sweep has run", async () => {
    const { s, d } = await approvedOnce();
    s.amount = 48000;
    const out = await gate(d);
    expect(out.result).toBe(false);
    expect(out.errorMessage).toContain("Amount changed from $4,800 to $48,000 after approval");
  });

  it("refuses when the vendor's bank account changed, showing masks only", async () => {
    const { s, d } = await approvedOnce();
    s.bank = "00119902";
    const out = await gate(d);
    expect(out.result).toBe(false);
    expect(out.errorMessage).toContain("Vendor bank account changed from ••4417 to ••9902");
    expect(out.errorMessage).not.toContain("00119902");
  });

  it("refuses an approval made with Jira's own button on a request over the limit", async () => {
    const { s, http } = fakeJira();
    const d = deps(http);
    await getPacket(d, cfg, "FIN-1", "boss"); // records what the approver saw
    s.amount = 14500;
    await getPacket(d, cfg, "FIN-1", "boss");
    s.status = "Ready to pay"; // approved natively, outside the packet
    s.approvals[0] = { ...s.approvals[0]!, finalDecision: "approved", approvers: [{ approver: { accountId: "boss" }, approverDecision: "approved" }] };
    const out = await gate(d);
    expect(out.result).toBe(false);
    expect(out.errorMessage).toContain("outside the approval packet");
  });

  it("fails closed when Jira cannot be read, and never throws", async () => {
    const { s, d } = await approvedOnce();
    await d.kv.set("saa:cfg", cfg);
    s.broken = true;
    const out = await paidGate(d, { issue: { key: "FIN-1" } });
    expect(out.result).toBe(false);
    expect(out.errorMessage.length).toBeGreaterThan(10);
  });

  it("ignores other projects and an issue that is not in Ready to pay", async () => {
    const { s, d } = await approvedOnce();
    await d.kv.set("saa:cfg", cfg);
    expect((await paidGate(d, { issue: { key: "OPS-4" } })).result).toBe(true);
    s.status = "Waiting for approval";
    expect((await paidGate(d, { issue: { key: "FIN-1" } })).result).toBe(true);
  });

  it("writes one short message, capped for Jira", () => {
    const changes = [1, 2, 3, 4].map((n) => ({ label: `Field ${n}`, from: "a", to: "b" }));
    const msg = refusalMessage(changes);
    expect(msg).toContain("(and 1 more)");
    expect(msg.length).toBeLessThanOrEqual(280);
    expect(refusalMessage([{ label: "Amount (USD)", from: "$4,800", to: "$48,000" }])).toMatch(/^Amount changed from \$4,800 to \$48,000 after approval/u);
  });
});

describe("attaching the gate in the demo setup", () => {
  it("adds the validator to Mark paid once and leaves other steps alone", () => {
    const steps = [{ name: "Mark paid" }, { name: "Void approval" }] as { name: string; validators?: { ruleKey: string; parameters?: { key?: string } }[] }[];
    expect(withPaidGate(steps, "ari:x")).toBe(true);
    expect(steps[0]?.validators).toEqual([{ ruleKey: "forge:expression-validator", parameters: { key: "ari:x" } }]);
    expect(steps[1]?.validators).toBeUndefined();
    expect(withPaidGate(steps, "ari:x")).toBe(false);
    expect(steps[0]?.validators).toHaveLength(1);
  });
});

describe("a new approval needs a different person and a callback by a second person", () => {
  it("bars the person who changed the amount from approving the new request", async () => {
    const { s, d } = await approvedOnce();
    s.amount = 4900;
    s.changelog.push({ created: LATER, author: { accountId: "boss" }, items: [{ fieldId: "cf_amount" }] });
    expect((await refresh(d, cfg, "FIN-1")).state).toBe("VOIDED");
    const mine = await getPacket(d, cfg, "FIN-1", "boss");
    if (!mine.ok) throw new Error("packet");
    expect(mine.reapproval?.blockedReason).toContain("You changed the amount");
    expect(await decide(d, cfg, "FIN-1", { decision: "approve", hash: mine.hash, justification: "looks fine to me" }, "boss")).toMatchObject({ ok: false, code: "SAME_PERSON" });
    const other = await getPacket(d, cfg, "FIN-1", "carol");
    if (!other.ok) throw new Error("packet");
    expect(other.reapproval?.blockedReason).toBeUndefined();
    expect(await decide(d, cfg, "FIN-1", { decision: "approve", hash: other.hash, justification: "checked the new amount" }, "carol")).toEqual({ ok: true, state: "VERIFIED" });
  });

  it("after a bank change, nobody approves until a second person records a callback, and that person cannot approve", async () => {
    const { s, d } = await approvedOnce();
    s.bank = "00119902";
    s.changelog.push({ created: LATER, author: { accountId: "mallory" }, items: [{ fieldId: "other" }] });
    await refresh(d, cfg, "FIN-1");
    const p = await getPacket(d, cfg, "FIN-1", "carol");
    if (!p.ok) throw new Error("packet");
    expect(p.reapproval?.bankChanged).toBe(true);
    expect(p.reapproval?.callback).toBeUndefined();
    expect(await decide(d, cfg, "FIN-1", { decision: "approve", hash: p.hash, justification: "bank looks right" }, "carol")).toMatchObject({ ok: false, code: "CALLBACK_NEEDED" });
    expect(await recordCallback(d, cfg, "FIN-1", { hash: p.hash, contact: "Ana, AP lead", onFile: false }, "dave")).toMatchObject({ ok: false, code: "ON_FILE" });
    expect(await recordCallback(d, cfg, "FIN-1", { hash: p.hash, contact: "Ana, AP lead", onFile: true }, "carol")).toEqual({ ok: true });
    const mine = await getPacket(d, cfg, "FIN-1", "carol");
    if (!mine.ok) throw new Error("packet");
    expect(mine.reapproval?.callback?.byYou).toBe(true);
    expect(mine.reapproval?.blockedReason).toContain("someone else has to approve");
    expect(await decide(d, cfg, "FIN-1", { decision: "approve", hash: p.hash, justification: "bank looks right" }, "carol")).toMatchObject({ ok: false, code: "CALLBACK_SELF" });
    expect(await recordCallback(d, cfg, "FIN-1", { hash: p.hash, contact: "Ana, AP lead", onFile: true }, "dave")).toEqual({ ok: true });
    expect(await decide(d, cfg, "FIN-1", { decision: "approve", hash: p.hash, justification: "bank looks right" }, "carol")).toEqual({ ok: true, state: "VERIFIED" });
    const after = await getPacket(d, cfg, "FIN-1", "carol");
    if (!after.ok) throw new Error("packet");
    expect(after.receipts.filter((r) => r.event === "APPROVED").at(-1)?.callbackChecked).toBe(true);
    expect(after.receipts.some((r) => r.event === "CALLBACK_VERIFIED" && r.note === "Ana, AP lead")).toBe(true);
    expect(await d.kv.get("saa:callback:FIN-1")).toBeUndefined();
  });

  it("a callback goes stale if the request changes after it was recorded", async () => {
    const { s, d } = await approvedOnce();
    s.bank = "00119902";
    await refresh(d, cfg, "FIN-1");
    const p = await getPacket(d, cfg, "FIN-1", "dave");
    if (!p.ok) throw new Error("packet");
    expect(await recordCallback(d, cfg, "FIN-1", { hash: p.hash, contact: "Ana, AP lead", onFile: true }, "dave")).toEqual({ ok: true });
    s.amount = 4900;
    const q = await getPacket(d, cfg, "FIN-1", "carol");
    if (!q.ok) throw new Error("packet");
    expect(q.reapproval?.callback).toBeUndefined();
    expect(await decide(d, cfg, "FIN-1", { decision: "approve", hash: q.hash, justification: "bank looks right" }, "carol")).toMatchObject({ ok: false, code: "CALLBACK_NEEDED" });
  });

  it("refuses a callback when no bank change is waiting, or the packet is out of date", async () => {
    const { s, d } = await approvedOnce();
    s.amount = 4900;
    await refresh(d, cfg, "FIN-1");
    const p = await getPacket(d, cfg, "FIN-1", "dave");
    if (!p.ok) throw new Error("packet");
    expect(await recordCallback(d, cfg, "FIN-1", { hash: p.hash, contact: "Ana", onFile: true }, "dave")).toMatchObject({ ok: false, code: "NOT_NEEDED" });
    expect(await recordCallback(d, cfg, "FIN-1", { hash: "old", contact: "Ana", onFile: true }, "dave")).toMatchObject({ ok: false, code: "STALE" });
  });

  it("a native Approve click after a bank change is voided, so the callback cannot be skipped", async () => {
    const { s, d } = await approvedOnce();
    s.bank = "00119902";
    await refresh(d, cfg, "FIN-1");
    s.status = "Ready to pay"; // someone uses Jira's own Approve button
    s.approvals[0] = { ...s.approvals[0]!, finalDecision: "approved", approvers: [{ approver: { accountId: "boss" }, approverDecision: "approved" }] };
    const again = await refresh(d, cfg, "FIN-1");
    expect(again.state).toBe("VOIDED");
    expect(again.changes?.[0]?.label).toBe("Approved outside the packet");
    const p = await getPacket(d, cfg, "FIN-1", "carol");
    if (!p.ok) throw new Error("packet");
    expect(p.reapproval?.bankChanged).toBe(true);
  });

  it("on the local vendor list, the person who saved the new account cannot approve it", async () => {
    const { s, http } = fakeJira();
    const d = deps(http);
    const local: SaaConfig = { ...cfg, vendorMode: "local" };
    const key = "VEN-K";
    await d.kv.set("saa:vendors", { [key]: { name: "Northwind Traders", vendorId: "VEN-1", bankHmac: "", bankLast4: "4417", terms: "Net 30" } });
    const p = await getPacket(d, local, "FIN-1", "boss");
    if (!p.ok) throw new Error("packet");
    await decide(d, local, "FIN-1", { decision: "approve", hash: p.hash, justification: "checked the quote" }, "boss");
    await setLocalBank(d, key, "00119902", "dana");
    expect((await refresh(d, local, "FIN-1")).state).toBe("VOIDED");
    const dana = await getPacket(d, local, "FIN-1", "dana");
    if (!dana.ok) throw new Error("packet");
    expect(dana.reapproval?.blockedReason).toContain("vendor's bank account");
    expect(dana.reapproval?.youChangedBank).toBe(true);
    expect(await recordCallback(d, local, "FIN-1", { hash: dana.hash, contact: "Ana, AP lead", onFile: true }, "dana")).toMatchObject({ ok: false, code: "SAME_PERSON" });
    expect(s.status).toBe("Waiting for approval");
  });
});

describe("pure helpers", () => {
  it("only counts edits made by that person after the approval", () => {
    const entries = [
      { created: "2026-12-08T10:00:00.000+0000", author: { accountId: "boss" }, items: [{ fieldId: "cf_amount" }] },
      { created: "2026-12-09T10:00:00.000+0000", author: { accountId: "boss" }, items: [{ fieldId: "cf_vendor" }] },
      { created: "2026-12-09T11:00:00.000+0000", author: { accountId: "eve" }, items: [{ fieldId: "cf_amount" }] },
    ];
    const since = jiraTimeMs("2026-12-09T00:00:00Z");
    expect(changedByPerson(entries, { amount: "cf_amount", vendor: "cf_vendor" }, "boss", since)).toEqual({ amount: false, vendor: true });
    expect(bankAccountChanged([{ label: "Vendor bank account", from: "a", to: "b" }])).toBe(true);
    expect(bankAccountChanged([{ label: "Amount (USD)", from: "a", to: "b" }])).toBe(false);
  });
});
