import ResolverModule from "@forge/resolver";
import { forgeJira, systemClock } from "@forge-core/core-common";
import type { JiraClient } from "@forge-core/core-common";
import { buildDemoState, DISCLAIMER } from "./seed/demo.js";
import { forgeStateKv } from "./repo/kvs.js";
import { cleanText } from "./text.js";
import { loadState, saveState, StoreConflict, updateState } from "./repo/store.js";
import { canEditIssue, hasPermission, readIssue } from "./repo/jira.js";
import { MEL } from "./data/mel.js";
import { allStatuses, confirmDeferral, finalisePending, groundSquawk, ingestSquawk, moveFlight, rollForward, setNextFlight, signOff, searchMel } from "./service.js";
import { boardView, itemCards, squawkView, tailView } from "./views.js";
import type { State } from "./engine/types.js";

const kv = forgeStateKv();
const inner = new ResolverModule.default();
/** Every resolver returns a plain failure instead of a stack trace. */
const resolver = {
  define(name: string, fn: (req: never) => unknown): void {
    inner.define(name, (async (req: never) => {
      try { return await fn(req); } catch (error) {
        if (error instanceof StoreConflict) return { ok: false, code: "BUSY", message: "Someone else just changed this plane. Please try again." };
        console.error(`resolver ${name} failed`, error instanceof Error ? error.message : "unknown");
        return { ok: false, code: "ERROR", message: "Something went wrong on our side. Please try again." };
      }
    }) as never);
  },
  getDefinitions: () => inner.getDefinitions(),
};
const now = (): number => systemClock.now().getTime();

interface Req { payload: Record<string, unknown>; context: { accountId?: string; extension?: { issue?: { key?: string } } } }
const str = (v: unknown, max = 200): string => (typeof v === "string" ? cleanText(v, max) : "");
const NOT_SEEDED = { ok: false as const, code: "NOT_SEEDED", message: "Seed the demo data first." };

async function withState<T>(fn: (state: State, t: number) => Promise<T> | T, save = true): Promise<T | typeof NOT_SEEDED> {
  if (!save) {
    const state = await loadState(kv);
    if (state === undefined) return NOT_SEEDED;
    const t = now();
    rollForward(state, t); // in memory only: a read never writes
    return fn(state, t);
  }
  const done = await updateState(kv, (state) => { const t = now(); rollForward(state, t); return fn(state, t); });
  return done.seeded ? done.value : NOT_SEEDED;
}

const user = (): Promise<JiraClient> => forgeJira("user");
const failure = (r: { code: string; message: string }): { ok: false; code: string; message: string } => ({ ok: false, code: r.code, message: r.message });

/** Resolve the issue key for panel calls: trusted context first, payload only as a fallback. */
function issueKeyOf(req: Req): string {
  return str(req.context.extension?.issue?.key ?? req.payload.issueKey, 40);
}

resolver.define("seed.status", async () => {
  const state = await loadState(kv);
  return { seeded: state !== undefined, disclaimer: DISCLAIMER, seededAt: state?.cfg.seededAt ?? null, planes: state?.aircraft.length ?? 0 };
});

resolver.define("seed.run", async () => {
  if ((await loadState(kv)) !== undefined && !(await hasPermission(await user(), "ADMINISTER"))) return { ok: false, code: "FORBIDDEN", message: "Only a Jira administrator can reset the demo data." };
  const t = now();
  const state = buildDemoState(t);
  await saveState(kv, state);
  const sts = allStatuses(state, t);
  const n = (k: string): number => sts.filter((x) => x.status === k).length;
  return { ok: true, planes: state.aircraft.length, items: MEL.length, squawks: state.squawks.length, deferrals: state.deferrals.length, greens: n("GREEN"), ambers: n("AMBER"), reds: n("RED") };
});

resolver.define("board.get", async () => {
  const out = await withState((s, t) => ({ ok: true as const, seeded: true, disclaimer: DISCLAIMER, ...boardView(s, t) }), false);
  return "code" in out ? { ok: true, seeded: false, disclaimer: DISCLAIMER } : out;
});

resolver.define("tail.get", async ({ payload }: Req) => withState((s, t) => {
  const v = tailView(s, str(payload.tail, 10).toUpperCase(), t);
  return v === null ? { ok: false as const, code: "UNKNOWN_TAIL", message: "Unknown plane" } : { ok: true as const, ...v };
}, false));

resolver.define("flight.set", async ({ payload }: Req) => !(await hasPermission(await user(), "EDIT_ISSUES")) ? { ok: false, code: "FORBIDDEN", message: "You need permission to edit issues to change flights." } : withState((s, t) => {
  const r = setNextFlight(s, str(payload.tail, 10).toUpperCase(), str(payload.time, 5) || null, payload.night === true, payload.ifr === true, str(payload.by, 60) || "controller", t);
  return r.ok ? { ok: true as const } : failure(r);
}));

resolver.define("flight.move", async ({ payload }: Req) => !(await hasPermission(await user(), "EDIT_ISSUES")) ? { ok: false, code: "FORBIDDEN", message: "You need permission to edit issues to change flights." } : withState((s, t) => {
  const r = moveFlight(s, str(payload.from, 10).toUpperCase(), str(payload.to, 10).toUpperCase(), str(payload.by, 60) || "controller", t);
  return r.ok ? { ok: true as const, message: r.value.message } : failure(r);
}));

resolver.define("squawk.get", async (req: Req) => {
  const key = issueKeyOf(req);
  const jira = await user();
  const t = now();
  const peek = await loadState(kv);
  if (peek === undefined) return NOT_SEEDED;
  // Jira reads happen once, outside the retried state change.
  const issue = await readIssue(jira, key, t);
  if (issue === null) return { ok: false as const, code: "NO_ISSUE", message: "Could not read this issue." };
  const tailHint = str(req.payload.tail, 10).toUpperCase();
  const done = await updateState(kv, (state) => {
    rollForward(state, t);
    const known = state.squawks.find((s) => s.issueKey === key);
    if (known === undefined) {
      const text = cleanText(`${issue.summary}. ${issue.description}`, 500);
      const row = ingestSquawk(state, key, text, issue.createdAt, tailHint || undefined);
      if (row.tail === null) { state.squawks = state.squawks.filter((s) => s.issueKey !== key); return { ok: true as const, notSquawk: true, fleet: state.aircraft.map((a) => a.tail), summary: issue.summary }; }
    } else if (known.state === "AWAITING_CONTROLLER" && tailHint !== "") {
      ingestSquawk(state, key, known.text, known.discoveredAt, tailHint);
    }
    const sq = state.squawks.find((s) => s.issueKey === key);
    return sq === undefined ? { ok: false as const, code: "NO_ISSUE", message: "Not a squawk." } : { ok: true as const, ...squawkView(state, sq, t) };
  });
  return done.seeded ? done.value : NOT_SEEDED;
});

async function guarded(req: Req, fn: (s: State, t: number, key: string, by: string) => { ok: true } | { ok: false; code: string; message: string }): Promise<unknown> {
  const key = issueKeyOf(req);
  const by = str(req.payload.by, 60);
  if (by.length < 2) return { ok: false, code: "NAME_REQUIRED", message: "Type your name first." };
  if (!(await canEditIssue(await user(), key))) return { ok: false, code: "FORBIDDEN", message: "You need permission to edit this issue." };
  return withState((s, t) => fn(s, t, key, by));
}

resolver.define("squawk.confirm", (req: Req) => guarded(req, (s, t, key, by) => {
  if (req.payload.certificated !== true) return { ok: false, code: "CONFIRM", message: "Tick the confirmation: a certificated person is responsible." };
  const r = confirmDeferral(s, { issueKey: key, itemId: str(req.payload.itemId, 12), inopCount: Number(req.payload.inopCount ?? 1), positionNote: str(req.payload.positionNote, 40), by, now: t });
  return r.ok ? { ok: true } : failure(r);
}));
resolver.define("squawk.finalise", (req: Req) => guarded(req, (s, t, _key, by) => {
  const r = finalisePending(s, Number(req.payload.deferralId), by, t);
  return r.ok ? { ok: true } : failure(r);
}));
resolver.define("squawk.ground", (req: Req) => guarded(req, (s, t, key, by) => {
  const r = groundSquawk(s, key, by, t);
  return r.ok ? { ok: true } : failure(r);
}));
resolver.define("squawk.signoff", (req: Req) => guarded(req, (s, t, key, by) => {
  const r = signOff(s, key, by, t);
  return r.ok ? { ok: true } : failure(r);
}));

resolver.define("mel.search", async (req: Req) => withState((s, t) => {
  const sq = s.squawks.find((x) => x.issueKey === issueKeyOf(req));
  if (sq === undefined) return { ok: false as const, code: "NOT_A_SQUAWK", message: "Not a squawk." };
  return { ok: true as const, items: itemCards(s, sq, searchMel(str(req.payload.query, 80)).map((i) => ({ itemId: i.id })), t) };
}, false));

export const handler = resolver.getDefinitions();
