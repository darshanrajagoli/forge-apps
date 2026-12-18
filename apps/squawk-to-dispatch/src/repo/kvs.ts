import { forgeKv } from "@forge-core/core-common";
import type { KvStore } from "@forge-core/core-common";

/** A key-value store that can also create a key only if nobody has made it yet. Forge does this in one call. */
export interface StateKv extends KvStore {
  /** Returns true if this call created the key, false if it already existed. */
  createIfAbsent(key: string, value: unknown): Promise<boolean>;
}

/** Forge KVS with the "fail if the key exists" write policy. Any other failure is thrown, not hidden. */
export function forgeStateKv(): StateKv {
  const base = forgeKv();
  return {
    ...base,
    async createIfAbsent(key, value) {
      const { kvs } = await import("@forge/kvs");
      try {
        await kvs.set(key, value, { keyPolicy: "FAIL_IF_EXISTS" });
        return true;
      } catch (error) {
        // The error code for "already exists" is not part of the package's types, so confirm by reading the key.
        if ((await base.get(key)) !== undefined) return false;
        throw error;
      }
    },
  };
}

/** In-memory store for tests. `createIfAbsent` checks and writes in one step, like Forge. `lag` makes every call yield first so concurrent callers interleave. */
export function memoryStateKv(lag = false): StateKv {
  const entries = new Map<string, unknown>();
  const tick = async (): Promise<void> => { if (lag) await Promise.resolve(); };
  return {
    async get<T>(key: string) { await tick(); return entries.get(key) as T | undefined; },
    async set(key, value) { await tick(); entries.set(key, structuredClone(value)); },
    async delete(key) { await tick(); entries.delete(key); },
    async list(prefix, limit = 1000) { await tick(); return [...entries].filter(([k]) => k.startsWith(prefix)).sort(([a], [b]) => a.localeCompare(b)).slice(0, limit).map(([key, value]) => ({ key, value: structuredClone(value) })); },
    async createIfAbsent(key, value) { await tick(); if (entries.has(key)) return false; entries.set(key, structuredClone(value)); return true; },
  };
}
