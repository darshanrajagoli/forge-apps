import { chipFor, outcomeFor, type Assessment } from "./service.js";

/** Lines of the ship record: changes in the release at ship time with their decided outcome, and the ones moved out listed separately. */
export function shipRecordLines(version: string, epics: { key: string; summary: string }[], byKey: Map<string, Assessment | undefined>, movedOut: { key: string; to: string }[]): string[] {
  const lines: string[] = [];
  const movedKeys = new Set(movedOut.map((m) => m.key));
  for (const e of epics) {
    if (movedKeys.has(e.key)) continue;
    const a = byKey.get(e.key);
    if (a === undefined) { lines.push(`${e.key} ${e.summary}: not checked`); continue; }
    if (a.version !== undefined && a.version !== version) continue;
    const chip = chipFor(a);
    if (chip === "approved") lines.push(`${e.key} ${e.summary}: ${outcomeFor(a).label}, decided by ${a.approvedBy ?? "the regulatory lead"} (evidence ${a.evidenceHash.slice(0, 12)})`);
    else lines.push(`${e.key} ${e.summary}: not decided (${chip === "stale" ? "changed since checked" : "waiting for the regulatory lead"})`);
  }
  for (const m of movedOut) lines.push(`${m.key}: moved to ${m.to}`);
  return lines;
}
