import { refresh, sweep as sweepAll } from "./app/guard.js";
import { loadConfig } from "./app/live.js";
import { forgeDeps } from "./app/platform.js";

interface IssueEvent { issue?: { key?: string } }

/** Any edit or transition on a tracked request re-checks it against what the approver saw. */
export const onIssueUpdated = async (event: IssueEvent): Promise<void> => {
  const deps = forgeDeps();
  const cfg = await loadConfig(deps);
  const key = event.issue?.key;
  if (cfg === undefined || key === undefined || !key.startsWith(`${cfg.projectKey}-`)) return;
  await refresh(deps, cfg, key);
};

/** Attachment changes fire the same check. */
export const onAttachment = async (event: IssueEvent): Promise<void> => onIssueUpdated(event);

/** The 5-minute backstop: re-check every request in Ready to pay (bounded to 50). Idle runs cost one config read. */
export const sweep = async (): Promise<void> => {
  const deps = forgeDeps();
  const cfg = await loadConfig(deps);
  if (cfg === undefined) return;
  await sweepAll(deps, cfg);
};
