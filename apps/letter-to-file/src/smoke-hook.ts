import { forgeJira, forgeKv, systemClock } from "./core.js";
import { loadAssessment, recomputeGate, refreshEpic, assessEpic, outcomeFor } from "./assess/service.js";
import { runSeed } from "./seed/seeder.js";
import { attachValidator } from "./seed/infra.js";
import { devInvoke } from "./resolvers/index.js";
import { resetLoop } from "./seed/reset.js";
import { asApp, assumeTrustedRoute, getAppContext } from "@forge/api";

interface HookRequest { method?: string; body?: string; queryParameters?: Record<string, string[]> }
interface HookResponse { statusCode: number; headers: Record<string, string[]>; body: string }

const reply = (statusCode: number, value: unknown): HookResponse => ({ statusCode, headers: { "Content-Type": ["application/json"] }, body: JSON.stringify(value, null, 2) });
const allowed = /^\/rest\/(api\/3|agile\/1\.0)\//;

/** Development-only console (dev overlay only, never in judge or marketplace builds): runs Jira REST as the app for testing and seeding. */
export async function run(req?: HookRequest): Promise<HookResponse> {
  const op = req?.queryParameters?.op?.[0] ?? "context";
  if (op === "context") return reply(200, getAppContext());
  if (op === "rest") {
    const input = JSON.parse(req?.body ?? "{}") as { method?: string; path?: string; body?: unknown };
    if (typeof input.path !== "string" || !allowed.test(input.path)) return reply(400, { error: "path not allowed" });
    const response = await asApp().requestJira(assumeTrustedRoute(input.path), {
      method: input.method ?? "GET",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      ...(input.body === undefined ? {} : { body: JSON.stringify(input.body) }),
    });
    const text = await response.text();
    return reply(200, { status: response.status, body: text.length > 60000 ? `${text.slice(0, 60000)}...` : text });
  }
  const ctx = { jira: await forgeJira("app"), kv: forgeKv(), clock: systemClock };
  const key = req?.queryParameters?.key?.[0] ?? "";
  if (op === "seed") return reply(200, await runSeed(ctx.jira, ctx.kv, ctx.clock, 20000, (await ctx.jira.get<{ accountId: string }>("/rest/api/3/myself")).accountId));
  if (op === "call") { const i = JSON.parse(req?.body ?? "{}") as { name: string; payload?: Record<string, unknown>; accountId: string }; return reply(200, await devInvoke(i.name, i.payload ?? {}, i.accountId)); }
  if (op === "attach") return reply(200, { changed: await attachValidator(ctx.jira) });
  if (op === "resetloop") return reply(200, await resetLoop(ctx));
  if (op === "ledger") return reply(200, await ctx.kv.get("seed:ledger"));
  if (op === "refresh") return reply(200, await refreshEpic(ctx, key));
  if (op === "assess") { const a = await assessEpic(ctx, key, "smoke"); return reply(200, { rev: a.rev, outcome: outcomeFor(a).outcome }); }
  if (op === "gate") return reply(200, await recomputeGate(ctx, req?.queryParameters?.version?.[0] ?? "4.2"));
  if (op === "show") { const a = await loadAssessment(ctx, key); return reply(200, a === undefined ? null : { rev: a.rev, status: a.status, stale: a.evidenceHash !== a.currentHash, outcome: outcomeFor(a).outcome, version: a.version }); }
  return reply(404, { error: "unknown op" });
}
