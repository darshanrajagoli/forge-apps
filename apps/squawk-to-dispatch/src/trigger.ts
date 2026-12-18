import { systemClock } from "@forge-core/core-common";
import { forgeStateKv } from "./repo/kvs.js";
import { updateState } from "./repo/store.js";
import { ingestSquawk } from "./service.js";
import { detectTail } from "./match/matcher.js";

interface IssueEvent { issue?: { key?: string; fields?: { summary?: string; created?: string } } }

/** Ingest a new issue as a squawk when it names a known plane. Writes only our own storage, so it cannot loop. */
export async function onIssue(event: IssueEvent): Promise<void> {
  const key = event.issue?.key;
  const summary = event.issue?.fields?.summary ?? "";
  if (key === undefined) return;
  if (key.startsWith("SEED-")) return;
  const kv = forgeStateKv();
  await updateState(kv, (state) => {
    if (detectTail(summary, state.aircraft.map((a) => a.tail)) === null) return;
    const existing = state.squawks.find((s) => s.issueKey === key);
    if (existing !== undefined && existing.state !== "AWAITING_CONTROLLER") return;
    ingestSquawk(state, key, summary, systemClock.now().getTime());
  });
}
