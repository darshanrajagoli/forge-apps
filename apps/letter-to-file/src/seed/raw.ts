import type { RawEpic, RawRisk } from "../evidence/pack.js";
import { fxEpics, fxRisks, fxStories, judgeEditSummary } from "./fixtures.js";

/** Key used for a fixture issue; on a fresh site the keys equal these numbers. */
export const fxKey = (id: number, prefix = "GLUCO"): string => `${prefix}-${id}`;

/** Raw epic data from the fixtures, as Jira would return it (used by golden tests and offline checks). */
export function rawFromFixtures(epicId: number, o: { changeDate: string; judgeEdit?: boolean }): RawEpic {
  const epic = fxEpics.find((e) => e.id === epicId);
  if (epic === undefined) throw new Error(`Unknown fixture epic ${epicId}`);
  const stories = fxStories.filter((s) => s.epic === epicId);
  const risks: RawRisk[] = [];
  for (const risk of fxRisks) {
    const linkedFrom = stories.filter((s) => s.risks.includes(risk.id)).map((s) => fxKey(s.id));
    if (linkedFrom.length === 0) continue;
    risks.push({
      key: fxKey(risk.id), summary: risk.summary, description: risk.description, labels: risk.labels,
      severity: risk.changedTo ?? risk.severity, linkedFrom,
      changes: risk.changedTo === undefined ? [] : [{ date: o.changeDate, from: risk.severity, to: risk.changedTo }],
    });
  }
  return {
    epic: { key: fxKey(epic.id), summary: o.judgeEdit === true ? judgeEditSummary : epic.summary, description: epic.description, labels: epic.labels },
    stories: stories.map((s) => ({ key: fxKey(s.id), summary: s.summary, description: "", labels: s.labels })),
    risks,
  };
}
