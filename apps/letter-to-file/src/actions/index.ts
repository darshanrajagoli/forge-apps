import { forgeJira, forgeKv, systemClock } from "../core.js";
import { epicsOfVersion, liveEvidence, recomputeGate, PROJECT_KEY } from "../assess/service.js";
import { adfToTextSafe } from "./util.js";
import { search } from "../jira/api.js";
import { checkChange, explainDecision, listUnassessed, submitAssessment, type Deps } from "./logic.js";
import { parseInput, schemas } from "./schema.js";
import { CoreError, type InputValidator } from "../core.js";

type Result = { ok: true; data: unknown } | { ok: false; error: { code: string; message: string } };

async function deps(): Promise<Deps> {
  const user = await forgeJira("user");
  const app = await forgeJira("app");
  const kv = forgeKv();
  const uctx = { jira: user, kv, clock: systemClock };
  const actx = { jira: app, kv, clock: systemClock };
  return {
    kv, clock: systemClock, ctx: actx,
    async resolveEpic(key) {
      try {
        const r = await user.get<{ key: string; fields: { issuetype: { name: string }; parent?: { key: string } } }>(`/rest/api/3/issue/${encodeURIComponent(key)}`, { query: { fields: "issuetype,parent" } });
        const t = r.fields.issuetype.name;
        if (t === "Epic") return r.key;
        if (t === "Story") return r.fields.parent?.key;
        if (t === "Risk") { const links = await user.get<{ fields: { issuelinks: { inwardIssue?: { key: string }; outwardIssue?: { key: string } }[] } }>(`/rest/api/3/issue/${key}`, { query: { fields: "issuelinks" } }); const sk = links.fields.issuelinks.map((l) => l.inwardIssue?.key ?? l.outwardIssue?.key).find((k) => k !== undefined); if (sk === undefined) return undefined; const s = await user.get<{ fields: { parent?: { key: string } } }>(`/rest/api/3/issue/${sk}`, { query: { fields: "parent" } }); return s.fields.parent?.key; }
        return undefined;
      } catch { return undefined; }
    },
    live: (epicKey) => liveEvidence(uctx, epicKey),
    async epics(version) {
      if (version !== undefined) return epicsOfVersion(uctx, version);
      const issues = await search(user, `project = ${PROJECT_KEY} AND issuetype = Epic AND fixVersion = "4.2" ORDER BY key ASC`, ["summary"]);
      return issues.map((i) => ({ key: i.key, summary: adfToTextSafe((i.fields as { summary?: string }).summary) }));
    },
    async afterWrite(version) { if (version !== undefined) await recomputeGate(actx, version); },
  };
}

async function run<T>(name: keyof typeof schemas, payload: unknown, fn: (d: Deps, v: T) => Promise<unknown>): Promise<Result> {
  const parsed = parseInput(schemas[name] as unknown as InputValidator<T>, payload);
  if (!parsed.ok) return { ok: false, error: { code: "VALIDATION", message: parsed.message } };
  try { return { ok: true, data: await fn(await deps(), parsed.value) }; }
  catch (e) { return { ok: false, error: e instanceof CoreError ? { code: e.code, message: e.message } : { code: "FAILED", message: "The tool failed. Try again." } }; }
}

/** Tool: screen a change against FDA's questions using Jira evidence. */
export const check_change = (payload: unknown): Promise<Result> => run("check_change", payload, checkChange);
/** Tool: list changes that still need a decision. */
export const list_unassessed = (payload: unknown): Promise<Result> => run("list_unassessed", payload, listUnassessed);
/** Tool: explain a stored decision. */
export const explain_decision = (payload: unknown): Promise<Result> => run("explain_decision", payload, explainDecision);
/** Tool: submit a proposal with verified quotes; it never approves or attests. */
export const submit_assessment = (payload: unknown): Promise<Result> => run("submit_assessment", payload, submitAssessment);
