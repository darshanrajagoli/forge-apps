import type { Candidate, Deferral, Squawk, State, TailStatus } from "./engine/types.js";
import { melById } from "./data/mel.js";
import { intervalDays, computeExpiry } from "./engine/expiry.js";
import { placardDraft } from "./engine/placard.js";
import { fmtDay, fmtDayTime } from "./engine/time.js";
import { allStatuses, evalOptions, tailStatus } from "./service.js";
import { evaluateTail } from "./engine/dispatch.js";

export interface CandidateView extends Candidate { expiresLabel: string; oProc: string; installed: number; interval: number | null; preview: { status: "GREEN" | "AMBER" | "RED"; headline: string } | null }

function candidateViews(state: State, sq: Squawk, now: number, list: Candidate[] = sq.candidates): CandidateView[] {
  return list.flatMap((c) => {
    const item = melById(c.itemId);
    if (item === undefined) return [];
    const days = intervalDays(item);
    const aircraft = state.aircraft.find((a) => a.tail === sq.tail);
    let preview: CandidateView["preview"] = null;
    if (days !== null && aircraft !== undefined) {
      const open = state.deferrals.filter((d) => d.tail === aircraft.tail && d.state === "OPEN");
      const room = item.installed - open.filter((d) => d.itemId === item.id).reduce((n, d) => n + d.inopCount, 0);
      const hypo: Deferral = { id: -1, tail: aircraft.tail, itemId: item.id, issueKey: sq.issueKey, category: item.category, inopCount: Math.max(1, Math.min(c.inopCount, room)), positionNote: "", discoveredAt: sq.discoveredAt, expiresAt: computeExpiry(sq.discoveredAt, days, state.cfg.timezone), state: "OPEN" };
      const r = evaluateTail(now, aircraft, undefined, [...state.deferrals, hypo], state.squawks, evalOptions(state));
      preview = { status: r.status, headline: r.headline };
    }
    return [{ ...c, expiresLabel: days === null ? "enter interval" : `${fmtDay(computeExpiry(sq.discoveredAt, days, state.cfg.timezone), state.cfg.timezone)} 23:59`, oProc: item.oProc, installed: item.installed, interval: days, preview }];
  });
}

/** Turn arbitrary approved-list items (search results, Rovo suggestions) into the same card shape as the matcher's candidates. */
export function itemCards(state: State, sq: Squawk, picks: { itemId: string; quote?: string; why?: string }[], now: number): CandidateView[] {
  const list: Candidate[] = picks.flatMap((p) => {
    const item = melById(p.itemId);
    if (item === undefined) return [];
    return [{ itemId: item.id, title: item.title, category: item.category, score: 0, quote: p.quote ?? item.title, why: p.why ?? "", positionNote: sq.candidates[0]?.positionNote ?? "", inopCount: Math.min(sq.candidates[0]?.inopCount ?? 1, item.installed) }];
  });
  return candidateViews(state, sq, now, list);
}

export function boardView(state: State, now: number): { statuses: TailStatus[]; tz: string; now: number; greens: number; ambers: number; reds: number } {
  const statuses = allStatuses(state, now);
  const rank = { RED: 0, AMBER: 1, GREEN: 2 } as const;
  const sorted = [...statuses].sort((a, b) => rank[a.status] - rank[b.status] || a.tail.localeCompare(b.tail));
  return {
    statuses: sorted, tz: state.cfg.timezone, now,
    greens: statuses.filter((s) => s.status === "GREEN").length, ambers: statuses.filter((s) => s.status === "AMBER").length, reds: statuses.filter((s) => s.status === "RED").length,
  };
}

export function tailView(state: State, tail: string, now: number) {
  const st = tailStatus(state, tail, now);
  if (!st.ok) return null;
  const a = state.aircraft.find((x) => x.tail === tail);
  const all = allStatuses(state, now);
  return {
    status: st.value, aircraft: a,
    greens: all.filter((s) => s.status === "GREEN" && s.tail !== tail).map((s) => ({ tail: s.tail, flightLabel: s.flightLabel })),
    timeline: state.audit.filter((r) => r.tail === tail).slice(0, 8).map((r) => ({ when: fmtDayTime(r.at, state.cfg.timezone), by: r.by, text: r.text })),
    placards: state.deferrals.filter((d) => d.tail === tail && d.state === "OPEN").map((d) => {
      const item = melById(d.itemId);
      return { deferralId: d.id, issueKey: d.issueKey, text: item === undefined ? "" : placardDraft(item, d, state.cfg.timezone) };
    }),
  };
}

export function squawkView(state: State, sq: Squawk, now: number) {
  const st = sq.tail === null ? null : tailStatus(state, sq.tail, now);
  const own = state.deferrals.filter((d) => d.issueKey === sq.issueKey && d.state !== "CLOSED");
  return {
    issueKey: sq.issueKey, tail: sq.tail, text: sq.text, state: sq.state, notDeferrable: sq.notDeferrable,
    foundLabel: fmtDayTime(sq.discoveredAt, state.cfg.timezone), candidates: candidateViews(state, sq, now).filter((c, _i, all) => c.score >= (all[0]?.score ?? 0) * 0.5),
    agent: sq.agent === undefined ? null : { notDeferrable: sq.agent.notDeferrable, reason: sq.agent.reason, candidates: itemCards(state, sq, sq.agent.candidates, now) },
    tailStatus: st !== null && st.ok ? st.value : null,
    fleet: state.aircraft.map((a) => a.tail),
    deferrals: own.map((d) => {
      const item = melById(d.itemId);
      return { id: d.id, itemId: d.itemId, title: item?.title ?? d.itemId, category: d.category, inopCount: d.inopCount, state: d.state, expiresLabel: `${fmtDay(d.expiresAt, state.cfg.timezone)} 23:59`, placard: item === undefined ? "" : placardDraft(item, d, state.cfg.timezone) };
    }),
  };
}
