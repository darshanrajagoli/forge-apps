import { chipFor, outcomeFor, type Assessment } from "./service.js";

/** Lines of the ship record: changes in the release at ship time with their decided outcome, and the ones moved out listed separately. */
export function shipRecordLines(version: string, epics: { key: string; summary: string }[], byKey: Map<string, Assessment | undefined>, movedOut: { key: string; to: string }[], letters: ReadonlySet<string> = new Set()): string[] {
  const lines: string[] = [];
  const movedKeys = new Set(movedOut.map((m) => m.key));
  for (const e of epics) {
    if (movedKeys.has(e.key)) continue;
    const a = byKey.get(e.key);
    const t = `${e.key} ${e.summary.replace(/[.\s]+$/, "")}`;
    if (a === undefined) { lines.push(`${t}: not checked`); continue; }
    if (a.version !== undefined && a.version !== version) continue;
    const chip = chipFor(a);
    if (chip === "approved") lines.push(`${t}: ${outcomeFor(a).label}, decided by ${a.approvedBy ?? "the regulatory lead"} (evidence ${a.evidenceHash.slice(0, 12)})${letters.has(e.key) ? ` (letter to file on ${e.key})` : ""}`);
    else lines.push(`${t}: not decided (${chip === "stale" ? "changed since checked" : "waiting for the regulatory lead"})`);
  }
  for (const m of movedOut) lines.push(`${m.key}: moved to ${m.to}`);
  return lines;
}
