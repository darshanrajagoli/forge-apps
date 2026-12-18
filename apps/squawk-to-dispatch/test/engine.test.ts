import { describe, expect, it } from "vitest";
import { fixedClock } from "@forge-core/core-common";
import { computeExpiry } from "../src/engine/expiry.js";
import { fmtDay, fmtTime, localParts, nextLocalTime, zonedToMs, TZ } from "../src/engine/time.js";
import { buildDemoState } from "../src/seed/demo.js";
import { allStatuses, confirmDeferral, groundSquawk, ingestSquawk, moveFlight, setNextFlight, signOff, tailStatus } from "../src/service.js";

const t = (iso: string): number => fixedClock(iso).now().getTime();

describe("time and expiry", () => {
  it("handles Chicago wall clock across DST", () => {
    expect(fmtTime(t("2026-12-09T12:00:00Z"))).toBe("06:00");
    expect(fmtTime(t("2026-07-09T11:00:00Z"))).toBe("06:00");
    const spring = zonedToMs({ y: 2026, m: 3, d: 8, h: 23, mi: 59, s: 59 });
    expect(localParts(spring)).toMatchObject({ d: 8, h: 23, mi: 59, s: 59 });
  });
  it("B found Monday 10:00 expires Thursday 23:59; day of discovery excluded", () => {
    const found = zonedToMs({ y: 2026, m: 12, d: 7, h: 10, mi: 0, s: 0 });
    const exp = computeExpiry(found, 3, TZ);
    expect(fmtDay(exp)).toBe("Thu 10 Dec");
    expect(fmtTime(exp)).toBe("23:59");
  });
  it("23:30 discovery follows the same rule, C crosses DST", () => {
    const found = zonedToMs({ y: 2026, m: 3, d: 1, h: 23, mi: 30, s: 0 });
    const exp = computeExpiry(found, 10, TZ);
    expect(localParts(exp)).toMatchObject({ m: 3, d: 11, h: 23, mi: 59, s: 59 });
  });
  it("finds the next 06:00", () => {
    const now = t("2026-12-09T15:00:00Z");
    const next = nextLocalTime(now, 6, 0);
    expect(fmtDay(next)).toBe("Thu 10 Dec");
    expect(fmtTime(next)).toBe("06:00");
  });
});

describe("seed", () => {
  for (const iso of ["2026-12-09T08:00:00Z", "2026-12-09T15:00:00Z", "2026-12-09T20:30:00Z", "2026-07-15T17:00:00Z"]) {
    it(`S1: 3 green, 5 amber, no red at ${iso}`, () => {
      const now = t(iso);
      const st = allStatuses(buildDemoState(now), now);
      expect(st.filter((s) => s.status === "GREEN").map((s) => s.tail).sort()).toEqual(["N208QX", "N224QX", "N231QX"]);
      expect(st.filter((s) => s.status === "AMBER")).toHaveLength(5);
      expect(st.some((s) => s.status === "RED")).toBe(false);
      expect(st.find((s) => s.tail === "N214QX")?.deferrals[0]?.dueSoon).toBe(true);
      expect(st.find((s) => s.tail === "N217QX")?.repeat).toHaveLength(1);
    });
  }
});

describe("the report-to-dispatch loop", () => {
  it("report -> amber -> second report -> red -> move the run -> green", () => {
    const now = t("2026-12-09T08:00:00Z");
    const s = buildDemoState(now);
    ingestSquawk(s, "OPS-1", "N208QX left landing light inop", now);
    const first = s.squawks.find((x) => x.issueKey === "OPS-1");
    expect(first?.tail).toBe("N208QX");
    expect(first?.candidates[0]?.itemId).toBe("33-01");
    const d1 = confirmDeferral(s, { issueKey: "OPS-1", itemId: "33-01", inopCount: 1, positionNote: "left", by: "Controller", now });
    expect(d1.ok).toBe(true);
    const amber = tailStatus(s, "N208QX", now);
    expect(amber.ok && amber.value.status).toBe("AMBER");
    expect(amber.ok && amber.value.headline).toContain("23:59");
    ingestSquawk(s, "OPS-2", "N208QX right landing light out too", now);
    expect(confirmDeferral(s, { issueKey: "OPS-2", itemId: "33-01", inopCount: 1, positionNote: "right", by: "Controller", now }).ok).toBe(true);
    const red = tailStatus(s, "N208QX", now);
    expect(red.ok && red.value.status).toBe("RED");
    expect(red.ok && red.value.headline).toContain("Not released");
    expect(red.ok && red.value.headline).toContain("required 1, operative 0");
    const mv = moveFlight(s, "N208QX", "N224QX", "Controller", now);
    expect(mv.ok && mv.value.message).toBe("Cargo run 0600 moved to N224QX (green). N208QX takes Cargo run 1400. The decision is yours.");
    const moved = allStatuses(s, now);
    const n224 = moved.find((x) => x.tail === "N224QX");
    expect(n224?.status).toBe("GREEN");
    expect(n224?.flightLabel).toBe("Cargo run 0600");
    expect(n224?.night).toBe(true);
    const n208 = moved.find((x) => x.tail === "N208QX");
    expect(n208?.flightLabel).toBe("Cargo run 1400");
    expect(n208?.status).toBe("AMBER");
    expect(n208?.headline).toContain("Not for night flights: Landing lights (33-01) required 1, operative 0");
    expect(n208?.limits.map((l) => l.mode)).toContain("night");
  });
  it("a plane with no run still shows its night limit", () => {
    const now = t("2026-12-09T08:00:00Z");
    const s = buildDemoState(now);
    ingestSquawk(s, "OPS-1", "N208QX left landing light inop", now);
    ingestSquawk(s, "OPS-2", "N208QX right landing light out too", now);
    confirmDeferral(s, { issueKey: "OPS-1", itemId: "33-01", inopCount: 1, positionNote: "", by: "c", now });
    confirmDeferral(s, { issueKey: "OPS-2", itemId: "33-01", inopCount: 1, positionNote: "", by: "c", now });
    setNextFlight(s, "N208QX", null, false, false, "c", now);
    const r = tailStatus(s, "N208QX", now);
    expect(r.ok && r.value.headline).toContain("No flight scheduled. Not for night flights");
  });
  it("rejects bad counts, double decisions and unknown items; ground and sign-off work", () => {
    const now = t("2026-12-09T08:00:00Z");
    const s = buildDemoState(now);
    ingestSquawk(s, "OPS-3", "N231QX coffee machine smells odd", now);
    expect(confirmDeferral(s, { issueKey: "OPS-3", itemId: "99-99", inopCount: 1, positionNote: "", by: "x", now }).ok).toBe(false);
    expect(confirmDeferral(s, { issueKey: "OPS-3", itemId: "33-01", inopCount: 3, positionNote: "", by: "x", now }).ok).toBe(false);
    expect(groundSquawk(s, "OPS-3", "Controller", now).ok).toBe(true);
    const r = tailStatus(s, "N231QX", now);
    expect(r.ok && r.value.status).toBe("RED");
    expect(groundSquawk(s, "OPS-3", "Controller", now).ok).toBe(false);
    expect(signOff(s, "OPS-3", "A. Smith", now).ok).toBe(true);
    const g = tailStatus(s, "N231QX", now);
    expect(g.ok && g.value.status).toBe("GREEN");
  });
  it("flight editor sets the next occurrence", () => {
    const now = t("2026-12-09T08:00:00Z");
    const s = buildDemoState(now);
    expect(setNextFlight(s, "N231QX", "06:00", true, false, "c", now).ok).toBe(true);
    expect(s.aircraft.find((a) => a.tail === "N231QX")?.night).toBe(true);
    expect(setNextFlight(s, "N231QX", "25:00", true, false, "c", now).ok).toBe(false);
  });
});

describe("late-evening seed", () => {
  it("still gives 3 green and 5 amber at 23:00 and 21:10 Chicago", () => {
    for (const iso of ["2026-12-10T05:00:00Z", "2026-12-10T03:10:00Z"]) {
      const now = t(iso);
      const st = allStatuses(buildDemoState(now), now);
      expect(st.filter((x) => x.status === "GREEN")).toHaveLength(3);
      expect(st.filter((x) => x.status === "AMBER")).toHaveLength(5);
    }
  });
});
