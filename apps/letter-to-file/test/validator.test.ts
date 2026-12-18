import { parseMs } from "../src/time.js";
import { describe, expect, it } from "vitest";
import type { JiraClient } from "../src/core.js";
import { changedSince } from "../src/validator/release-gate.js";

const fake = (updated: string[]): JiraClient => ({ post: async () => ({ issues: updated.map((u, i) => ({ key: `GLUCO-${i}`, id: String(i), fields: { updated: u } })) }) }) as unknown as JiraClient;
const T = parseMs("2026-12-09T10:00:00Z");

describe("release gate freshness", () => {
  it("blocks when another issue was updated after the gate was computed", async () => {
    expect(await changedSince(fake(["2026-12-09T10:00:30.000+0000"]), "GLUCO-59", "2026-12-09T10:00:00Z", T + 60000)).toBe(true);
  });
  it("allows when nothing changed after it (our own earlier writes are older)", async () => {
    expect(await changedSince(fake(["2026-12-09T09:59:40.000+0000"]), "GLUCO-59", "2026-12-09T10:00:00Z", T + 60000)).toBe(false);
    expect(await changedSince(fake([]), "GLUCO-59", "2026-12-09T10:00:00Z", T + 60000)).toBe(false);
  });
  it("fails closed on an unreadable timestamp", async () => {
    expect(await changedSince(fake([]), "GLUCO-59", "garbage", T)).toBe(true);
  });
});
