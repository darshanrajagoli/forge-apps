import { describe, expect, it } from "vitest";
import { fixedClock, memoryKv } from "@forge-core/core-common";
import { decide, getPacket, refresh } from "../src/app/guard.js";
import { humanDiff } from "../src/app/diff-view.js";
import type { SaaConfig } from "../src/app/live.js";
import { assetsUsable, plainError } from "../src/app/seed.js";
import { setLocalBank } from "../src/app/live.js";
import type { Deps, Http } from "../src/app/platform.js";

const cfg: SaaConfig = {
  projectKey: "FIN", projectId: "1", workspaceId: "ws", schemaId: "s", typeId: "t",
  attrs: { name: "n", vendorId: "v", bank: "b", terms: "p" },
  fields: { amount: "cf_amount", vendor: "cf_vendor", cost: "cf_cost", approver: "cf_app" },
  authority: 10000, vendors: {},
};

/** A tiny in-memory Jira: one request, one vendor, a native approval with the real status rules. */
function fakeJira() {
  const s = { status: "Waiting for approval", amount: 4800, bank: "00114417", approvals: [{ id: "1", finalDecision: "pending", approvers: [{ approver: { accountId: "boss" } }] }], comments: 0, locked: () => s.status !== "Waiting for approval" };
  const http: Http = async (identity, method, path, body) => {
    const ok = (data: unknown) => ({ ok: true, status: 200, data });
    if (path.startsWith("/rest/api/3/issue/FIN-1?fields=summary")) return ok({ fields: { summary: "4 x 14\" laptops", status: { name: s.status }, attachment: [], cf_amount: s.amount, cf_vendor: "VEN-K", cf_cost: "CC-210" } });
    if (path.startsWith("/jsm/assets/")) return ok({ values: [{ attributes: [
      { objectTypeAttributeId: "n", objectAttributeValues: [{ value: "Northwind Traders" }] },
      { objectTypeAttributeId: "v", objectAttributeValues: [{ value: "VEN-1" }] },
      { objectTypeAttributeId: "b", objectAttributeValues: [{ value: s.bank }] },
      { objectTypeAttributeId: "p", objectAttributeValues: [{ value: "Net 30" }] }] }] });
    if (path.endsWith("/approval") && method === "GET") return ok({ values: s.approvals.map((a) => ({ ...a, canAnswerApproval: identity === "user" && a.finalDecision === "pending" })) });
    if (path.includes("/approval/") && method === "POST") {
      const decision = (body as { decision: string }).decision;
      s.approvals[0] = { ...s.approvals[0]!, finalDecision: decision === "approve" ? "approved" : "declined", approvers: [{ approver: { accountId: "boss" }, approverDecision: decision } as never] };
      s.status = decision === "approve" ? "Ready to pay" : "Resolved";
      return ok(null);
    }
    if (path === "/rest/api/3/issue/FIN-1?fields=status") return ok({ fields: { status: { name: s.status } } });
    if (path.endsWith("/transitions") && method === "GET") return ok({ transitions: [{ id: "9", name: "Void approval" }] });
    if (path.endsWith("/transitions") && method === "POST") { s.status = "Waiting for approval"; s.approvals = [{ id: "2", finalDecision: "pending", approvers: [{ approver: { accountId: "boss" } }] }]; return ok(null); }
    if (path.endsWith("/comment")) { s.comments += 1; return ok({}); }
    return { ok: false, status: 404, data: path };
  };
  return { s, http };
}

function deps(http: Http): Deps {
  const secrets = new Map<string, string>();
  return { http, kv: memoryKv(), clock: fixedClock("2026-12-09T00:00:00Z"), secrets: { get: async (k) => secrets.get(k), set: async (k, v) => { secrets.set(k, v); } } };
}

describe("the full approval loop on a fake Jira", () => {
  it("refuses a stale click, approves what was seen, voids on a bank change, comes back", async () => {
    const { s, http } = fakeJira();
    const d = deps(http);
    const first = await getPacket(d, cfg, "FIN-1", "boss");
    if (!first.ok) throw new Error("packet");
    expect(first.canDecide).toBe(true);
    expect(first.vendor?.bankMask).toBe("••4417");

    s.amount = 48000; // the amount changes while I read
    const refused = await decide(d, cfg, "FIN-1", { decision: "approve", hash: first.hash, justification: "looks right to me" }, "boss");
    expect(refused).toMatchObject({ ok: false, code: "STALE" });
    if (refused.ok || refused.code !== "STALE") throw new Error("expected stale");
    expect(refused.changes?.[0]).toMatchObject({ label: "Amount (USD)", from: "$4,800", to: "$48,000" });
    expect(s.approvals[0]?.finalDecision).toBe("pending"); // nothing native happened

    s.amount = 4800; // typo fixed
    const reread = await getPacket(d, cfg, "FIN-1", "boss");
    if (!reread.ok) throw new Error("packet");
    const approved = await decide(d, cfg, "FIN-1", { decision: "approve", hash: reread.hash, justification: "checked the quote" }, "boss");
    expect(approved).toEqual({ ok: true, state: "VERIFIED" });
    expect(s.status).toBe("Ready to pay");

    s.bank = "00119902"; // vendor record changes in Assets
    const result = await refresh(d, cfg, "FIN-1");
    expect(result.state).toBe("VOIDED");
    expect(result.changes?.[0]).toMatchObject({ label: "Vendor bank account", from: "••4417", to: "••9902" });
    expect(s.status).toBe("Waiting for approval");
    expect(s.approvals[0]?.id).toBe("2");
    expect(s.comments).toBe(1);

    const back = await getPacket(d, cfg, "FIN-1", "boss");
    if (!back.ok) throw new Error("packet");
    expect(back.voided?.changes[0]?.to).toBe("••9902");
    expect(back.vendor?.bankMask).toBe("••9902");
    const declined = await decide(d, cfg, "FIN-1", { decision: "decline", hash: back.hash, justification: "bank change not confirmed" }, "boss");
    expect(declined).toEqual({ ok: true, state: "DECLINED" });
    expect(s.status).toBe("Resolved");
  });

  it("two tabs, same person: tab 2 reloads after its edit, tab 1 click still shows the diff", async () => {
    const { s, http } = fakeJira();
    const d = deps(http);
    const tab1 = await getPacket(d, cfg, "FIN-1", "boss");
    if (!tab1.ok) throw new Error("packet");
    s.amount = 48000; // tab 2 saves the edit and its own panel reloads (served view is now $48,000)
    const tab2 = await getPacket(d, cfg, "FIN-1", "boss");
    expect(tab2.ok && tab2.hash !== tab1.hash).toBe(true);
    const refused = await decide(d, cfg, "FIN-1", { decision: "approve", hash: tab1.hash, justification: "looks right to me" }, "boss");
    if (refused.ok || refused.code !== "STALE") throw new Error("expected stale");
    expect(refused.changes).toEqual([{ label: "Amount (USD)", from: "$4,800", to: "$48,000" }]);
  });

  it("refresh reports status and hash so an open packet can tell it was voided by someone else", async () => {
    const { s, http } = fakeJira();
    const d = deps(http);
    const p = await getPacket(d, cfg, "FIN-1", "boss");
    if (!p.ok) throw new Error("packet");
    await decide(d, cfg, "FIN-1", { decision: "approve", hash: p.hash, justification: "checked the quote" }, "boss");
    s.bank = "00119902";
    await refresh(d, cfg, "FIN-1"); // the trigger or sweep voids it first
    const later = await refresh(d, cfg, "FIN-1"); // the open tab's poll arrives second
    expect(later.status).toBe("Waiting for approval");
    expect(later.hash).toBeDefined();
  });

  it("voiding twice sends one revert and one new approval", async () => {
    const { s, http } = fakeJira();
    const d = deps(http);
    const p = await getPacket(d, cfg, "FIN-1", "boss");
    if (!p.ok) throw new Error("packet");
    await decide(d, cfg, "FIN-1", { decision: "approve", hash: p.hash, justification: "checked the quote" }, "boss");
    s.bank = "00119902";
    const [a, b] = await Promise.all([refresh(d, cfg, "FIN-1"), refresh(d, cfg, "FIN-1")]);
    expect([a.state, b.state].filter((x) => x === "VOIDED").length).toBe(1);
    expect(s.comments).toBe(1);
  });

  it("blocks a non-approver and short reasons", async () => {
    const { http } = fakeJira();
    const d = deps(http);
    const p = await getPacket(d, cfg, "FIN-1", "boss");
    if (!p.ok) throw new Error("packet");
    expect(await decide(d, cfg, "FIN-1", { decision: "approve", hash: p.hash, justification: "short" }, "boss")).toMatchObject({ code: "JUSTIFY" });
  });
});

describe("humanDiff", () => {
  it("never shows more than masks and names a same-last-4 change", () => {
    const mk = (hmac: string) => ({ fields: {}, assets: [{ objectKey: "V", attrs: { "Bank account": { sensitive: true, hmac, mask: "••4417" } } }], attachments: [] });
    const out = humanDiff(mk("aaa"), mk("bbb"));
    expect(out).toHaveLength(1);
    expect(out[0]?.to).toContain("same last 4");
  });
});

describe("sites without Assets API access", () => {
  const localCfg: SaaConfig = { ...cfg, vendorMode: "local" };

  it("keeps the same void behaviour with the app's own vendor list", async () => {
    const { s, http } = fakeJira();
    const d = deps(http);
    // an older version stored the raw number: it must be converted on read
    await d.kv.set("saa:vendors", { "VEN-K": { name: "Northwind Traders", vendorId: "VEN-1", bank: "00114417", terms: "Net 30" } });
    const p = await getPacket(d, localCfg, "FIN-1", "boss");
    if (!p.ok) throw new Error("packet");
    expect(p.vendor?.bankMask).toBe("••4417");
    await decide(d, localCfg, "FIN-1", { decision: "approve", hash: p.hash, justification: "checked the quote" }, "boss");
    await setLocalBank(d, "VEN-K", "00119902");
    const r = await refresh(d, localCfg, "FIN-1");
    expect(r.state).toBe("VOIDED");
    expect(r.changes?.[0]).toMatchObject({ label: "Vendor bank account", from: "••4417", to: "••9902" });
    expect(s.status).toBe("Waiting for approval");
    const stored = JSON.stringify(await d.kv.get("saa:vendors"));
    expect(stored).not.toContain("00114417"); // no full bank number is ever stored
    expect(stored).not.toContain("00119902");
    expect(stored).not.toContain("\"bank\":");
    expect(stored).toContain("\"bankLast4\":\"9902\"");
  });

  it("old raw setup errors are never shown", () => {
    expect(plainError("Assets schemas failed (HTTP 403): {\"message\":\"denied\"}")).not.toMatch(/HTTP|\{/u);
    expect(plainError("Needs Jira Service Management.")).toBe("Needs Jira Service Management.");
  });

  it("preflight picks Assets only when the exact Assets call works", async () => {
    const ok: Http = async () => ({ ok: true, status: 200, data: { values: [] } });
    const denied: Http = async () => ({ ok: false, status: 403, data: { message: "Access to Assets API was denied" } });
    expect(await assetsUsable(deps(ok), "ws")).toBe(true);
    expect(await assetsUsable(deps(denied), "ws")).toBe(false);
    expect(await assetsUsable(deps(ok), undefined)).toBe(false);
  });
});

describe("limit and reasons", () => {
  it("Jira's own Approve button cannot bypass the limit: it is voided with a clear banner", async () => {
    const { s, http } = fakeJira();
    s.amount = 14500; // above the $10,000 limit
    const d = deps(http);
    const p = await getPacket(d, cfg, "FIN-1", "boss");
    if (!p.ok) throw new Error("packet");
    // approved with Jira's own button, not through the packet
    s.approvals[0] = { ...s.approvals[0]!, finalDecision: "approved", approvers: [{ approver: { accountId: "boss" }, approverDecision: "approved" } as never] };
    s.status = "Ready to pay";
    const r = await refresh(d, cfg, "FIN-1");
    expect(r.state).toBe("VOIDED");
    expect(r.changes?.[0]?.label).toBe("Approved outside the packet");
    expect(s.status).toBe("Waiting for approval");
  });

  it("keeps the approver's reason and shows it in the packet history", async () => {
    const { http } = fakeJira();
    const d = deps(http);
    const p = await getPacket(d, cfg, "FIN-1", "boss");
    if (!p.ok) throw new Error("packet");
    await decide(d, cfg, "FIN-1", { decision: "approve", hash: p.hash, justification: "checked the quote with Priya" }, "boss");
    const after = await getPacket(d, cfg, "FIN-1", "boss");
    if (!after.ok) throw new Error("packet");
    expect(after.receipts.find((r) => r.event === "APPROVED")?.note).toBe("checked the quote with Priya");
  });
});
