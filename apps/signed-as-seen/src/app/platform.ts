import { forgeKv, systemClock } from "@forge-core/core-common";
import type { Clock, KvStore } from "@forge-core/core-common";

export type Identity = "app" | "user";
export interface HttpResult<T = unknown> { status: number; ok: boolean; data: T }
/** One Jira, JSM or Assets REST call. Never throws on HTTP errors. */
export type Http = (identity: Identity, method: string, path: string, body?: unknown) => Promise<HttpResult<any>>; // eslint-disable-line @typescript-eslint/no-explicit-any

export interface SecretStore { get(key: string): Promise<string | undefined>; set(key: string, value: string): Promise<void> }

export interface Deps {
  http: Http;
  kv: KvStore;
  secrets: SecretStore;
  clock: Clock;
}

/** Forge-backed REST client: asApp or asUser calls through requestJira. */
export const forgeHttp: Http = async (identity, method, path, body) => {
  const api = await import("@forge/api");
  const client = identity === "app" ? api.asApp() : api.asUser();
  const init: { method: string; headers: Record<string, string>; body?: string } = { method, headers: { Accept: "application/json", "Content-Type": "application/json" } };
  if (body !== undefined) init.body = JSON.stringify(body);
  const response = await client.requestJira(api.assumeTrustedRoute(path), init);
  const text = response.status === 204 ? "" : await response.text();
  let data: unknown = text;
  try { data = text.length > 0 ? JSON.parse(text) : null; } catch { /* keep text */ }
  return { status: response.status, ok: response.status >= 200 && response.status < 300, data };
};

export function forgeSecrets(): SecretStore {
  const load = () => import("@forge/kvs").then((module) => module.kvs);
  return {
    async get(key) { return await (await load()).getSecret<string>(key) ?? undefined; },
    async set(key, value) { await (await load()).setSecret(key, value); },
  };
}

export function forgeDeps(): Deps {
  return { http: forgeHttp, kv: forgeKv(), secrets: forgeSecrets(), clock: systemClock };
}

/** The per-install HMAC key, created on first use. */
export async function installKey(deps: Deps): Promise<string> {
  const existing = await deps.secrets.get("saa:hmac");
  if (existing !== undefined && existing.length > 0) return existing;
  const { randomBytes } = await import("node:crypto");
  const fresh = randomBytes(32).toString("hex");
  await deps.secrets.set("saa:hmac", fresh);
  return fresh;
}
