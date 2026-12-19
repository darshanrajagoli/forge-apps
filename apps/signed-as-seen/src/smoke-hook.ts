import api, { assumeTrustedRoute } from "@forge/api";
import { forgeDeps } from "./app/platform.js";
import type { Deps } from "./app/platform.js";
import { getPacket, refresh, sweep } from "./app/guard.js";
import { loadConfig, setLocalBank, setLocalPhone } from "./app/live.js";
import { seedReset, seedStatus, seedStep } from "./app/seed.js";

interface HookRequest { body?: string }
interface HookResult { statusCode: number; headers: Record<string, string[]>; body: string }

const json = (value: unknown): HookResult => ({ statusCode: 200, headers: { "Content-Type": ["application/json"] }, body: JSON.stringify(value) });

/**
 * Development-only test hook (declared by scripts/dev-overlay.yml, never in judge or mkt manifests).
 *  - {"m","p","b"}: call a Jira/JSM/Assets REST path as the app (test proxy).
 *  - {"op":"seed-step|seed-status|seed-reset|verify|sweep|packet", ...}: run app logic as the app identity.
 */
export async function run(req: HookRequest = {}): Promise<HookResult> {
  let spec: { m?: string; p?: string; b?: unknown; op?: string; accountId?: string; issueKey?: string } = {};
  try { spec = JSON.parse(req.body ?? "{}") as typeof spec; } catch { /* empty */ }
  if (spec.op !== undefined) {
    const base = forgeDeps();
    const deps: Deps = { ...base, http: (_identity, method, path, body) => base.http("app", method, path, body) }; // a webtrigger has no user
    const cfg = await loadConfig(deps);
    const key = spec.issueKey ?? "";
    switch (spec.op) {
      case "seed-step": return json(await seedStep(deps, spec.accountId ?? ""));
      case "seed-force-local": { const st = await deps.kv.get<Record<string, unknown>>("saa:seed") ?? {}; await deps.kv.set("saa:seed", { ...st, vendorMode: "local" }); return json({ ok: true }); }
      case "vendor-phone-set": return json({ ok: await setLocalPhone(deps, key, spec.accountId ?? "") });
      case "vendor-set": return json({ ok: await setLocalBank(deps, key, spec.accountId ?? "") });
      case "seed-status": return json(await seedStatus(deps));
      case "seed-reset": return json(await seedReset(deps));
      case "verify": return cfg === undefined ? json({ error: "no config" }) : json(await refresh(deps, cfg, key));
      case "sweep": return cfg === undefined ? json({ error: "no config" }) : json(await sweep(deps, cfg));
      case "packet": return cfg === undefined ? json({ error: "no config" }) : json(await getPacket(deps, cfg, key, spec.accountId ?? "none"));
      default: return json({ error: "unknown op" });
    }
  }
  if (typeof spec.p !== "string" || !(spec.p.startsWith("/rest/") || spec.p.startsWith("/jsm/"))) {
    return { statusCode: 404, headers: {}, body: "Not found" };
  }
  const init: { method: string; headers: Record<string, string>; body?: string } = { method: spec.m ?? "GET", headers: { Accept: "application/json", "Content-Type": "application/json" } };
  if (spec.b !== undefined) init.body = JSON.stringify(spec.b);
  const res = await api.asApp().requestJira(assumeTrustedRoute(spec.p), init);
  const text = await res.text();
  return json({ status: res.status, body: text.length > 200000 ? `${text.slice(0, 200000)}...[truncated ${text.length}]` : text });
}
