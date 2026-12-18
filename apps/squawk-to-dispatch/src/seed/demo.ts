import { melById } from "../data/mel.js";
import { computeExpiry, intervalDays } from "../engine/expiry.js";
import { addCivilDays, localParts, nextLocalTime, TZ, zonedToMs } from "../engine/time.js";
import { matchSquawk } from "../match/matcher.js";
import { MEL } from "../data/mel.js";
import type { Aircraft, Config, Deferral, Squawk, State } from "../engine/types.js";

const HOUR = 3_600_000;
export const DISCLAIMER = "Decision support. The certificated person decides. Fictional sample data modelled on the FAA's public master list format; not for operational use.";

export function defaultConfig(now: number): Config {
  return { timezone: TZ, repeatThreshold: 3, repeatWindowDays: 10, dueSoonHours: 24, seededAt: now };
}

/** Build the demo fleet relative to `now` (America/Chicago). Time-relative on purpose: re-seeding re-bases it. */
export function buildDemoState(now: number): State {
  const cfg = defaultConfig(now);
  const today = localParts(now, TZ);
  const at = (daysAgo: number, h: number, mi: number): number => zonedToMs({ ...addCivilDays(today, -daysAgo), h, mi, s: 0 }, TZ);
  const lateToday = zonedToMs({ ...today, h: 23, mi: 30, s: 0 }, TZ);
  const late = today.h >= 21; // after 21:00 local, N214QX is found a day later so its deadline is not already behind its flight
  const base = { icing: false, singlePilot: true, type: "Cessna 208B", base: "MEM" } as const;
  const aircraft: Aircraft[] = [
    { ...base, tail: "N208QX", nextFlightAt: nextLocalTime(now, 6, 0), night: true, ifr: false },
    { ...base, tail: "N211QX", nextFlightAt: nextLocalTime(now, 7, 30), night: false, ifr: false },
    { ...base, tail: "N214QX", nextFlightAt: late ? now + 2 * HOUR : Math.min(now + 2 * HOUR, lateToday), night: false, ifr: false },
    { ...base, tail: "N217QX", nextFlightAt: nextLocalTime(now, 8, 15), night: false, ifr: false },
    { ...base, tail: "N221QX", nextFlightAt: nextLocalTime(now, 10, 0), night: false, ifr: false },
    { ...base, tail: "N224QX", nextFlightAt: nextLocalTime(now, 14, 0), night: false, ifr: false },
    { ...base, tail: "N228QX", nextFlightAt: nextLocalTime(now, 10, 15), night: false, ifr: true },
    { ...base, tail: "N231QX", nextFlightAt: null, night: false, ifr: false },
  ];
  // [issue, tail, text, daysAgo, hh, mm, closed]
  const rows: [string, string, string, number, number, number, boolean][] = [
    ["SEED-01", "N211QX", "taxi light not working", 4, 9, 10, false],
    ["SEED-02", "N214QX", "tail strobe inop, beacon ok", late ? 2 : 3, 9, 40, false],
    ["SEED-03", "N217QX", "nav light flickering", 9, 15, 20, true],
    ["SEED-04", "N217QX", "nav light flickering", 5, 14, 5, true],
    ["SEED-05", "N217QX", "nav light flickering", 1, 16, 45, false],
    ["SEED-06", "N221QX", "hour meter stuck", 30, 11, 0, false],
    ["SEED-07", "N228QX", "COM 2 noisy, unreadable", 3, 8, 30, false],
    ["SEED-08", "N228QX", "wx radar no returns", 2, 13, 15, false],
    ["SEED-09", "N208QX", "pitot heat light on in cruise", 12, 10, 0, true],
    ["SEED-10", "N224QX", "cabin dome light out", 6, 12, 0, true],
    ["SEED-11", "N224QX", "cargo door light flickers", 20, 12, 0, true],
    ["SEED-12", "N231QX", "autopilot disconnect chirp", 15, 12, 0, true],
    ["SEED-13", "N211QX", "left landing light inop", 40, 12, 0, true],
    ["SEED-14", "N208QX", "left fuel qty reads low", 25, 12, 0, true],
    ["SEED-15", "N231QX", "static on com 1", 8, 12, 0, true],
  ];
  const squawks: Squawk[] = rows.map(([issueKey, tail, text, daysAgo, h, mi, closed]) => {
    const m = matchSquawk(text, MEL, tail);
    return {
      issueKey, tail, text, discoveredAt: at(daysAgo, h, mi), state: closed ? "CLOSED" : "DEFERRED",
      ata4: m.candidates[0] === undefined ? null : melById(m.candidates[0].itemId)?.ata4 ?? null, candidates: m.candidates, notDeferrable: m.notDeferrable,
    };
  });
  // The 33-03 item for N217QX is located by its 3340 chapter, as in the spec.
  for (const s of squawks) if (s.tail === "N217QX") s.ata4 = "3340";
  const deferralRows: [string, string, string][] = [
    // issue, tail, item (time and interval come from the squawk and the item)
    ["SEED-01", "N211QX", "33-02"], ["SEED-02", "N214QX", "33-04"], ["SEED-05", "N217QX", "33-03"], ["SEED-06", "N221QX", "31-01"],
    ["SEED-07", "N228QX", "23-01"], ["SEED-08", "N228QX", "34-05"],
  ];
  const deferrals: Deferral[] = deferralRows.map(([issueKey, tail, itemId], i) => {
    const sq = squawks.find((s) => s.issueKey === issueKey);
    const item = melById(itemId);
    if (sq === undefined || item === undefined) throw new Error("seed row missing");
    const days = intervalDays(item) ?? 0;
    return {
      id: i + 1, tail, itemId, issueKey, category: item.category, inopCount: 1, positionNote: "", discoveredAt: sq.discoveredAt,
      expiresAt: computeExpiry(sq.discoveredAt, days, TZ), state: "OPEN", confirmedBy: "demo seed",
    };
  });
  return { cfg, aircraft, deferrals, squawks, audit: [{ at: now, by: "demo seed", text: "Demo data seeded: 8 planes, 6 open deferrals." }], nextId: deferrals.length + 1 };
}

