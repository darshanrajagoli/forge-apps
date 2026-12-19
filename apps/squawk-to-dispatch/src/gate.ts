import type { KvStore } from "@forge-core/core-common";
import { forgeStateKv } from "./repo/kvs.js";
import { loadState } from "./repo/store.js";
import { melById } from "./data/mel.js";
import { fmtDayTime } from "./engine/time.js";
import type { State } from "./engine/types.js";

interface ValidatorArgs { issue?: { key?: string; id?: string | number } }
export interface GateAnswer { result: boolean; errorMessage: string }
const PASS: GateAnswer = { result: true, errorMessage: "" };
const UNREADABLE = "Squawk to Dispatch could not check this squawk. Try again in a moment.";

/**
 * May this Jira issue be closed? Only a squawk that still carries an open deferral or a grounding is refused:
 * closing it in Jira would say "done" while the plane still flies on, or waits for, that repair.
 * Issues that are not squawks, and squawks still waiting for a decision, pass.
 */
export function closeCheck(state: State | undefined, key: string): GateAnswer {
  if (state === undefined) return PASS;
  const sq = state.squawks.find((s) => s.issueKey === key);
  if (sq === undefined || sq.state === "CLOSED" || sq.state === "AWAITING_CONTROLLER") return PASS;
  const tail = sq.tail ?? "This plane";
  const open = state.deferrals.filter((d) => d.issueKey === key && d.state !== "CLOSED");
  if (sq.state === "GROUNDED") return { result: false, errorMessage: `${tail} is grounded by ${key}. Sign off the repair in the Squawk Dispatch panel before closing this issue.` };
  const d = open.find((x) => x.state === "OPEN") ?? open[0];
  if (d === undefined) return { result: false, errorMessage: `${key} is deferred, not fixed. Sign off the repair in the Squawk Dispatch panel before closing this issue.` };
  const title = melById(d.itemId)?.title ?? d.itemId;
  const what = d.state === "PROPOSED" ? `has a deferral waiting for a controller (${d.itemId} ${title})` : `is deferred under ${d.itemId} ${title} until ${fmtDayTime(d.expiresAt, state.cfg.timezone)}`;
  return { result: false, errorMessage: `${tail} ${what}, not fixed. Sign off the repair in the Squawk Dispatch panel before closing ${key}.` };
}

/** The gate with storage passed in, so it can be tested. Reads our own storage only; never writes. */
export async function closeGate(kv: KvStore, args: ValidatorArgs): Promise<GateAnswer> {
  const key = args.issue?.key;
  if (key === undefined || key === "") return { result: false, errorMessage: UNREADABLE };
  try {
    return closeCheck(await loadState(kv), key);
  } catch {
    return { result: false, errorMessage: UNREADABLE };
  }
}

/** Workflow validator for the step that closes a squawk. */
export async function handler(args: ValidatorArgs): Promise<GateAnswer> {
  return closeGate(forgeStateKv(), args);
}
