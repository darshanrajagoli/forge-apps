import type { Aircraft, Deferral, DeferralView, MelItem, Reason, Squawk, Status, TailStatus } from "./types.js";
import { fmtDay, fmtTime, localParts } from "./time.js";
import { melById } from "../data/mel.js";

const HOUR = 3_600_000;
export interface EvalOptions { tz: string; dueSoonHours: number; repeatThreshold: number; repeatWindowDays: number }
export interface Flight { at: number | null; night: boolean; ifr: boolean; icing: boolean; singlePilot: boolean }

/** "Cargo run 0600" in operator-local time, or "No flight scheduled". */
export function flightLabel(at: number | null, tz: string): string {
  return at === null ? "No flight scheduled" : `Cargo run ${fmtTime(at, tz).replace(":", "")}`;
}

function requiredFor(item: MelItem, f: Flight): number {
  return Math.max(item.reqBase, f.night ? item.reqNight : 0, f.ifr ? item.reqIfr : 0, f.icing ? item.reqIcing : 0);
}

/** Open deferrals count against an item; proposals never do. */
export function operativeCount(item: MelItem, deferrals: Deferral[]): number {
  const inop = deferrals.filter((d) => d.state === "OPEN" && d.itemId === item.id).reduce((n, d) => n + d.inopCount, 0);
  return item.installed - inop;
}

function repeatFlags(tail: string, squawks: Squawk[], now: number, o: EvalOptions): { ata4: string; count: number }[] {
  const from = now - o.repeatWindowDays * 24 * HOUR;
  const counts = new Map<string, number>();
  for (const s of squawks) {
    if (s.tail !== tail || s.ata4 === null || s.discoveredAt < from || s.discoveredAt > now) continue;
    counts.set(s.ata4, (counts.get(s.ata4) ?? 0) + 1);
  }
  return [...counts.entries()].filter(([, n]) => n >= o.repeatThreshold).map(([ata4, count]) => ({ ata4, count }));
}

/** The one deterministic release check. Neither the UI nor the agent computes dispatchability anywhere else. */
export function evaluateTail(now: number, aircraft: Aircraft, flightOverride: Partial<Flight> | undefined, deferrals: Deferral[], squawks: Squawk[], o: EvalOptions): TailStatus {
  const own = deferrals.filter((d) => d.tail === aircraft.tail);
  const flight: Flight = {
    at: aircraft.nextFlightAt, night: aircraft.night, ifr: aircraft.ifr, icing: aircraft.icing, singlePilot: aircraft.singlePilot,
    ...flightOverride,
  };
  const hasFlight = flight.at !== null;
  const flags = hasFlight ? flight : { ...flight, night: false, ifr: false, icing: false };
  const reasons: Reason[] = [];
  const notes: string[] = [];
  const open = own.filter((d) => d.state === "OPEN");
  const itemIds = [...new Set(open.map((d) => d.itemId))];
  const departAt = flight.at ?? now;

  for (const id of itemIds) {
    const item = melById(id);
    if (item === undefined) continue;
    const operative = operativeCount(item, open);
    const required = requiredFor(item, flags);
    if (operative < required) reasons.push({ code: "REQUIRED_NOT_MET", itemId: id, text: `${item.title} (${id}) required ${required}, operative ${operative}` });
    if (item.conflicts?.some((c) => itemIds.includes(c)) === true) {
      const other = item.conflicts.find((c) => itemIds.includes(c)) ?? "";
      if (id < other) reasons.push({ code: "CONFLICT", itemId: id, text: `${id} and ${other} cannot both be deferred` });
    }
    const r = item.restriction;
    if (r !== undefined && flags[r.when]) {
      if (r.blocks) reasons.push({ code: "RESTRICTION_BLOCKS", itemId: id, text: `${r.text} (${id})` });
      else notes.push(`${r.text} (${id})`);
    }
  }
  for (const d of open) {
    if (d.expiresAt < now) reasons.push({ code: "EXPIRED", itemId: d.itemId, text: `Deferral ${d.itemId} expired ${fmtDay(d.expiresAt, o.tz)} 23:59` });
    else if (d.expiresAt < departAt) reasons.push({ code: "EXPIRES_BEFORE_DEPARTURE", itemId: d.itemId, text: `Deferral ${d.itemId} expires ${fmtDay(d.expiresAt, o.tz)} 23:59, before the flight` });
  }
  for (const s of squawks) if (s.tail === aircraft.tail && s.state === "GROUNDED") reasons.push({ code: "GROUNDED_SQUAWK", itemId: "", text: `Grounded: no approved-list item for ${s.issueKey}` });

  const views: DeferralView[] = own.filter((d) => d.state !== "CLOSED").map((d) => {
    const hoursLeft = Math.floor((d.expiresAt - now) / HOUR);
    return {
      id: d.id, issueKey: d.issueKey, itemId: d.itemId, title: melById(d.itemId)?.title ?? d.itemId, category: d.category, inopCount: d.inopCount,
      expiresAt: d.expiresAt, expiresLabel: `${fmtDay(d.expiresAt, o.tz)} 23:59`, hoursLeft, dueSoon: d.state === "OPEN" && hoursLeft >= 0 && hoursLeft < o.dueSoonHours,
      proposed: d.state === "PROPOSED", positionNote: d.positionNote,
    };
  }).sort((a, b) => a.expiresAt - b.expiresAt);

  const limits: { mode: "night" | "ifr" | "icing"; text: string }[] = [];
  const MODES = [["night", "night flights", "reqNight"], ["ifr", "IFR flights", "reqIfr"], ["icing", "flight in icing", "reqIcing"]] as const;
  for (const [mode, words] of MODES) {
    if (flags[mode]) continue;
    for (const id of itemIds) {
      const item = melById(id);
      if (item === undefined) continue;
      const required = requiredFor(item, { ...flags, night: false, ifr: false, icing: false, [mode]: true });
      const operative = operativeCount(item, open);
      if (operative < required) limits.push({ mode, text: `Not for ${words}: ${item.title} (${id}) required ${required}, operative ${operative}` });
    }
  }

  const label = flightLabel(flight.at, o.tz);
  const status: Status = reasons.length > 0 ? "RED" : open.length > 0 ? "AMBER" : "GREEN";
  const nightTag = hasFlight && flight.night ? " (night)" : "";
  let headline: string;
  const first = reasons[0];
  if (status === "RED" && first !== undefined) headline = `Not released for ${label}${nightTag}: ${first.text}`;
  else if (status === "AMBER") {
    const lead = `${hasFlight ? "" : "No flight scheduled. "}${limits[0] === undefined ? "" : `${limits[0].text}. `}`;
    const next = [...open].sort((a, b) => a.expiresAt - b.expiresAt)[0];
    headline = `${lead}Can fly with ${open.length} deferral${open.length === 1 ? "" : "s"}. Next deadline ${next ? fmtDay(next.expiresAt, o.tz) : ""} 23:59 (${next?.itemId ?? ""} ${melById(next?.itemId ?? "")?.title ?? ""})`;
  } else headline = "No open deferrals";
  return {
    tail: aircraft.tail, status, headline, flightLabel: label, nextFlightAt: flight.at, night: flight.night, ifr: flight.ifr,
    reasons, notes, limits, deferrals: views, repeat: repeatFlags(aircraft.tail, squawks, now, o), computedAt: now,
  };
}

/** Local-date helper for callers: today's date key in operator time. */
export function localDateKey(ms: number, tz: string): string {
  const p = localParts(ms, tz);
  return `${p.y}-${String(p.m).padStart(2, "0")}-${String(p.d).padStart(2, "0")}`;
}
