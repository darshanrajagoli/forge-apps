import { createQuota, forgeJira, systemClock } from "@forge-core/core-common";
import type { Clock, JiraClient, KvStore } from "@forge-core/core-common";
import { CoreError } from "@forge-core/core-common";
import { defineInput, verifyCitation } from "@forge-core/core-agentkit";
import { createRegistry, defineAction, exportHandlers, genManifest as generateManifest } from "@forge-core/core-agent";
import { forgeStateKv } from "./repo/kvs.js";
import { cleanText } from "./text.js";
import { loadState, updateState } from "./repo/store.js";
import { canEditIssue, readIssue } from "./repo/jira.js";
import { melById } from "./data/mel.js";
import { allStatuses, tailStatus, confirmDeferral, searchMel } from "./service.js";
import { fmtDayTime, parseDeparture } from "./engine/time.js";
import type { State, TailStatus } from "./engine/types.js";

const tailProp = { type: "string", title: "Tail number", description: "Aircraft tail number such as N208QX.", required: true, maxLength: 10, trim: true } as const;
const issueProp = { type: "string", title: "Issue key", description: "Jira issue key of the squawk, such as OPS-12.", required: true, maxLength: 40, trim: true, pattern: "^[A-Z][A-Z0-9_]+-\\d+$" } as const;

async function need(kv: KvStore): Promise<State> {
  const s = await loadState(kv);
  if (s === undefined) throw new CoreError({ code: "NOT_SEEDED", message: "Demo data is not seeded yet.", hint: "Open the Fleet board and press Seed demo data." });
  return s;
}

/** One sentence the agent can quote verbatim. Built here so no language model does arithmetic. */
export function answerSentence(s: TailStatus, tz = "America/Chicago"): string {
  const when = s.nextFlightAt === null ? "" : ` (${fmtDayTime(s.nextFlightAt, tz)} operator time)`;
  const base = `${s.tail} for ${s.flightLabel}${s.night ? " (night)" : ""}${when}: ${s.status === "RED" ? "NOT RELEASED" : s.status === "AMBER" ? "can fly with deferrals" : "can fly, no open deferrals"}.`;
  const why = s.reasons.map((r) => r.text).join("; ");
  const defs = s.deferrals.filter((d) => !d.proposed).map((d) => `${d.itemId} ${d.title} (${d.issueKey}) until ${d.expiresLabel}`).join("; ");
  const limits = s.limits.map((l) => l.text).join("; ");
  return [base, why === "" ? "" : `Reason: ${why}.`, limits === "" ? "" : `Limits: ${limits}.`, defs === "" ? "" : `Open deferrals: ${defs}.`, "Decision support only; the certificated person decides."].filter(Boolean).join(" ");
}

const statusOut = (s: TailStatus, tz: string) => ({ tail: s.tail, status: s.status, headline: s.headline, nextFlight: s.flightLabel, night: s.night, ifr: s.ifr, reasons: s.reasons, notes: s.notes, deferrals: s.deferrals.map((d) => ({ id: d.id, issueKey: d.issueKey, itemId: d.itemId, title: d.title, expires: d.expiresLabel, pending: d.proposed })), answer: answerSentence(s, tz) });

const registry = createRegistry([
  defineAction({ key: "plane-status", name: "Aircraft status", description: "Get the release status of one plane: green, amber or red, open deferrals and its next flight. Use for any question about a plane's state.", verb: "GET", identity: "user",
    input: defineInput<{ tail: string }>({ tail: tailProp }),
    handler: async ({ input, kv, clock }) => { const st0 = await need(kv); const r = tailStatus(st0, input.tail, clock.now().getTime()); if (!r.ok) throw new CoreError(r.code, r.message); return statusOut(r.value, st0.cfg.timezone); } }),
  defineAction({ key: "fleet-status", name: "Fleet status", description: "List every plane with its green, amber or red status, headline and next flight. Use for 'which planes are available?' or 'is there another aircraft that can take the run?'.", verb: "GET", identity: "user",
    input: defineInput<{ greenOnly?: boolean }>({ greenOnly: { type: "boolean", title: "Green only", description: "Set true to list only planes with no open deferrals." } }),
    handler: async ({ input, kv, clock }) => {
      const st = await need(kv);
      const list = allStatuses(st, clock.now().getTime()).filter((x) => input.greenOnly !== true || x.status === "GREEN");
      return list.map((x) => ({ tail: x.tail, status: x.status, headline: x.headline, nextFlight: x.flightLabel, night: x.night, limits: x.limits.map((l) => l.text) }));
    } }),
  defineAction({ key: "can-dispatch", name: "Can it fly", description: "Run the deterministic release check for a plane's scheduled next run. Use for every 'can it fly' question, such as the 6 a.m. run, and quote the answer field verbatim. Normally call with the tail only.", verb: "GET", identity: "user",
    input: defineInput<{ tail: string; departureIso?: string; night?: boolean; ifr?: boolean; icing?: boolean }>({ tail: tailProp,
      departureIso: { type: "string", title: "Departure time", description: "Leave empty to use the plane's scheduled run. Only set to test a different time; bare values are operator local time.", maxLength: 40, trim: true },
      night: { type: "boolean", title: "Night", description: "Leave empty. The scheduled run already knows if it is a night flight; never infer night from a clock time." }, ifr: { type: "boolean", title: "IFR", description: "Leave empty unless the controller explicitly asks for an IFR check." }, icing: { type: "boolean", title: "Icing", description: "Leave empty unless the controller explicitly asks for an icing check." } }),
    handler: async ({ input, kv, clock }) => {
      const st = await need(kv);
      const dep = input.departureIso === undefined ? undefined : parseDeparture(input.departureIso, st.cfg.timezone);
      if (dep === null) throw new CoreError("BAD_DEPARTURE", "departureIso must look like 2026-12-10T06:00 (operator local time) or carry Z or an offset");
      const flight = { ...(dep === undefined ? {} : { departureAt: dep }), ...(input.night === undefined ? {} : { night: input.night }), ...(input.ifr === undefined ? {} : { ifr: input.ifr }), ...(input.icing === undefined ? {} : { icing: input.icing }) };
      const r = tailStatus(st, input.tail, clock.now().getTime(), flight);
      if (!r.ok) throw new CoreError(r.code, r.message);
      return statusOut(r.value, st.cfg.timezone);
    } }),
  defineAction({ key: "expiries", name: "Deferrals expiring soon", description: "List open deferrals whose deadline falls within the next N hours (default 72).", verb: "GET", identity: "user",
    input: defineInput<{ withinHours?: number }>({ withinHours: { type: "integer", title: "Within hours", description: "Look-ahead window in hours, 1 to 720.", min: 1, max: 720 } }),
    handler: async ({ input, kv, clock }) => {
      const s = await need(kv); const t = clock.now().getTime(); const limit = t + (input.withinHours ?? 72) * 3_600_000;
      return s.deferrals.filter((d) => d.state === "OPEN" && d.expiresAt <= limit).sort((a, b) => a.expiresAt - b.expiresAt).map((d) => ({ tail: d.tail, itemId: d.itemId, title: melById(d.itemId)?.title ?? d.itemId, issueKey: d.issueKey, expires: fmtDayTime(d.expiresAt, s.cfg.timezone), expired: d.expiresAt < t }));
    } }),
  defineAction({ key: "explain-defer", name: "Explain a deferral", description: "Explain one deferral: category, repair interval, deadline arithmetic and the approved-list conditions.", verb: "GET", identity: "user",
    input: defineInput<{ tail: string; itemId: string }>({ tail: tailProp, itemId: { type: "string", title: "Item id", description: "Approved-list item id such as 33-01.", required: true, maxLength: 12, trim: true } }),
    handler: async ({ input, kv }) => {
      const s = await need(kv); const d = s.deferrals.find((x) => x.tail === input.tail.toUpperCase() && x.itemId === input.itemId && x.state !== "CLOSED"); const item = melById(input.itemId);
      if (d === undefined || item === undefined) throw new CoreError("NOT_FOUND", "No open deferral for that plane and item.");
      return { itemId: item.id, title: item.title, category: d.category, found: fmtDayTime(d.discoveredAt, s.cfg.timezone), expires: fmtDayTime(d.expiresAt, s.cfg.timezone), rule: "Day of discovery does not count; deadline is 23:59 operator-local on the last day.", conditions: item.oProc, installed: item.installed, inoperative: d.inopCount, issueKey: d.issueKey };
    } }),
  defineAction({ key: "mel-candidates", name: "Get approved-list candidates", description: "Get the squawk text and up to 15 approved-list items that might match it, to choose from.", verb: "GET", identity: "user",
    input: defineInput<{ issueKey: string; query?: string }>({ issueKey: issueProp, query: { type: "string", title: "Query", description: "Optional extra words to widen the search.", maxLength: 80, trim: true } }),
    handler: async ({ input, kv, jira, clock }) => {
      const s = await need(kv); const sq = s.squawks.find((x) => x.issueKey === input.issueKey);
      if (sq !== undefined && (await readIssue(jira, input.issueKey, clock.now().getTime())) === null) throw new CoreError("NOT_FOUND_OR_FORBIDDEN", "Issue not found or access denied.");
      if (sq === undefined) throw new CoreError("NOT_A_SQUAWK", "That issue is not a known squawk. Open it in the Squawk Dispatch panel first.");
      const ids = [...sq.candidates.map((c) => c.itemId), ...searchMel(input.query ?? sq.text).map((i) => i.id)];
      return { issueKey: sq.issueKey, tail: sq.tail, squawkText: sq.text, items: [...new Set(ids)].slice(0, 15).map((id) => { const i = melById(id); return i === undefined ? null : { itemId: i.id, title: i.title, category: i.category, keywords: i.keywords, text: `${i.title}. ${i.remarks}` }; }).filter(Boolean) };
    } }),
  defineAction({ key: "propose-match", name: "Propose approved-list match", description: "Store up to 3 ranked approved-list candidates for a squawk. JSON: {\"candidates\":[{\"itemId\":\"33-01\",\"quote\":\"Landing lights\",\"why\":\"short reason\"}],\"notDeferrable\":false,\"reason\":\"\"}. Defers nothing; a person decides.", verb: "UPDATE", identity: "user",
    input: defineInput<{ issueKey: string; proposalJson: string }>({ issueKey: issueProp, proposalJson: { type: "string", title: "Proposal JSON", description: "JSON with candidates (itemId, quote copied verbatim from the item title, why), notDeferrable and reason.", required: true, maxLength: 2000 } }),
    handler: async ({ input, kv, clock, jira }) => proposeMatchImpl(input.issueKey, input.proposalJson, kv, clock, jira) }),
  defineAction({ key: "draft-deferral", name: "Draft a deferral", description: "Draft a PROPOSED deferral for a squawk and approved-list item. It changes nothing on the board until a person confirms it in the Squawk Dispatch panel. Confirm tail, item and count with the controller first.", verb: "CREATE", identity: "user",
    input: defineInput<{ issueKey: string; itemId: string; inopCount?: number; note?: string }>({ issueKey: issueProp, itemId: { type: "string", title: "Item id", description: "Approved-list item id such as 33-01.", required: true, maxLength: 12, trim: true }, inopCount: { type: "integer", title: "Inoperative count", description: "How many units are inoperative (default 1).", min: 1, max: 6 }, note: { type: "string", title: "Note", description: "Optional position note such as left or right.", maxLength: 40, trim: true } }),
    handler: async ({ input, kv, clock, jira }) => draftDeferralImpl(input, kv, clock, jira) }),
]);

const clean = cleanText;

/** Validate a Rovo proposal server-side: item in list, verbatim quote, caller permission, daily quota. Writes only the suggestion. */
export async function proposeMatchImpl(issueKey: string, raw: string, kv: KvStore, clock: Clock, jira: JiraClient): Promise<{ stored: number }> {
  const s = await need(kv);
  const sq = s.squawks.find((x) => x.issueKey === issueKey);
  if (sq === undefined || sq.state !== "AWAITING_CONTROLLER") throw new CoreError("NOT_OPEN", "This squawk is not waiting for a controller.");
  if (!(await canEditIssue(jira, issueKey))) throw new CoreError("FORBIDDEN", "You need permission to edit this issue.");
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { throw new CoreError("BAD_JSON", "proposalJson is not valid JSON."); }
  const p = (parsed && typeof parsed === "object" ? parsed : {}) as { candidates?: unknown; notDeferrable?: unknown; reason?: unknown };
  const list = Array.isArray(p.candidates) ? p.candidates : [];
  if (list.length > 3) throw new CoreError("TOO_MANY", "At most 3 candidates.");
  const seen = new Set<string>();
  const out: { itemId: string; quote: string; why: string }[] = [];
  for (const c of list as Record<string, unknown>[]) {
    const itemId = typeof c.itemId === "string" ? c.itemId : "";
    const quote = typeof c.quote === "string" ? c.quote : "";
    const item = melById(itemId);
    if (item === undefined || seen.has(itemId)) throw new CoreError("NOT_IN_LIST", `Item ${itemId} is not on the approved list (or repeated).`);
    if (quote.length < 8 || quote.length > 120) throw new CoreError("BAD_QUOTE", "quote must be 8 to 120 characters.");
    const ok = verifyCitation({ key: itemId, quote }, [{ key: itemId, source: "mel", text: `${item.title} ${item.remarks} ${item.keywords}` }], 8);
    if (!ok.ok) throw new CoreError("QUOTE_NOT_FOUND", `quote is not verbatim from item ${itemId}.`);
    seen.add(itemId);
    out.push({ itemId, quote, why: clean(typeof c.why === "string" ? c.why : "", 200) });
  }
  const notDeferrable = p.notDeferrable === true;
  const reason = clean(typeof p.reason === "string" ? p.reason : "", 200);
  if ((out.length === 0 || notDeferrable) && reason === "") throw new CoreError("REASON_REQUIRED", "reason is required when there are no candidates or notDeferrable is true.");
  const q = await createQuota(kv, clock).take(`proposeMatch:${issueKey}`, { perDay: 5 });
  if (!q.ok) throw q.error;
  await updateState(kv, (fresh) => {
    const row = fresh.squawks.find((x) => x.issueKey === issueKey);
    if (row === undefined || row.state !== "AWAITING_CONTROLLER") throw new CoreError("NOT_OPEN", "This squawk is not waiting for a controller.");
    row.agent = { candidates: out, notDeferrable, reason };
  });
  return { stored: out.length };
}

/** Writes a PROPOSED deferral only. Status never changes until a person confirms. */
export async function draftDeferralImpl(i: { issueKey: string; itemId: string; inopCount?: number; note?: string }, kv: KvStore, clock: Clock, jira: JiraClient): Promise<{ deferralId: number; state: string; next: string }> {
  await need(kv);
  if (!(await canEditIssue(jira, i.issueKey))) throw new CoreError("FORBIDDEN", "You need permission to edit this issue.");
  const done = await updateState(kv, (s) => {
    const r = confirmDeferral(s, { issueKey: i.issueKey, itemId: i.itemId, inopCount: i.inopCount ?? 1, positionNote: i.note ?? "", by: "Rovo draft", now: clock.now().getTime(), proposed: true });
    if (!r.ok) throw new CoreError(r.code, r.message);
    return r.value.id;
  });
  if (!done.seeded) throw new CoreError("NOT_SEEDED", "Demo data is not seeded yet.");
  return { deferralId: done.value, state: "PROPOSED", next: "A person must confirm it in the Squawk Dispatch panel on the issue." };
}

const handlers = exportHandlers(registry, { jira: (identity) => forgeJira(identity), kv: forgeStateKv(), clock: systemClock });
/** Forge adds platform keys (context, orgId, ...) to the payload; keep only what each action declares. */
export function declaredOnly(key: string, payload: unknown): unknown {
  const schema = registry.byKey.get(key)?.input.schema ?? {};
  const src = (payload && typeof payload === "object" && !Array.isArray(payload) ? payload : {}) as Record<string, unknown>;
  return Object.fromEntries(Object.entries(src).filter(([k]) => Object.hasOwn(schema, k)));
}

/** The platform may hand context inside the payload or as the second argument; use both, the second wins. */
export function contextOf(payload: unknown, second: unknown): unknown {
  const inner = payload && typeof payload === "object" ? (payload as Record<string, unknown>).context : undefined;
  const a = inner && typeof inner === "object" ? inner as Record<string, unknown> : {};
  const b = second && typeof second === "object" ? second as Record<string, unknown> : {};
  return { ...a, ...b };
}

const run = (name: string, key: string) => (payload: unknown, context: unknown) => handlers[name]?.({ payload: declaredOnly(key, payload), context: contextOf(payload, context) });
export const planeStatus = run("planeStatus", "plane-status");
export const fleetStatus = run("fleetStatus", "fleet-status");
export const canDispatch = run("canDispatch", "can-dispatch");
export const expiries = run("expiries", "expiries");
export const explainDefer = run("explainDefer", "explain-defer");
export const melCandidates = run("melCandidates", "mel-candidates");
export const proposeMatch = run("proposeMatch", "propose-match");
export const draftDeferral = run("draftDeferral", "draft-deferral");

export const AGENT_PROMPT = [
  "You are the Maintenance Controller assistant for a small cargo airline. You support the controller; the certificated person decides.",
  "1. For any question about whether a plane can fly, call can-dispatch (or plane-status); for which planes are available, call fleet-status. Never compute deadlines or release answers yourself. Quote the answer field and the item ids verbatim.",
  "2. To match a squawk, call mel-candidates, choose up to 3 items whose text really fits, then call propose-match with a quote copied verbatim from the item title. If nothing fits, say so and set notDeferrable. Never claim a squawk is deferrable.",
  "3. Call draft-deferral only after the controller confirms the item, count and tail in chat. Say a person must confirm it in the Squawk Dispatch panel.",
  "4. If a tool errors, show the error plainly. Do not guess. Data is fictional sample data, not for operational use. Keep answers under 120 words.",
].join("\n");

/** Generated manifest part: functions, actions and the Rovo agent. */
export function genManifest(): string {
  return AGENT_DESC(generateManifest(registry, {
    functions: [{ key: "resolver", handler: "resolver.handler" }, { key: "on-issue", handler: "trigger.onIssue" }, { key: "close-gate", handler: "gate.handler" }],
    agent: { key: "maintenance-controller", name: "Maintenance Controller", prompt: AGENT_PROMPT, conversationStarters: ["Can N208QX fly the 6 a.m. run?", "Which deferrals expire in the next 24 hours?", "Explain the N214QX strobe deferral."], actions: registry.actions.map((a) => a.key) },
    mcp: { key: "squawk-mcp", name: "Squawk to Dispatch", tools: ["plane-status", "fleet-status", "can-dispatch", "expiries", "explain-defer", "mel-candidates"] },
  }));
}

const PURPOSE = "Answers 'can this plane fly the 6 a.m. run?' by quoting the app's deterministic release check. It drafts and explains; the certificated person decides.";
const AGENT_DESC = (yaml: string): string => yaml.replace('      description: "Maintenance Controller"', `      description: ${JSON.stringify(PURPOSE)}`);


