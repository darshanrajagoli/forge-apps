import { describe, expect, it } from "vitest";
import { checkChange, submitAssessment, type Deps } from "../src/actions/logic.js";
import { parseInput, schemas } from "../src/actions/schema.js";
import { packHash, saveAssessment, loadAssessment, type Live } from "../src/assess/service.js";
import { buildPack } from "../src/evidence/pack.js";
import { fixedClock, memoryKv, type JiraClient } from "../src/core.js";
import { rawFromFixtures } from "../src/seed/raw.js";

async function setup(judgeEdit = false): Promise<{ d: Deps; live: Live }> {
  const pack = buildPack(rawFromFixtures(26, { changeDate: "2026-12-09", judgeEdit }));
  const live: Live = { pack, hash: await packHash(pack), version: "4.2", projectKey: "GLUCO" };
  const kv = memoryKv(); const clock = fixedClock("2026-12-09T10:00:00Z");
  const d: Deps = { kv, clock, ctx: { jira: {} as JiraClient, kv, clock }, resolveEpic: async (k) => (k === "GLUCO-26" || k === "GLUCO-50" ? "GLUCO-26" : undefined), live: async () => live, epics: async () => [], afterWrite: async () => undefined };
  return { d, live };
}
const answers = (cites: { key: string; quote: string }[], answer = "NO"): string => JSON.stringify([{ nodeId: "Q1", answer, rationale: "r", citations: cites }, { nodeId: "SV", answer: "YES", rationale: "x", citations: [] }]);

describe("MCP tool input", () => {
  it("strips platform keys (context, orgId) before validating, but still rejects bad declared values", () => {
    const ok = parseInput(schemas.check_change, { issueKey: "GLUCO-26", context: { cloudId: "x" }, orgId: "o" });
    expect(ok).toEqual({ ok: true, value: { issueKey: "GLUCO-26" } });
    expect(parseInput(schemas.check_change, { issueKey: "bad key", orgId: "o" }).ok).toBe(false);
    expect(parseInput(schemas.check_change, { orgId: "o" }).ok).toBe(false);
  });
});

describe("check_change", () => {
  it("returns the pack, questions and the screen for the what-if text without writing", async () => {
    const { d, live } = await setup();
    const r = await checkChange(d, { issueKey: "GLUCO-50", proposedChange: "Retrained dosing model on data from 3 new hospitals" }) as { evidenceHash: string; rulesScreen: { outcome: string; outsidePccp: boolean }; questions: { nodeId: string }[]; evidence: { items: { key: string }[] } };
    expect(r.evidenceHash).toBe(live.hash);
    expect(r.rulesScreen).toMatchObject({ outcome: "NEEDS_510K", outsidePccp: true });
    expect(r.questions.map((q) => q.nodeId)).toContain("P2.M1.B1");
    expect(r.questions.map((q) => q.nodeId)).not.toContain("SV");
    expect(r.evidence.items.some((i) => i.key === "PROPOSED#description")).toBe(true);
    expect(await loadAssessment(d.ctx, "GLUCO-26")).toBeUndefined();
  });
  it("hides unreadable issues", async () => {
    const { d } = await setup();
    await expect(checkChange(d, { issueKey: "GLUCO-999" })).rejects.toMatchObject({ code: "NOT_FOUND_OR_FORBIDDEN" });
  });
});

describe("submit_assessment", () => {
  const input = (hash: string, a: string) => ({ epicKey: "GLUCO-26", evidenceHash: hash, answersJson: a, confirmedByUser: true });
  it("stores verified proposals, downgrades fabricated quotes and unsupported YES, never attests Section VI", async () => {
    const { d, live } = await setup();
    const real = live.pack.items.find((i) => i.key === "GLUCO-26#summary")!;
    const good = await submitAssessment(d, input(live.hash, answers([{ key: real.key, quote: real.text.slice(0, 30) }]))) as { perNode: { nodeId: string; stored: string }[] };
    expect(good.perNode.find((p) => p.nodeId === "Q1")?.stored).toBe("NO");
    expect(good.perNode.find((p) => p.nodeId === "SV")?.stored).toBe("UNCLEAR");
    const a = await loadAssessment(d.ctx, "GLUCO-26");
    expect(a?.answers.SV?.finalSource).toBeUndefined();
    expect(a?.status).toBe("proposed");
    const fabricated = await submitAssessment(d, input(live.hash, answers([{ key: real.key, quote: "this sentence is not in the source" }], "YES"))) as { perNode: { nodeId: string; stored: string }[] };
    expect(fabricated.perNode.find((p) => p.nodeId === "Q1")?.stored).toBe("UNCLEAR");
    const noCite = await submitAssessment(d, input(live.hash, answers([], "YES"))) as { perNode: { nodeId: string; stored: string }[] };
    expect(noCite.perNode.find((p) => p.nodeId === "Q1")?.stored).toBe("UNCLEAR");
  });
  it("refuses without the person's confirmation and while the regulatory lead is reviewing", async () => {
    const { d, live } = await setup();
    await expect(submitAssessment(d, { ...input(live.hash, answers([])), confirmedByUser: false })).rejects.toMatchObject({ code: "CONFIRMATION_REQUIRED" });
    expect(await loadAssessment(d.ctx, "GLUCO-26")).toBeUndefined();
    await submitAssessment(d, input(live.hash, answers([])));
    const a = (await loadAssessment(d.ctx, "GLUCO-26"))!;
    a.status = "in_review"; await saveAssessment(d.ctx, a);
    await expect(submitAssessment(d, input(live.hash, answers([])))).rejects.toMatchObject({ code: "IN_REVIEW" });
  });
  it("rejects stale hashes, unknown nodes and already accepted assessments, writing nothing", async () => {
    const { d, live } = await setup();
    await expect(submitAssessment(d, input("0".repeat(64), answers([])))).rejects.toMatchObject({ code: "STALE_EVIDENCE" });
    await expect(submitAssessment(d, input(live.hash, JSON.stringify([{ nodeId: "Q9", answer: "NO" }])))).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(submitAssessment(d, input(live.hash, "not json"))).rejects.toMatchObject({ code: "VALIDATION" });
    expect(await loadAssessment(d.ctx, "GLUCO-26")).toBeUndefined();
    await submitAssessment(d, input(live.hash, answers([])));
    const a = (await loadAssessment(d.ctx, "GLUCO-26"))!;
    a.status = "approved"; await saveAssessment(d.ctx, a);
    await expect(submitAssessment(d, input(live.hash, answers([])))).rejects.toMatchObject({ code: "ALREADY_APPROVED" });
  });
});

describe("quote verification", () => {
  const items = [{ key: "GLUCO-26#summary", text: "Quarterly retraining of the dosing model, now adding data from 3 new hospitals." }];
  it("accepts a verbatim quote and rejects stitched, ellipsis and what-if quotes", async () => {
    const { verifyQuote } = await import("../src/assess/verify.js");
    expect(verifyQuote({ key: "GLUCO-26#summary", quote: "adding data from 3 new hospitals" }, items).ok).toBe(true);
    expect(verifyQuote({ key: "GLUCO-26#summary", quote: "d…a…t…a…f…r…o…m" }, items).ok).toBe(false);
    expect(verifyQuote({ key: "GLUCO-26#summary", quote: "Quarterly retraining ... 3 new hospitals" }, items).ok).toBe(false);
    expect(verifyQuote({ key: "PROPOSED#description", quote: "adding data from 3 new hospitals" }, items).ok).toBe(false);
    expect(verifyQuote({ key: "GLUCO-26#summary", quote: "this sentence is not in the source" }, items).ok).toBe(false);
  });
});

describe("check -> submit round trip with the documented shape", () => {
  it("an assistant using answersExample's shape on the retraining change ends at Needs 510(k) review", async () => {
    const { d } = await setup(true);
    const c = await checkChange(d, { issueKey: "GLUCO-26" }) as { evidenceHash: string; questions: { nodeId: string }[]; submit: { answersExample: string; answerShape: string } };
    const example = JSON.parse(c.submit.answersExample) as { nodeId: string; answer: string; rationale: string; citations: { key: string; quote: string }[] }[];
    expect(Object.keys(example[0]!).sort()).toEqual(["answer", "citations", "nodeId", "rationale"]);
    expect(Object.keys(example[0]!.citations[0]!).sort()).toEqual(["key", "quote"]);
    expect(c.submit.answerShape).toContain("nodeId");
    const cite = example[0]!.citations;
    const yes = new Set(["P1", "Q4"]);
    const list = c.questions.map((q) => ({ nodeId: q.nodeId, answer: yes.has(q.nodeId) ? "YES" : "NO", rationale: "From the change text.", citations: yes.has(q.nodeId) || q.nodeId.startsWith("P2") ? cite : [] }));
    const r = await submitAssessment(d, { epicKey: "GLUCO-26", evidenceHash: c.evidenceHash, matchedModificationId: "M1", answersJson: JSON.stringify(list), confirmedByUser: true }) as { provisionalOutcome: string };
    expect(r.provisionalOutcome).toBe("Needs 510(k) review");
    expect((await loadAssessment(d.ctx, "GLUCO-26"))?.status).toBe("proposed");
  });
  it("unknown fields are an explicit VALIDATION error naming the expected fields, never dropped", async () => {
    const { d, live } = await setup();
    await expect(submitAssessment(d, { epicKey: "GLUCO-26", evidenceHash: live.hash, answersJson: JSON.stringify([{ itemKey: "Q1", text: "NO" }]), confirmedByUser: true })).rejects.toMatchObject({ code: "VALIDATION", message: expect.stringContaining("Expected fields: nodeId, answer, rationale, citations") });
    await expect(submitAssessment(d, { epicKey: "GLUCO-26", evidenceHash: live.hash, answersJson: JSON.stringify([{ nodeId: "Q1", answer: "NO", rationale: "r", citations: [{ itemKey: "x", text: "y" }] }]), confirmedByUser: true })).rejects.toMatchObject({ code: "VALIDATION", message: expect.stringContaining("Expected fields: key, quote") });
  });
});
