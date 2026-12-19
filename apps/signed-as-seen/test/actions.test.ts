import { describe, expect, it } from "vitest";
import { fixedClock, memoryKv } from "@forge-core/core-common";
import { approvalReceiptsImpl, approvalStatusImpl, contextOf, declaredOnly, genManifest, voidedApprovalsImpl } from "../src/actions.js";
import { decide, getPacket, refresh } from "../src/app/guard.js";
import type { SaaConfig } from "../src/app/live.js";
import type { Deps, Http } from "../src/app/platform.js";

const cfg: SaaConfig = {
  projectKey: "FIN", projectId: "1", workspaceId: "ws", schemaId: "s", typeId: "t",
  attrs: { name: "n", vendorId: "v", bank: "b", terms: "p" },
  fields: { amount: "cf_amount", vendor: "cf_vendor", cost: "cf_cost", approver: "cf_app" },
  authority: 10000, vendors: {},
};

function fake() {
  const s = { status: "Waiting for approval", amount: 4800, bank: "00114417", visible: true, approvals: [{ id: "1", finalDecision: "pending", approvers: [{ approver: { accountId: "boss", displayName: "Bea Boss" } }] }] as { id: string; finalDecision: string; approvers: unknown[] }[] };
  const http: Http = async (identity, method, path, body) => {
    const ok = (data: unknown) => ({ ok: true, status: 200, data });
    if (path === "/rest/api/3/issue/FIN-1?fields=status") return s.visible ? ok({ fields: { status: { name: s.status } } }) : { ok: false, status: 404, data: null };
    if (path.startsWith("/rest/api/3/issue/FIN-1?fields=summary")) return ok({ fields: { summary: "Laptops", status: { name: s.status }, attachment: [], cf_amount: s.amount, cf_vendor: "VEN-K", cf_cost: "CC-210" } });
    if (path.startsWith("/jsm/assets/")) return ok({ values: [{ attributes: [
      { objectTypeAttributeId: "n", objectAttributeValues: [{ value: "Northwind Traders" }] },
      { objectTypeAttributeId: "v", objectAttributeValues: [{ value: "VEN-1" }] },
      { objectTypeAttributeId: "b", objectAttributeValues: [{ value: s.bank }] },
      { objectTypeAttributeId: "p", objectAttributeValues: [{ value: "Net 30" }] }] }] });
    if (path.endsWith("/approval") && method === "GET") return ok({ values: s.approvals.map((a) => ({ ...a, canAnswerApproval: identity === "user" && a.finalDecision === "pending" })) });
    if (path.includes("/approval/") && method === "POST") {
      const decision = (body as { decision: string }).decision;
      s.approvals[0] = { ...s.approvals[0]!, finalDecision: decision === "approve" ? "approved" : "declined", approvers: [{ approver: { accountId: "boss", displayName: "Bea Boss" }, approverDecision: decision }] };
      s.status = decision === "approve" ? "Ready to pay" : "Resolved";
      return ok(null);
    }
    if (path === "/rest/api/3/issue/FIN-1?fields=status") return ok({ fields: { status: { name: s.status } } });
    if (path.endsWith("/transitions") && method === "GET") return ok({ transitions: [{ id: "9", name: "Void approval" }] });
    if (path.endsWith("/transitions") && method === "POST") { s.status = "Waiting for approval"; return ok(null); }
    if (path.endsWith("/comment")) return ok({});
    if (path === "/rest/api/3/search/jql") return ok({ issues: s.status === "Waiting for approval" ? [{ key: "FIN-1" }, { key: "FIN-2" }] : [] });
    return { ok: false, status: 404, data: path };
  };
  const secrets = new Map<string, string>();
  const deps: Deps = { http, kv: memoryKv(), clock: fixedClock("2026-12-09T00:00:00Z"), secrets: { get: async (k) => secrets.get(k), set: async (k, v) => { secrets.set(k, v); } } };
  return { s, deps };
}

async function approve(d: Deps) {
  await d.kv.set("saa:cfg", cfg);
  const p = await getPacket(d, cfg, "FIN-1", "boss");
  if (!p.ok) throw new Error("packet");
  await decide(d, cfg, "FIN-1", { decision: "approve", hash: p.hash, justification: "checked the quote" }, "boss");
}

describe("approval-state", () => {
  it("rejects bad keys, unknown projects and unseeded sites without throwing raw errors", async () => {
    const { deps } = fake();
    await expect(approvalStatusImpl(deps, "bad key")).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(approvalStatusImpl(deps, "FIN-1")).rejects.toMatchObject({ code: "NOT_SET_UP" });
    await deps.kv.set("saa:cfg", cfg);
    await expect(approvalStatusImpl(deps, "OPS-1")).rejects.toMatchObject({ code: "NOT_TRACKED" });
  });
  it("hides a request the caller cannot see", async () => {
    const { deps, s } = fake();
    await deps.kv.set("saa:cfg", cfg);
    s.visible = false;
    await expect(approvalStatusImpl(deps, "FIN-1")).rejects.toMatchObject({ code: "NOT_FOUND_OR_FORBIDDEN" });
  });
  it("says awaiting before approval", async () => {
    const { deps } = fake();
    await deps.kv.set("saa:cfg", cfg);
    expect(await approvalStatusImpl(deps, "FIN-1")).toMatchObject({ state: "awaiting", vendor: { bankLast4: "4417" } });
  });
  it("says valid with the approver's name, then voided with exact diffs and masks only", async () => {
    const { deps, s } = fake();
    await approve(deps);
    const ok = await approvalStatusImpl(deps, "FIN-1");
    expect(ok).toMatchObject({ state: "valid", approvedBy: "Bea Boss" });
    expect(JSON.stringify(ok)).not.toContain("00114417");
    expect(JSON.stringify(ok)).not.toContain('"boss"');

    s.bank = "00119902";
    const changed = await approvalStatusImpl(deps, "FIN-1");
    expect(changed.state).toBe("changed");
    expect(changed.changes?.[0]).toMatchObject({ label: "Vendor bank account", from: "••4417", to: "••9902" });

    await refresh(deps, cfg, "FIN-1");
    const voided = await approvalStatusImpl(deps, "FIN-1");
    expect(voided.state).toBe("voided");
    expect(voided.changes?.[0]?.to).toBe("••9902");
    expect(JSON.stringify(voided)).not.toContain("00119902");
  });
  it("falls back to a short reference when the approver cannot be matched", async () => {
    const { deps, s } = fake();
    await approve(deps);
    s.approvals[0] = { id: "1", finalDecision: "approved", approvers: [{ approver: { accountId: "someone-else" }, approverDecision: "approved" }] };
    const r = await approvalStatusImpl(deps, "FIN-1");
    expect(r.approvedBy).toMatch(/^approver ref [0-9a-f]{8}$/u);
  });
});

describe("approval-log and voided-list", () => {
  it("lists receipts in order with hashes and a verifiable chain", async () => {
    const { deps, s } = fake();
    await approve(deps);
    s.bank = "00119902";
    await refresh(deps, cfg, "FIN-1");
    const r = await approvalReceiptsImpl(deps, "FIN-1");
    expect(r.chain).toBe("valid");
    expect(r.receipts.map((x) => x.event)).toEqual(expect.arrayContaining(["ENTRY", "SERVED", "APPROVED", "VOID"]));
    expect(r.receipts[1]?.prevHash).toBe(r.receipts[0]?.rowHash);
    expect(r.verify).toContain("verify-receipt.mjs");
    expect(r.exportRows).toHaveLength(r.count);
  });
  it("reports an empty list and flags a tampered chain", async () => {
    const { deps } = fake();
    await deps.kv.set("saa:cfg", cfg);
    expect((await approvalReceiptsImpl(deps, "FIN-1")).count).toBe(0);
    await approve(deps);
    const rows = (await deps.kv.get<{ event: string }[]>("saa:rcpt:FIN-1"))!;
    rows[1]!.event = "FORGED";
    await deps.kv.set("saa:rcpt:FIN-1", rows);
    expect((await approvalReceiptsImpl(deps, "FIN-1")).chain).toBe("invalid");
  });
  it("lists voided approvals from waiting requests only", async () => {
    const { deps, s } = fake();
    await approve(deps);
    s.bank = "00119902";
    await refresh(deps, cfg, "FIN-1");
    const v = await voidedApprovalsImpl(deps);
    expect(v.count).toBe(1);
    expect(v.items[0]).toMatchObject({ issueKey: "FIN-1", bankChanged: true });
  });
});

describe("wiring", () => {
  it("strips platform keys and merges context", () => {
    expect(declaredOnly("approval-state", { issueKey: "FIN-1", context: {}, orgId: "o" })).toEqual({ issueKey: "FIN-1" });
    expect(contextOf({ context: { cloudId: "c" } }, { accountId: "a" })).toEqual({ cloudId: "c", accountId: "a" });
  });
  it("generates three GET actions and one MCP server with every function", () => {
    const y = genManifest();
    expect(y.match(/actionVerb: GET/gu)).toHaveLength(3);
    expect(y).toContain('key: "saa-mcp"');
    expect(y).toContain('key: "payment-approval-checker"');
    expect(y).toContain("You cannot approve");
    for (const f of ["saa-paid-validate", "resolver", "on-issue-updated", "on-attachment", "sweep"]) expect(y).toContain(`key: "${f}"`);
  });
});
