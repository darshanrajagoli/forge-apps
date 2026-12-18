import type { Severity } from "../data/severity.js";
import type { EvidenceItem } from "../engine/hash.js";

export interface RawIssue { key: string; summary: string; description: string; labels: string[] }
export interface RawChange { date: string; from: Severity; to: Severity }
export interface RawRisk extends RawIssue { severity: Severity; changes: RawChange[]; linkedFrom: string[] }
export interface RawEpic { epic: RawIssue; stories: RawIssue[]; risks: RawRisk[] }
export interface PackChange extends RawChange { itemKey: string }
export interface PackStructure {
  stories: { key: string; labels: string[] }[];
  risks: { key: string; severity: Severity; labels: string[]; linkedFrom: string[]; changes: PackChange[] }[];
}
export interface Pack { epicKey: string; items: EvidenceItem[]; structure: PackStructure }

/** Item key of the n-th severity change of a risk on one date. */
export function changeKey(risk: string, date: string, n: number): string {
  return `${risk}#changelog-severity-${date}${n > 0 ? `-${n + 1}` : ""}`;
}

const labelText = (labels: string[]): string => `Labels: ${labels.length === 0 ? "none" : labels.join(", ")}`;

function issueItems(issue: RawIssue, withLabels: boolean): EvidenceItem[] {
  const items: EvidenceItem[] = [{ key: `${issue.key}#summary`, text: issue.summary }];
  if (issue.description.trim() !== "") items.push({ key: `${issue.key}#description`, text: issue.description });
  if (withLabels) items.push({ key: `${issue.key}#labels`, text: labelText(issue.labels) });
  return items;
}

/** Build the evidence pack for one epic from raw issue data (pure; used live and by the golden tests). */
export function buildPack(raw: RawEpic): Pack {
  const items: EvidenceItem[] = [...issueItems(raw.epic, true)];
  const structure: PackStructure = { stories: [], risks: [] };
  for (const story of raw.stories) {
    items.push(...issueItems(story, true));
    structure.stories.push({ key: story.key, labels: [...story.labels].sort() });
  }
  for (const risk of raw.risks) {
    items.push(...issueItems(risk, true), { key: `${risk.key}#severity`, text: `Severity: ${risk.severity}` });
    const perDay = new Map<string, number>();
    const changes: PackChange[] = [];
    for (const change of [...risk.changes].sort((a, b) => a.date.localeCompare(b.date))) {
      const n = perDay.get(change.date) ?? 0;
      perDay.set(change.date, n + 1);
      const itemKey = changeKey(risk.key, change.date, n);
      changes.push({ ...change, itemKey });
      items.push({ key: itemKey, text: `Severity changed ${change.from} -> ${change.to}` });
    }
    structure.risks.push({ key: risk.key, severity: risk.severity, labels: [...risk.labels].sort(), linkedFrom: [...risk.linkedFrom].sort(), changes });
  }
  return { epicKey: raw.epic.key, items, structure };
}
