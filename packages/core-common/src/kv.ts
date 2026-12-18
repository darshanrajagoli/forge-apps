import { randomUUID } from "node:crypto";
import type { Result } from "./core-error.js";
import { CoreError } from "./core-error.js";
import { systemClock } from "./clock.js";

/** Key-value persistence contract shared by Forge and test adapters. */
export interface KvStore {
  get<T>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<void>;
  list(prefix: string, limit?: number): Promise<{ key: string; value: unknown }[]>;
}

/** In-memory implementation for tests and local pure logic. */
export function memoryKv(): KvStore {
  const entries = new Map<string, unknown>();
  return {
    async get<T>(key: string): Promise<T | undefined> { return entries.get(key) as T | undefined; },
    async set(key: string, value: unknown): Promise<void> { entries.set(key, value); },
    async delete(key: string): Promise<void> { entries.delete(key); },
    async list(prefix: string, limit = Number.POSITIVE_INFINITY): Promise<{ key: string; value: unknown }[]> {
      return [...entries.entries()].filter(([key]) => key.startsWith(prefix)).slice(0, limit).map(([key, value]) => ({ key, value }));
    },
  };
}

/** Forge rejects any query limit above this value. */
export const FORGE_KV_MAX_PAGE = 100;

interface KvsQueryLike {
  where(field: string, condition: unknown): KvsQueryLike;
  limit(limit: number): KvsQueryLike;
  cursor(cursor: string): KvsQueryLike;
  getMany<T>(): Promise<{ results: { key: string; value: T }[]; nextCursor?: string }>;
}
interface KvsLike {
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown): Promise<unknown>;
  delete(key: string): Promise<unknown>;
  query(): KvsQueryLike;
}

/** Create a Forge KVS adapter without importing Forge APIs in non-Forge environments. */
export function forgeKv(kvsOverride?: KvsLike): KvStore {
  const loadKvs = (): Promise<KvsLike> => kvsOverride === undefined ? import("@forge/kvs").then((module) => module.kvs as unknown as KvsLike) : Promise.resolve(kvsOverride);
  let loaded: Promise<KvsLike> | undefined;
  const getKvs = () => (loaded ??= loadKvs());
  return {
    async get<T>(key: string): Promise<T | undefined> { return await (await getKvs()).get(key) as T | undefined; },
    async set(key: string, value: unknown): Promise<void> { await (await getKvs()).set(key, value); },
    async delete(key: string): Promise<void> { await (await getKvs()).delete(key); },
    async list(prefix: string, limit = 1000): Promise<{ key: string; value: unknown }[]> {
      const kvs = await getKvs();
      const out: { key: string; value: unknown }[] = [];
      let cursor: string | undefined;
      while (out.length < limit) {
        let query = kvs.query().where("key", { condition: "BEGINS_WITH", values: [prefix] }).limit(Math.min(FORGE_KV_MAX_PAGE, limit - out.length));
        if (cursor !== undefined) query = query.cursor(cursor);
        const page = await query.getMany<unknown>();
        for (const entry of page.results) out.push({ key: entry.key, value: entry.value });
        if (page.nextCursor === undefined || page.nextCursor === "" || page.results.length === 0) break;
        cursor = page.nextCursor;
      }
      return out.slice(0, limit);
    },
  };
}

/** Acquire a best-effort KVS lock, run work once, then release only this caller's token. */
export async function withLock<T>(kv: KvStore, key: string, ttlMs: number, fn: () => Promise<T>): Promise<Result<T>> {
  const token = randomUUID();
  const current = await kv.get<{ token: string; expiresAt: number }>(key);
  const now = systemClock.now().getTime();
  if (current !== undefined && current.expiresAt > now) return { ok: false, error: new CoreError({ code: "LOCK_HELD", message: "Another operation holds this lock", retriable: true }) };
  await kv.set(key, { token, expiresAt: now + ttlMs });
  const verified = await kv.get<{ token: string; expiresAt: number }>(key);
  if (verified?.token !== token) return { ok: false, error: new CoreError({ code: "LOCK_HELD", message: "Another operation acquired this lock", retriable: true }) };
  try {
    return { ok: true, value: await fn() };
  } catch (error) {
    if (error instanceof CoreError) return { ok: false, error };
    return { ok: false, error: new CoreError({ code: "LOCK_FAILED", message: error instanceof Error ? error.message : "Lock operation failed", retriable: false }) };
  } finally {
    const finalValue = await kv.get<{ token: string }>(key);
    if (finalValue?.token === token) await kv.delete(key);
  }
}

/** Apply per-feature daily quotas using UTC day buckets. */
export function createQuota(kv: KvStore, clock: { now(): Date }): { take(feature: string, o: { perDay: number }): Promise<Result<{ left: number }>> } {
  return { async take(feature, o) {
    if (!Number.isInteger(o.perDay) || o.perDay < 0) throw new TypeError("perDay must be a non-negative integer");
    const day = clock.now().toISOString().slice(0, 10);
    const key = `quota:${feature}:${day}`;
    return withLock(kv, `${key}:lock`, 5000, async () => {
      const used = await kv.get<number>(key) ?? 0;
      if (used >= o.perDay) throw new CoreError({ code: "QUOTA_EXCEEDED", message: `Daily quota exceeded for ${feature}` });
      await kv.set(key, used + 1);
      return { left: o.perDay - used - 1 };
    });
  } };
}
