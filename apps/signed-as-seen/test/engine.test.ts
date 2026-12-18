import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildSnapshot, createNotes, createReceipt, diffSnapshots, evaluateApprovalPolicy, pid, verifyReceiptChain } from "../src/engine/index.js";
import type { SnapshotInput } from "../src/engine/snapshot.js";
import { verify as verifyStandalone } from "../scripts/verify-receipt.mjs";

const fixture = JSON.parse(readFileSync(new URL("./fixtures/snapshot-input.json", import.meta.url), "utf8")) as SnapshotInput;
const receiptFixture = JSON.parse(readFileSync(new URL("./fixtures/receipt-export.json", import.meta.url), "utf8")) as Awaited<ReturnType<typeof createReceipt>>[];

describe("signed-as-seen pure engine", () => {
  it("builds a stable v1 canonical snapshot and hash", async () => {
    const first = await buildSnapshot(fixture, "test-install-key");
    const second = await buildSnapshot({ ...fixture, fields: [...fixture.fields].reverse() }, "test-install-key");
    expect(first.canonical).toBe(second.canonical);
    expect(first.hash).toBe(second.hash);
    expect(first.hash).toBe("73bcfdeb649630c0eabe46cda62d98f05d7d4ee7c819b8b75b93c75354e0b945");
    expect(first.hash).toMatch(/^[a-f0-9]{64}$/u);
  });

  it("keeps sensitive values out of snapshots while making their changes material", async () => {
    const first = await buildSnapshot(fixture, "test-install-key");
    const changed = structuredClone(fixture);
    if (changed.assets?.[0]) changed.assets[0].attrs["Bank account"]!.value = "00119902";
    const second = await buildSnapshot(changed, "test-install-key");
    expect(first.canonical).not.toContain("00114417");
    expect(first.canonical).toContain("••4417");
    expect(first.hash).not.toBe(second.hash);
  });

  it("normalizes all specified field families", async () => {
    const snapshot = await buildSnapshot({
      issue: "FIN-2", requestTypeId: "purchase", fields: [
        { key: "n", label: "Number", type: "number", value: "4800.00" },
        { key: "s", label: "Select", type: "select", value: { id: "opt-1", value: "Engineering" } },
        { key: "u", label: "User", type: "user", value: "acct-123" },
        { key: "a", label: "ADF", type: "adf", value: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: " Hello " }] }, { type: "paragraph", content: [{ type: "text", text: "world" }] }] } },
        { key: "d", label: "Date", type: "date", value: "2026-11-18T00:00:00.000Z" },
        { key: "dt", label: "Datetime", type: "datetime", value: "2026-11-18T10:20:30.999+05:30" },
        { key: "m", label: "Multi", type: "text", value: [" B ", "A"], multi: true },
        { key: "r", label: "Asset", type: "assets-reference", value: { objectKey: "VEN-1" } },
      ],
    }, "test-install-key");
    expect(snapshot.snapshot.fields.n?.value).toBe(4800);
    expect(snapshot.snapshot.fields.s?.value).toBe("opt-1:Engineering");
    expect(snapshot.snapshot.fields.u?.value).toBe(pid("test-install-key", "acct-123"));
    expect(snapshot.snapshot.fields.a?.value).toBe("Hello\nworld");
    expect(snapshot.snapshot.fields.d?.value).toBe("2026-11-18");
    expect(snapshot.snapshot.fields.dt?.value).toBe("2026-11-18T04:50:30Z");
    expect(snapshot.snapshot.fields.m?.value).toBe("A|B");
    expect(snapshot.snapshot.fields.r?.value).toBe("VEN-1");
  });

  it("reports deterministic changed leaves", () => {
    expect(diffSnapshots({ fields: { amount: 4800 }, assets: [] }, { fields: { amount: 48000 }, assets: [] })).toEqual([
      { field: "fields.amount", from: 4800, to: 48000 },
    ]);
  });

  it("checks authority and separation of duties", () => {
    expect(evaluateApprovalPolicy({ requesterPid: "r", approverPid: "a", amount: 4800, authority: 10000 }).allowed).toBe(true);
    expect(evaluateApprovalPolicy({ requesterPid: "r", approverPid: "a", amount: 14500, authority: 10000 }).reasons).toContain("OVER_AUTHORITY");
    expect(evaluateApprovalPolicy({ requesterPid: "a", approverPid: "a", amount: 1, authority: 10000 }).reasons).toContain("REQUESTER_CANNOT_APPROVE");
  });

  it("creates verifiable receipt chains and detects edits", async () => {
    expect(await verifyReceiptChain(receiptFixture)).toBe(true);
    expect(verifyStandalone(receiptFixture)).toBe(true);
    const first = await createReceipt({ issueKey: "FIN-1", event: "ENTRY", hash: "h1", actor: pid("key", "user1"), detail: {}, createdAt: "2026-11-18T00:00:00.000Z" });
    const second = await createReceipt({ issueKey: "FIN-1", event: "SERVED", hash: "h1", actor: pid("key", "user2"), detail: { changed: false }, createdAt: "2026-11-18T00:00:01.000Z", prevHash: first.row_hash });
    expect(await verifyReceiptChain([first, second])).toBe(true);
    expect(verifyStandalone([first, second])).toBe(true);
    expect(await verifyReceiptChain([{ ...first, event: "VOID" }, second])).toBe(false);
    expect(verifyStandalone([{ ...first, event: "VOID" }, second])).toBe(false);
  });

  it("returns no note at 2.7x and the exact note at 27.4x", () => {
    const peerAmounts = [540, 1200, 1750, 2400, 14500];
    expect(createNotes({ amount: 4800, peerAmounts, costCentre: "CC-210" })).toEqual([]);
    expect(createNotes({ amount: 48000, peerAmounts, costCentre: "CC-210" })).toEqual(["27.4x the CC-210 median ($1,750)."]);
  });

  it("keeps account ids out of the canonical snapshot", async () => {
    const result = await buildSnapshot({ ...fixture, fields: [{ key: "user", label: "User", type: "user", value: "raw-account-id" }] }, "test-install-key");
    expect(result.canonical).not.toContain("raw-account-id");
    expect(result.canonical).toContain(pid("test-install-key", "raw-account-id"));
  });
});
