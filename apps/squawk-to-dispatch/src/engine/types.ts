export type Category = "A" | "B" | "C" | "D";
export type Status = "GREEN" | "AMBER" | "RED";

export interface MelItem {
  id: string;
  ata4: string;
  title: string;
  installed: number;
  reqBase: number;
  reqNight: number;
  reqIfr: number;
  reqIcing: number;
  category: Category;
  aIntervalDays?: number;
  keywords: string;
  remarks: string;
  oProc: string;
  conflicts?: string[];
  restriction?: { when: "singlePilot" | "night" | "ifr"; blocks: boolean; text: string };
}

export interface Aircraft {
  tail: string;
  type: string;
  base: string;
  nextFlightAt: number | null;
  night: boolean;
  ifr: boolean;
  icing: boolean;
  singlePilot: boolean;
}

export type DeferralState = "PROPOSED" | "OPEN" | "CLOSED";
export interface Deferral {
  id: number;
  tail: string;
  itemId: string;
  issueKey: string;
  category: Category;
  inopCount: number;
  positionNote: string;
  discoveredAt: number;
  expiresAt: number;
  state: DeferralState;
  confirmedBy?: string;
  proposedBy?: string;
  closedBy?: string;
  signoffText?: string;
}

export type SquawkState = "AWAITING_CONTROLLER" | "DEFERRED" | "GROUNDED" | "CLOSED";
export interface Candidate { itemId: string; title: string; category: Category; score: number; quote: string; why: string; positionNote: string; inopCount: number }
export interface Squawk {
  issueKey: string;
  tail: string | null;
  text: string;
  discoveredAt: number;
  state: SquawkState;
  ata4: string | null;
  candidates: Candidate[];
  notDeferrable: boolean;
  agent?: { candidates: { itemId: string; quote: string; why: string }[]; notDeferrable: boolean; reason: string };
}

export interface AuditRow { at: number; by: string; text: string; tail?: string }
export interface Config { timezone: string; repeatThreshold: number; repeatWindowDays: number; dueSoonHours: number; seededAt: number }
export interface State { cfg: Config; aircraft: Aircraft[]; deferrals: Deferral[]; squawks: Squawk[]; audit: AuditRow[]; nextId: number }

export interface Reason { code: "REQUIRED_NOT_MET" | "EXPIRED" | "EXPIRES_BEFORE_DEPARTURE" | "CONFLICT" | "RESTRICTION_BLOCKS" | "GROUNDED_SQUAWK"; itemId: string; text: string }
export interface DeferralView {
  id: number; issueKey: string; itemId: string; title: string; category: Category; inopCount: number;
  expiresAt: number; expiresLabel: string; hoursLeft: number; dueSoon: boolean; proposed: boolean; positionNote: string;
}
export interface TailStatus {
  tail: string; status: Status; headline: string; flightLabel: string; nextFlightAt: number | null;
  night: boolean; ifr: boolean; reasons: Reason[]; notes: string[]; limits: { mode: "night" | "ifr" | "icing"; text: string }[]; deferrals: DeferralView[];
  repeat: { ata4: string; count: number }[]; computedAt: number;
}
