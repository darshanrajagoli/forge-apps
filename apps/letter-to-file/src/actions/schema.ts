import { defineInput, validateInput, type InputValidator } from "../core.js";

export interface CheckChangeInput { issueKey: string; proposedChange?: string }
export interface ListInput { version?: string; projectKey?: string }
export interface ExplainInput { epicKey: string }
export interface SubmitInput { epicKey: string; evidenceHash: string; matchedModificationId?: string; changeSummary?: string; answersJson: string; confirmedByUser: boolean }

const key = "^[A-Z][A-Z0-9]{1,9}-\\d{1,7}$";
export const schemas = {
  check_change: defineInput<CheckChangeInput>({
    issueKey: { type: "string", title: "Issue key", description: "Key of a change, a story in it, or a risk linked to it.", required: true, pattern: key, maxLength: 20 },
    proposedChange: { type: "string", title: "Proposed change", description: "Optional what-if text. It is shown as a suggestion and never counts as evidence.", maxLength: 1000 },
  }),
  list_unassessed: defineInput<ListInput>({
    version: { type: "string", title: "Version", description: "Optional release version.", maxLength: 40 },
    projectKey: { type: "string", title: "Project key", description: "Optional Jira project key.", pattern: "^[A-Z][A-Z0-9]{1,9}$", maxLength: 10 },
  }),
  explain_decision: defineInput<ExplainInput>({ epicKey: { type: "string", title: "Change key", description: "Jira key of the change.", required: true, pattern: key, maxLength: 20 } }),
  submit_assessment: defineInput<SubmitInput>({
    epicKey: { type: "string", title: "Change key", description: "Jira key of the change.", required: true, pattern: key, maxLength: 20 },
    evidenceHash: { type: "string", title: "Evidence hash", description: "Hash returned by check_change for the evidence you used.", required: true, pattern: "^[0-9a-f]{64}$" },
    matchedModificationId: { type: "string", title: "Matched modification", description: "Optional id of the agreed change plan item this change belongs to.", pattern: "^M\\d{1,2}$" },
    changeSummary: { type: "string", title: "Change summary", description: "Optional concise summary.", maxLength: 400 },
    answersJson: { type: "string", title: "Answers JSON", description: "The proposed answers to FDA's questions as a JSON list of objects with exactly these fields: nodeId, answer (YES, NO or UNCLEAR), rationale, citations (list of objects with exactly key and quote). Example: [{\"nodeId\":\"Q1\",\"answer\":\"NO\",\"rationale\":\"Not security only.\",\"citations\":[{\"key\":\"GLUCO-26#summary\",\"quote\":\"retraining of the dosing model\"}]}]. check_change returns a ready example.", required: true, maxLength: 20000 },
    confirmedByUser: { type: "boolean", title: "Confirmed by user", description: "Set to true only after the person has seen these answers and said yes. Ask them first.", required: true },
  }),
};

/** Rovo and MCP callers add platform keys (context, orgId...) to the payload: keep only declared inputs, then validate. */
export function parseInput<T>(validator: InputValidator<T>, payload: unknown): { ok: true; value: T } | { ok: false; message: string } {
  const raw = payload !== null && typeof payload === "object" && !Array.isArray(payload) ? payload as Record<string, unknown> : {};
  const declared = Object.fromEntries(Object.entries(raw).filter(([k]) => k in validator.schema));
  const r = validateInput(validator, declared);
  return r.ok ? r : { ok: false, message: r.error.map((e) => e.message).join("; ") };
}
