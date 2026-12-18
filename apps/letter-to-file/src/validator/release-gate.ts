import { parseMs } from "../time.js";
import { forgeJira, systemClock, type JiraClient } from "../core.js";
import { getProperty, search } from "../jira/api.js";

interface ValidatorArgs { issue?: { key?: string; id?: string | number } }
interface StoredGate { ok?: boolean; message?: string; computedAt?: string }
const FALLBACK = "Letter to File: gate not computed yet. Open the Regulatory release view.";
export const CHANGED = "Letter to File: something changed since the last check. Open the Regulatory release view.";

/** True when any other issue in the project was updated after the gate was computed (fail closed). */
export async function changedSince(jira: JiraClient, releaseKey: string, computedAt: string, nowMs: number): Promise<boolean> {
  const at = parseMs(computedAt);
  if (!Number.isFinite(at)) return true;
  const minutes = Math.max(1, Math.ceil((nowMs - at) / 60000) + 1);
  const project = releaseKey.split("-")[0] ?? "";
  const issues = await search(jira, `project = ${project} AND key != ${releaseKey} AND updated >= -${minutes}m`, ["updated"], 50);
  return issues.some((i) => parseMs(String((i.fields as { updated?: string }).updated ?? "")) > at);
}

/** Workflow validator: the stored gate, re-checked with one search so a change made after the last check blocks the release. */
export async function handler(args: ValidatorArgs): Promise<{ result: boolean; errorMessage: string }> {
  const key = args.issue?.key ?? (args.issue?.id === undefined ? undefined : String(args.issue.id));
  if (key === undefined) return { result: false, errorMessage: FALLBACK };
  const jira = await forgeJira("app");
  const gate = await getProperty<StoredGate>(jira, key, "ltf.gate");
  if (gate === undefined) return { result: false, errorMessage: FALLBACK };
  if (gate.ok !== true) return { result: false, errorMessage: (gate.message ?? FALLBACK).slice(0, 280) };
  if (gate.message === "seed") return { result: true, errorMessage: "" };
  try {
    if (await changedSince(jira, key, gate.computedAt ?? "", systemClock.now().getTime())) return { result: false, errorMessage: CHANGED };
  } catch { return { result: false, errorMessage: CHANGED }; }
  return { result: true, errorMessage: "" };
}
