import { checkBeforePaid } from "../app/guard.js";
import { loadConfig } from "../app/live.js";
import { forgeDeps } from "../app/platform.js";
import type { Deps } from "../app/platform.js";

interface ValidatorArgs { issue?: { key?: string; id?: string | number } }
export interface GateAnswer { result: boolean; errorMessage: string }
const UNREADABLE = "Signed As Seen could not check this approval. Try again in a moment.";

/** The check itself, with its dependencies passed in so it can be tested. Fails closed. */
export async function paidGate(deps: Deps, args: ValidatorArgs): Promise<GateAnswer> {
  try {
    let key = args.issue?.key;
    if (key === undefined && args.issue?.id !== undefined) {
      const found = await deps.http("app", "GET", `/rest/api/3/issue/${encodeURIComponent(String(args.issue.id))}?fields=summary`);
      key = found.ok ? String(found.data?.key ?? "") : undefined;
    }
    if (key === undefined || key === "") return { result: false, errorMessage: UNREADABLE };
    const cfg = await loadConfig(deps);
    if (cfg === undefined || !key.startsWith(`${cfg.projectKey}-`)) return { result: true, errorMessage: "" };
    const check = await checkBeforePaid(deps, cfg, key);
    return check.ok ? { result: true, errorMessage: "" } : { result: false, errorMessage: check.message };
  } catch {
    return { result: false, errorMessage: UNREADABLE };
  }
}

/** Workflow validator for the "Mark paid" step: refused when the approval no longer matches what the approver saw. KVS and a few reads only. */
export async function handler(args: ValidatorArgs): Promise<GateAnswer> {
  return paidGate(forgeDeps(), args);
}
