import { describe, expect, it } from "vitest";
import { contextOf, declaredOnly } from "../src/actions.js";

describe("action payload hygiene", () => {
  it("strips platform keys such as context and orgId", () => {
    const payload = { tail: "N208QX", context: { cloudId: "c", accountId: "a" }, orgId: "o", extra: 1 };
    expect(declaredOnly("plane-status", payload)).toEqual({ tail: "N208QX" });
    expect(declaredOnly("can-dispatch", { ...payload, night: true })).toEqual({ tail: "N208QX", night: true });
  });
  it("takes caller context from the payload when no second argument is given", () => {
    expect(contextOf({ context: { cloudId: "c", accountId: "a" } }, undefined)).toEqual({ cloudId: "c", accountId: "a" });
    expect(contextOf({ context: { cloudId: "c" } }, { accountId: "b" })).toEqual({ cloudId: "c", accountId: "b" });
  });
});

import { parseDeparture } from "../src/engine/time.js";
import { fmtDayTime } from "../src/engine/time.js";
describe("departure parsing", () => {
  it("reads bare times as Chicago wall time, offsets as given", () => {
    expect(fmtDayTime(parseDeparture("2026-12-10T06:00") ?? 0)).toBe("Thu 10 Dec 06:00");
    expect(fmtDayTime(parseDeparture("2026-12-10T12:00:00Z") ?? 0)).toBe("Thu 10 Dec 06:00");
    expect(parseDeparture("tomorrow")).toBeNull();
  });
});

import { memoryKv, fixedClock } from "@forge-core/core-common";
import type { JiraClient } from "@forge-core/core-common";
import { draftDeferralImpl } from "../src/actions.js";
import { buildDemoState } from "../src/seed/demo.js";
import { ingestSquawk } from "../src/service.js";
import { loadState, saveState } from "../src/repo/store.js";

describe("no account ids in storage", () => {
  it("a Rovo draft stores no account id", async () => {
    const kv = memoryKv();
    const clock = fixedClock("2026-12-09T14:00:00Z");
    const now = clock.now().getTime();
    const state = buildDemoState(now);
    ingestSquawk(state, "OPS-1", "N208QX left landing light inop", now);
    await saveState(kv, state);
    const jira = { get: async () => ({ permissions: { EDIT_ISSUES: { havePermission: true } } }) } as unknown as JiraClient;
    await draftDeferralImpl({ issueKey: "OPS-1", itemId: "33-01" }, kv, clock, jira);
    const saved = JSON.stringify(await loadState(kv));
    expect(saved).not.toContain("712020");
    expect(saved).not.toContain("secret-account");
    expect(saved).toContain("Rovo draft");
  });
});
