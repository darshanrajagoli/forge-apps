import { describe, expect, it } from "vitest";
import { fixedClock, memoryKv } from "@forge-core/core-common";
import { decide, getPacket } from "../src/app/guard.js";
import type { SaaConfig } from "../src/app/live.js";

import type { Deps, Http } from "../src/app/platform.js";
import { checkPayFile, parsePayFile } from "../src/app/payfile.js";

const cfg: SaaConfig = {
  projectKey: "FIN", projectId: "1", workspaceId: "ws", schemaId: "s", typeId: "t",
  attrs: { name: "n", vendorId: "v", bank: "b", terms: "p" },
  fields: { amount: "cf_amount", vendor: "cf_vendor", cost: "cf_cost", approver: "cf_app" },
  authority: 10000, vendors: {},
};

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

const run = (d: Deps, text: string) => checkPayFile(d, cfg, text);

describe("Payment file check", () => {
  it("reads lines, skips a header and lists unreadable lines", () => {
    const r = parsePayFile("key,amount,account\nFIN-1; $4,800 ;00114417\nFIN-3, \"4,800\", 00114417\nnonsense\n\nFIN-2\t10\t1234");
    expect(r.lines.map((l) => [l.key, l.amount, l.account])).toEqual([["FIN-1", 4800, "00114417"], ["FIN-3", 4800, "00114417"], ["FIN-2", 10, "1234"]]);
    expect(r.bad).toEqual([4]);
  });

  it("clears a line that pays exactly what was approved to the account the approver saw", async () => {
    const { d } = await approvedOnce();
    const r = await run(d, "FIN-1, 4800, 0011 4417");
    expect(r.ok && r.pay === 1 && r.hold === 0 && r.payTotal === 4800).toBe(true);
    if (r.ok) expect(r.rows[0]?.reason).toContain("••4417");
  });

  it("holds a line whose amount differs from the approval", async () => {
    const { d } = await approvedOnce();
    const r = await run(d, "FIN-1, 48000, 00114417");
    expect(r.ok && r.hold === 1).toBe(true);
    if (r.ok) expect(r.rows[0]?.reason).toBe("The file pays $48,000. The approver approved $4,800.");
  });

  it("holds a line paying a different account, naming only the last four digits", async () => {
    const { d } = await approvedOnce();
    const r = await run(d, "FIN-1, 4800, 99119902");
    if (!r.ok) throw new Error("not ok");
    expect(r.hold).toBe(1);
    expect(r.rows[0]?.reason).toContain("••9902");
    expect(r.rows[0]?.reason).toContain("••4417");
    expect(JSON.stringify(r)).not.toContain("99119902");
  });

  it("holds a request that is not approved", async () => {
    const { http } = fakeJira();
    const r = await run(deps(http), "FIN-1, 4800, 00114417");
    expect(r.ok && r.hold === 1).toBe(true);
    if (r.ok) expect(r.rows[0]?.reason).toContain("Not approved");
  });

  it("holds a duplicate line and a key from another project", async () => {
    const { d } = await approvedOnce();
    const r = await run(d, "FIN-1, 4800, 00114417\nFIN-1, 4800, 00114417\nOPS-3, 10, 1234");
    if (!r.ok) throw new Error("not ok");
    expect(r.pay).toBe(1);
    expect(r.hold).toBe(2);
    expect(r.rows.map((x) => x.reason).join(" ")).toContain("paid twice");
    expect(r.rows.map((x) => x.reason).join(" ")).toContain("Not a request in FIN");
  });

  it("holds an approved request whose vendor bank changed after approval", async () => {
    const { s, d } = await approvedOnce();
    s.bank = "00119902";
    const r = await run(d, "FIN-1, 4800, 00119902");
    expect(r.ok && r.hold === 1 && r.pay === 0).toBe(true);
  });

  it("refuses an empty or oversized file", async () => {
    const { d } = await approvedOnce();
    expect((await run(d, "  ")).ok).toBe(false);
    expect((await run(d, "x".repeat(20001))).ok).toBe(false);
  });
});
