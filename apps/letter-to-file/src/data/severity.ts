/** Severity is carried by the Jira Priority field (SPEC section 8 fallback): Lowest..Highest = Negligible..Catastrophic. */
export const severityNames = ["Negligible", "Minor", "Moderate", "Serious", "Catastrophic"] as const;
export type Severity = (typeof severityNames)[number];
export const priorityBySeverity: Record<Severity, string> = { Negligible: "Lowest", Minor: "Low", Moderate: "Medium", Serious: "High", Catastrophic: "Highest" };
const severityByPriority: Record<string, Severity> = { Lowest: "Negligible", Low: "Minor", Medium: "Moderate", High: "Serious", Highest: "Catastrophic" };

/** Translate a Jira priority name to a severity name (unknown priorities map to Moderate). */
export function severityFromPriority(priority: string | undefined): Severity {
  return (priority !== undefined ? severityByPriority[priority] : undefined) ?? "Moderate";
}
/** True for Serious or worse. */
export function atLeastSerious(severity: Severity): boolean {
  return severityNames.indexOf(severity) >= severityNames.indexOf("Serious");
}
