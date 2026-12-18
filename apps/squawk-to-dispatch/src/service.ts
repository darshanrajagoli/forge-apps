import type { Aircraft, Deferral, MelItem, Squawk, State, TailStatus } from "./engine/types.js";
import { MEL, melById } from "./data/mel.js";
import { computeExpiry, intervalDays } from "./engine/expiry.js";
import { evaluateTail, flightLabel, operativeCount, type EvalOptions } from "./engine/dispatch.js";
import { nextLocalTime, zonedToMs, localParts, addCivilDays } from "./engine/time.js";
import { detectTail, matchSquawk } from "./match/matcher.js";

export type Res<T> = { ok: true; value: T } | { ok: false; code: string; message: string };
const fail = (code: string, message: string): { ok: false; code: string; message: string } => ({ ok: false, code, message });

export function evalOptions(state: State): EvalOptions {
  const { timezone, dueSoonHours, repeatThreshold, repeatWindowDays } = state.cfg;
  return { tz: timezone, dueSoonHours, repeatThreshold, repeatWindowDays };
}

/** Status of every plane, red first. */
export function allStatuses(state: State, now: number): TailStatus[] {
  const o = evalOptions(state);
  return state.aircraft.map((a) => evaluateTail(now, a, undefined, state.deferrals, state.squawks, o));
}

export function tailStatus(state: State, tail: string, now: number, flight?: { departureAt?: number; night?: boolean; ifr?: boolean; icing?: boolean }): Res<TailStatus> {
  const a = state.aircraft.find((x) => x.tail === tail.toUpperCase());
  if (a === undefined) return fail("UNKNOWN_TAIL", `No plane ${tail} in this fleet`);
  const over: { at?: number; night?: boolean; ifr?: boolean; icing?: boolean } = {};
  if (flight?.departureAt !== undefined) over.at = flight.departureAt;
  if (flight?.night !== undefined) over.night = flight.night;
  if (flight?.ifr !== undefined) over.ifr = flight.ifr;
  if (flight?.icing !== undefined) over.icing = flight.icing;
  return { ok: true, value: evaluateTail(now, a, over, state.deferrals, state.squawks, evalOptions(state)) };
}

export function audit(state: State, at: number, by: string, text: string, tail?: string): void {
  state.audit.unshift({ at, by, text, ...(tail === undefined ? {} : { tail }) });
  if (state.audit.length > 200) state.audit.length = 200;
}

/** Create (or refresh) the squawk row for an issue. Matching is deterministic, so the same text gives the same list. */
export function ingestSquawk(state: State, issueKey: string, text: string, createdAt: number, tailHint?: string): Squawk {
  const existing = state.squawks.find((s) => s.issueKey === issueKey);
  if (existing !== undefined && existing.state !== "AWAITING_CONTROLLER") return existing;
  const tail = (tailHint !== undefined && state.aircraft.some((a) => a.tail === tailHint) ? tailHint : null) ?? detectTail(text, state.aircraft.map((a) => a.tail));
  const m = matchSquawk(text, MEL, tail);
  const row: Squawk = { issueKey, tail, text, discoveredAt: existing?.discoveredAt ?? createdAt, state: "AWAITING_CONTROLLER", ata4: null, candidates: m.candidates, notDeferrable: m.notDeferrable, ...(existing?.agent === undefined ? {} : { agent: existing.agent }) };
  if (existing === undefined) state.squawks.push(row);
  else Object.assign(existing, row);
  return existing ?? row;
}

/** The controller picks an approved-list item. A person decides; this only records and counts days. */
export function confirmDeferral(state: State, a: { issueKey: string; itemId: string; inopCount: number; positionNote: string; by: string; now: number; proposed?: boolean }): Res<Deferral> {
  const sq = state.squawks.find((s) => s.issueKey === a.issueKey);
  if (sq === undefined) return fail("NOT_A_SQUAWK", "This issue is not a squawk yet");
  if (sq.tail === null) return fail("NO_TAIL", "Pick the plane first");
  if (sq.state !== "AWAITING_CONTROLLER") return fail("ALREADY_DECIDED", "A decision is already recorded for this squawk");
  const item = melById(a.itemId);
  if (item === undefined) return fail("NOT_IN_LIST", "That item is not on the approved list");
  const days = intervalDays(item);
  if (days === null) return fail("NO_INTERVAL", "This item needs an interval before it can be deferred");
  const open = state.deferrals.filter((d) => d.tail === sq.tail && d.state === "OPEN");
  const remaining = operativeCount(item, open);
  if (!Number.isInteger(a.inopCount) || a.inopCount < 1 || a.inopCount > remaining) return fail("BAD_COUNT", `Count must be between 1 and ${remaining}`);
  const d: Deferral = {
    id: state.nextId, tail: sq.tail, itemId: item.id, issueKey: sq.issueKey, category: item.category, inopCount: a.inopCount,
    positionNote: a.positionNote.slice(0, 40), discoveredAt: sq.discoveredAt, expiresAt: computeExpiry(sq.discoveredAt, days, state.cfg.timezone),
    state: a.proposed === true ? "PROPOSED" : "OPEN", ...(a.proposed === true ? { proposedBy: a.by } : { confirmedBy: a.by }),
  };
  state.nextId += 1;
  state.deferrals.push(d);
  if (a.proposed !== true) {
    sq.state = "DEFERRED";
    sq.ata4 = item.ata4;
  }
  audit(state, a.now, a.by, a.proposed === true ? `Rovo proposed ${item.id} ${item.title} (pending a person)` : `Deferred ${item.id} ${item.title} x${a.inopCount} for ${sq.issueKey}`, sq.tail);
  return { ok: true, value: d };
}

/** Finalise a deferral that Rovo only proposed. */
export function finalisePending(state: State, deferralId: number, by: string, now: number): Res<Deferral> {
  const d = state.deferrals.find((x) => x.id === deferralId);
  if (d === undefined || d.state !== "PROPOSED") return fail("NOT_PROPOSED", "No pending proposal with that id");
  const sq = state.squawks.find((s) => s.issueKey === d.issueKey);
  const item = melById(d.itemId);
  if (sq !== undefined && sq.state !== "AWAITING_CONTROLLER") return fail("ALREADY_DECIDED", "A decision is already recorded for this squawk");
  if (item !== undefined && d.inopCount > operativeCount(item, state.deferrals.filter((x) => x.tail === d.tail && x.state === "OPEN"))) return fail("BAD_COUNT", "Not enough operative units remain");
  d.state = "OPEN";
  d.confirmedBy = by;
  if (sq !== undefined) { sq.state = "DEFERRED"; sq.ata4 = item?.ata4 ?? null; }
  audit(state, now, by, `Confirmed proposed deferral ${d.itemId} for ${d.issueKey}`, d.tail);
  return { ok: true, value: d };
}

/** No approved-list item fits: treat as not deferrable. */
export function groundSquawk(state: State, issueKey: string, by: string, now: number): Res<Squawk> {
  const sq = state.squawks.find((s) => s.issueKey === issueKey);
  if (sq === undefined || sq.tail === null) return fail("NOT_A_SQUAWK", "This issue is not a squawk for a known plane");
  if (sq.state !== "AWAITING_CONTROLLER") return fail("ALREADY_DECIDED", "A decision is already recorded for this squawk");
  sq.state = "GROUNDED";
  audit(state, now, by, `Grounded: no approved-list item fits ${issueKey}`, sq.tail);
  return { ok: true, value: sq };
}

/** Sign-off after the fault is fixed. Closes the issue's deferrals or its grounding. */
export function signOff(state: State, issueKey: string, name: string, now: number): Res<{ closed: number }> {
  const text = name.trim().slice(0, 80);
  if (text.length < 2) return fail("NAME_REQUIRED", "Type your name to sign off");
  const sq = state.squawks.find((s) => s.issueKey === issueKey);
  if (sq === undefined) return fail("NOT_A_SQUAWK", "This issue is not a squawk");
  let closed = 0;
  for (const d of state.deferrals) if (d.issueKey === issueKey && d.state !== "CLOSED") { d.state = "CLOSED"; d.closedBy = text; d.signoffText = `Rectified, signed off by ${text}`; closed += 1; }
  if (sq.state === "GROUNDED" || sq.state === "DEFERRED") { sq.state = "CLOSED"; closed = Math.max(closed, 1); }
  if (closed === 0) return fail("NOTHING_OPEN", "Nothing open to sign off");
  audit(state, now, text, `Signed off ${issueKey}`, sq.tail ?? undefined);
  return { ok: true, value: { closed } };
}

/** Next-flight editor: set the local time of the next run (next occurrence). */
export function setNextFlight(state: State, tail: string, hhmm: string | null, night: boolean, ifr: boolean, by: string, now: number): Res<Aircraft> {
  const a = state.aircraft.find((x) => x.tail === tail);
  if (a === undefined) return fail("UNKNOWN_TAIL", "Unknown plane");
  if (hhmm === null || hhmm === "") { a.nextFlightAt = null; a.night = false; a.ifr = false; }
  else {
    const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm);
    const h = Number(m?.[1]);
    const mi = Number(m?.[2]);
    if (m === null || h > 23 || mi > 59) return fail("BAD_TIME", "Use a time like 06:00");
    a.nextFlightAt = nextLocalTime(now, h, mi, state.cfg.timezone);
    a.night = night;
    a.ifr = ifr;
  }
  audit(state, now, by, a.nextFlightAt === null ? "Cleared next flight" : `Next flight set to ${hhmm}${night ? " night" : ""}${ifr ? " IFR" : ""}`, tail);
  return { ok: true, value: a };
}

/** The outcome beat: the controller swaps runs between two planes. Nothing is overwritten; the target's own run goes to the other plane. */
export function moveFlight(state: State, from: string, to: string, by: string, now: number): Res<{ from: Aircraft; to: Aircraft; message: string; swapped: boolean }> {
  const a = state.aircraft.find((x) => x.tail === from);
  const b = state.aircraft.find((x) => x.tail === to);
  if (a === undefined || b === undefined || a === b) return fail("UNKNOWN_TAIL", "Pick two different planes");
  if (a.nextFlightAt === null) return fail("NO_FLIGHT", `${from} has no flight to move`);
  const run = { at: a.nextFlightAt, night: a.night, ifr: a.ifr };
  const other = { at: b.nextFlightAt, night: b.night, ifr: b.ifr };
  b.nextFlightAt = run.at; b.night = run.night; b.ifr = run.ifr;
  a.nextFlightAt = other.at; a.night = other.night; a.ifr = other.ifr;
  const label = flightLabel(run.at, state.cfg.timezone);
  const back = other.at === null ? "" : ` ${from} takes ${flightLabel(other.at, state.cfg.timezone)}.`;
  const green = tailStatus(state, to, now);
  const message = `${label} moved to ${to} (${green.ok ? green.value.status.toLowerCase() : "?"}).${back} The decision is yours.`;
  audit(state, now, by, `${label} moved from ${from} to ${to}${other.at === null ? "" : `; ${to}'s ${flightLabel(other.at, state.cfg.timezone)} went to ${from}`}`, from);
  audit(state, now, by, `Received ${label} from ${from}`, to);
  return { ok: true, value: { from: a, to: b, message, swapped: other.at !== null } };
}

/** Candidates for the tail's squawk text plus a free-text search over the approved list (up to 15). */
export function searchMel(query: string): MelItem[] {
  const m = matchSquawk(query, MEL, null);
  const ids = m.candidates.map((c) => c.itemId);
  const q = query.toLowerCase();
  const extra = MEL.filter((i) => !ids.includes(i.id) && (i.title.toLowerCase().includes(q) || i.id.includes(q) || i.keywords.toLowerCase().includes(q)));
  return [...ids.map((id) => melById(id)).filter((x): x is MelItem => x !== undefined), ...extra].slice(0, 15);
}


/** Next local midnight helper kept for the roll-forward of flights that are in the past. */
export function rollForward(state: State, now: number): boolean {
  let changed = false;
  for (const a of state.aircraft) {
    if (a.nextFlightAt !== null && a.nextFlightAt < now) {
      const p = localParts(a.nextFlightAt, state.cfg.timezone);
      const day = addCivilDays(localParts(now, state.cfg.timezone), 0);
      let t = zonedToMs({ ...day, h: p.h, mi: p.mi, s: 0 }, state.cfg.timezone);
      if (t <= now) t = zonedToMs({ ...addCivilDays(day, 1), h: p.h, mi: p.mi, s: 0 }, state.cfg.timezone);
      a.nextFlightAt = t;
      changed = true;
    }
  }
  return changed;
}
