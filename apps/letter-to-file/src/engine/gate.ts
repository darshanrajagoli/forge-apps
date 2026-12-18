export type GateReason = "NO_ASSESSMENT" | "AWAITING_RA" | "STALE" | "NEEDS_510K";
export interface GateEpic {
  key: string;
  summary?: string;
  status?: "proposed" | "in_review" | "approved";
  stale: boolean;
  outcome?: "LETTER_TO_FILE" | "CYBERSECURITY_ONLY" | "WITHIN_PCCP" | "NEEDS_510K" | "INCOMPLETE";
  clearanceRef?: string;
  pendingAttestation?: boolean;
}
export interface GateResult { ok: boolean; message: string; blocking: { key: string; reason: GateReason }[] }

function cut(text: string, max: number): string {
  const t = text.trim().replace(/\.$/, "");
  if (t.length <= max) return t;
  const head = t.slice(0, Math.max(0, max - 1));
  const sp = head.lastIndexOf(" ");
  return `${(sp > 3 ? head.slice(0, sp) : head).trimEnd().replace(/[,;:]$/, "")}…`;
}

/** Plain-words block message naming the waiting changes, at most 280 characters (titles are shortened to fit). */
function blockMessage(version: string | undefined, general: GateEpic[], needs: GateEpic[]): string {
  for (const titleMax of [90, 60, 44, 30, 20, 12, 0]) {
    const list = (items: GateEpic[]): string => items.map((e) => (titleMax === 0 || e.summary === undefined ? e.key : `${e.key} ${cut(e.summary.split(/(?<=\.)\s/)[0] ?? e.summary, titleMax)}`)).join(", ");
    const parts: string[] = [];
    if (general.length > 0) parts.push(`${general.length} change${general.length === 1 ? " is" : "s are"} waiting for the regulatory lead: ${list(general)}.`);
    if (needs.length > 0) parts.push(`${needs.length} change${needs.length === 1 ? " needs" : "s need"} FDA review and no clearance number is recorded: ${list(needs)}.`);
    const message = `Letter to File: ${version === undefined ? "this release" : `release ${version}`} can't ship. ${parts.join(" ")} Open the Regulatory release view.`;
    if (message.length <= 280) return message;
  }
  return `Letter to File: ${version === undefined ? "this release" : `release ${version}`} can't ship. ${general.length + needs.length} changes are waiting for the regulatory lead. Open the Regulatory release view.`;
}

/** Evaluate release readiness using only fresh accepted decisions. */
export function computeGate(epics: GateEpic[], version?: string): GateResult {
  const blocking: GateResult["blocking"] = [];
  const byKey = new Map(epics.map((e) => [e.key, e]));
  for (const epic of [...epics].sort((left, right) => left.key.localeCompare(right.key))) {
    let reason: GateReason | undefined;
    if (epic.status === undefined) reason = "NO_ASSESSMENT";
    else if (epic.pendingAttestation) reason = "AWAITING_RA";
    else if (epic.stale) reason = "STALE";
    else if (epic.status !== "approved") reason = "AWAITING_RA";
    else if (epic.outcome === "NEEDS_510K" && !epic.clearanceRef?.trim()) reason = "NEEDS_510K";
    if (reason !== undefined) blocking.push({ key: epic.key, reason });
  }
  if (blocking.length === 0) return { ok: true, message: epics.length === 0 ? "Letter to File: no changes in this release." : "Letter to File: release gate satisfied.", blocking };
  const pick = (r: (x: GateReason) => boolean): GateEpic[] => blocking.filter((b) => r(b.reason)).map((b) => byKey.get(b.key) as GateEpic);
  return { ok: false, message: blockMessage(version, pick((r) => r !== "NEEDS_510K"), pick((r) => r === "NEEDS_510K")).slice(0, 280), blocking };
}
