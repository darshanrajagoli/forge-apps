import ResolverModule from "@forge/resolver";
import { CoreError, forgeJira, forgeKv, systemClock, type JiraClient } from "../core.js";
import { acceptAll, acceptNode, assessEpic, attestSV, epicsOfVersion, loadAssessment, overrideNode, PROJECT_KEY, recomputeGate, recordAcceptance, refreshEpic, type Ctx } from "../assess/service.js";
import { cardOf, detailOf } from "../assess/view.js";
import { mapLimit } from "../jira/api.js";
import { postLetter } from "../assess/letter.js";
import { shipRelease } from "../assess/ship.js";
import { resetLoop } from "../seed/reset.js";
import { LEDGER_KEY, runSeed, stepNames, type Ledger } from "../seed/seeder.js";

interface Req { payload: Record<string, unknown>; context: { accountId?: string } }
const kv = forgeKv();
const str = (v: unknown): string => (typeof v === "string" ? v : "");

async function ctxFor(): Promise<Ctx> { return { jira: await forgeJira("app"), kv, clock: systemClock }; }

async function whoAmI(ctx: Ctx, accountId: string): Promise<{ name: string; approver: boolean }> {
  const user = await ctx.jira.get<{ displayName: string }>("/rest/api/3/user", { query: { accountId } }).catch(() => ({ displayName: "A person" }));
  let installer = await kv.get<string>("cfg:installer");
  if (installer === undefined) { installer = accountId; await kv.set("cfg:installer", installer); }
  let admin = false;
  try {
    const perms = await (await forgeJira("user")).get<{ permissions: { ADMINISTER?: { havePermission: boolean } } }>("/rest/api/3/mypermissions", { query: { permissions: "ADMINISTER" } });
    admin = perms.permissions.ADMINISTER?.havePermission === true;
  } catch { admin = false; }
  return { name: user.displayName, approver: installer === accountId || admin };
}

const fail = (e: unknown): { ok: false; code: string; message: string } => {
  if (e instanceof CoreError) return { ok: false, code: e.code, message: e.message };
  return { ok: false, code: "FAILED", message: e instanceof Error ? e.message : "Something went wrong. Try again." };
};

async function seeded(): Promise<boolean> { return (await kv.get<Ledger>(LEDGER_KEY))?.finished === true; }

async function refreshVersion(ctx: Ctx, version: string): Promise<void> {
  const epics = await epicsOfVersion(ctx, version);
  const changed = await mapLimit(epics, 3, (e) => refreshEpic(ctx, e.key));
  if (changed.some((c) => c.changed)) await recomputeGate(ctx, version);
}

async function releaseView(version: string, accountId: string): Promise<unknown> {
  const ctx = await ctxFor();
  const me = await whoAmI(ctx, accountId);
  if (!(await seeded())) { const L = await kv.get<Ledger>(LEDGER_KEY); return { ok: true, seeded: false, me, seed: { done: L?.done ?? [], total: stepNames.length } }; }
  await refreshVersion(ctx, version);
  const epics = await epicsOfVersion(ctx, version);
  const cards = await Promise.all(epics.map(async (e) => cardOf(e.key, e.summary, await loadAssessment(ctx, e.key))));
  const { gate, releaseKey } = await recomputeGate(ctx, version);
  const versions = (await ctx.jira.get<{ name: string }[]>(`/rest/api/3/project/${PROJECT_KEY}/versions`)).map((v) => v.name).filter((n) => n !== "4.1").sort();
  return { ok: true, seeded: true, me, version, versions, cards, gate, releaseKey, device: { name: "GlucoGuide Dose Advisor", kNumber: "KFICT-0001" } };
}

type Handler = (p: Record<string, unknown>, ctx: Ctx, who: { accountId: string; name: string; approver: boolean }) => Promise<unknown>;
const approverOnly = (fn: Handler): Handler => async (p, ctx, who) => {
  if (!who.approver) throw new CoreError({ code: "FORBIDDEN", message: "Only the regulatory lead (the installer or a site admin) can do this." });
  return fn(p, ctx, who);
};
const afterChange = async (ctx: Ctx, key: string): Promise<void> => {
  const a = await loadAssessment(ctx, key);
  const epics = a?.version;
  if (epics !== undefined) await recomputeGate(ctx, epics);
};

const handlers: Record<string, Handler> = {
  "epic.get": async (p, ctx, who) => {
    const key = str(p.key);
    let a = await loadAssessment(ctx, key);
    if (a !== undefined) { await refreshEpic(ctx, key); a = await loadAssessment(ctx, key); }
    const summary = (await ctx.jira.get<{ fields: { summary: string } }>(`/rest/api/3/issue/${key}`, { query: { fields: "summary" } })).fields.summary;
    return a === undefined ? { ok: true, none: true, key, summary } : { ok: true, detail: detailOf(a, summary, who.approver) };
  },
  "epic.reassess": async (p, ctx, who) => { const key = str(p.key); const a = await assessEpic(ctx, key, who.name); await recomputeGate(ctx, a.version ?? "4.2"); return { ok: true }; },
  "epic.accept": approverOnly(async (p, ctx, who) => { await acceptNode(ctx, str(p.key), str(p.node), who.name); return { ok: true }; }),
  "epic.acceptAll": approverOnly(async (p, ctx, who) => ({ ok: true, count: await acceptAll(ctx, str(p.key), who.name) })),
  "epic.override": approverOnly(async (p, ctx, who) => { await overrideNode(ctx, str(p.key), str(p.node), str(p.value) as "YES" | "NO", str(p.reason), who.name); return { ok: true }; }),
  "epic.attest": approverOnly(async (p, ctx, who) => { await attestSV(ctx, str(p.key), { ticked: Array.isArray(p.ticked) ? p.ticked.map(String) : [], ...(typeof p.cannot === "string" && p.cannot !== "" ? { cannot: p.cannot } : {}) }, who.name); return { ok: true }; }),
  "epic.record": approverOnly(async (p, ctx, who) => { const done = await recordAcceptance(ctx, str(p.key), who.name, str(p.clearanceRef));
    try { const sum = (await ctx.jira.get<{ fields: { summary: string } }>(`/rest/api/3/issue/${str(p.key)}`, { query: { fields: "summary" } })).fields.summary; await postLetter(ctx, done, sum); } catch { /* the decision stands; Ship retries nothing, the lead can press Record again */ }
    await afterChange(ctx, str(p.key)); return { ok: true }; }),
  "epic.move": approverOnly(async (p, ctx, who) => {
    const key = str(p.key); const to = str(p.version);
    const a = await loadAssessment(ctx, key); const from = a?.version;
    await ctx.jira.put(`/rest/api/3/issue/${key}`, { body: { fields: { fixVersions: [{ name: to }] } } });
    if (a !== undefined) { a.version = to; if (from !== undefined && from !== to) a.audit.push({ at: ctx.clock.now().toISOString(), by: who.name, event: `Moved from ${from} to ${to}` }); await kv.set(`a:${key}`, a); }
    if (from !== undefined) await recomputeGate(ctx, from);
    await recomputeGate(ctx, to);
    return { ok: true };
  }),
  "release.ship": async (p, ctx) => shipRelease(ctx, await forgeJira("user"), str(p.version)),
};

const resolver = new ResolverModule.default();
resolver.define("app.me", async (req) => { try { const ctx = await ctxFor(); return { ok: true, me: await whoAmI(ctx, str((req as unknown as Req).context.accountId)), seeded: await seeded() }; } catch (e) { return fail(e); } });
resolver.define("release.get", async (req) => { try { const r = req as unknown as Req; return await releaseView(str(r.payload.version) || "4.2", str(r.context.accountId)); } catch (e) { return fail(e); } });
resolver.define("seed.reset", async (req) => {
  try {
    const ctx = await ctxFor(); const who = await whoAmI(ctx, str((req as unknown as Req).context.accountId));
    if (!who.approver) throw new CoreError({ code: "FORBIDDEN", message: "Only the regulatory lead (the installer or a site admin) can reset the demo." });
    return await resetLoop(ctx);
  } catch (e) { return fail(e); }
});
resolver.define("seed.run", async (req) => {
  try {
    const ctx = await ctxFor(); await whoAmI(ctx, str((req as unknown as Req).context.accountId));
    const s = await runSeed(ctx.jira, kv, systemClock, 15000, str((req as unknown as Req).context.accountId));
    return { ...s, ok: !s.error, total: stepNames.length };
  } catch (e) { return fail(e); }
});
for (const [name, fn] of Object.entries(handlers)) {
  resolver.define(name, async (req) => {
    try {
      const r = req as unknown as Req; const ctx = await ctxFor(); const accountId = str(r.context.accountId);
      return await fn(r.payload ?? {}, ctx, { accountId, ...(await whoAmI(ctx, accountId)) });
    } catch (e) { return fail(e); }
  });
}
export const handler = resolver.getDefinitions();
export type { JiraClient };

/** Dev console entry: run a resolver as the given account without the UI. */
export async function devInvoke(name: string, payload: Record<string, unknown>, accountId: string): Promise<unknown> {
  if (name === "release.get") return releaseView(str(payload.version) || "4.2", accountId);
  const fn = handlers[name];
  if (fn === undefined) return { ok: false, message: "unknown resolver" };
  try { const ctx = await ctxFor(); return await fn(payload, ctx, { accountId, ...(await whoAmI(ctx, accountId)) }); } catch (e) { return fail(e); }
}
