import { canonicalJson, CoreError, memoryKv, systemClock, withLock } from "@forge-core/core-common";
import type {
  SeedStatus,
  SeedStep,
  Seeder,
  SeederOptions,
  StepAdapter,
  StepCtx,
  StepResult,
} from "./types.js";
import { extractStepRefs, interpolate } from "./template.js";
import { validateManifest } from "./manifest.js";

/** Creates a resumable, idempotent seeder backed by a key-value ledger. */
export function createSeeder(o: SeederOptions): Seeder {
  const adapters = o.adapters ?? new Map<string, StepAdapter>();
  const kv = o.kv ?? memoryKv();
  const clock = o.clock ?? systemClock;
  const runKey = `seed:${o.manifest.seedId}:run`;
  const ledger = (step: string, row?: string) => `seed:${o.manifest.seedId}:L:${step}${row ? `:${row}` : ""}`;

  const topo = (): SeedStep[] => {
    const out: SeedStep[] = [];
    const seen = new Set<string>();
    const visit = (s: SeedStep) => {
      if (seen.has(s.id)) return;
      seen.add(s.id);
      for (const id of [...(s.after ?? []), ...extractStepRefs(s.params)]) {
        const dep = o.manifest.steps.find((x) => x.id === id);
        if (dep) visit(dep);
      }
      out.push(s);
    };
    for (const s of o.manifest.steps) visit(s);
    return out;
  };

  const status = async (): Promise<SeedStatus> =>
    (await kv.get<SeedStatus>(runKey)) ?? {
      state: "idle",
      total: o.manifest.steps.length,
      done: 0,
      steps: o.manifest.steps.map((s) => ({ id: s.id, state: "pending" })),
    };

  const save = async (s: SeedStatus): Promise<void> => {
    await kv.set(runKey, s);
  };

  const resolveVars = async (): Promise<Record<string, unknown>> => {
    const resolved: Record<string, unknown> = {};
    if (!o.manifest.vars) return resolved;
    for (const [name, v] of Object.entries(o.manifest.vars)) {
      if (v.kind === "literal") {
        resolved[name] = v.value;
      } else if (v.kind === "now") {
        const date = clock.now();
        if (v.offset) {
          const m = v.offset.match(/^([+-])(\d+)(m|h|d)$/);
          if (m) {
            const sign = m[1] === "-" ? -1 : 1;
            const amount = Number(m[2]) * (m[3] === "m" ? 60_000 : m[3] === "h" ? 3_600_000 : 86_400_000) * sign;
            date.setTime(date.getTime() + amount);
          }
        }
        resolved[name] = date.toISOString();
      } else if (v.kind === "collisionSafeKey") {
        const pinned = await kv.get<string>(`seed:collision:${name}`);
        resolved[name] = pinned ?? v.base;
      }
    }
    return resolved;
  };

  const perform = async (
    step: SeedStep,
    row: Record<string, unknown> | undefined,
    vars: Record<string, unknown>
  ): Promise<void> => {
    const adapter = adapters.get(step.kind);
    if (!adapter) {
      throw new CoreError({ code: "ADAPTER_MISSING", message: `No adapter for ${step.kind}`, retriable: false });
    }
    const rowKey = typeof row?.key === "string" ? row.key : undefined;
    const key = ledger(step.id, rowKey);
    const previous = await kv.get<{ state: string; result: StepResult; paramsHash: string }>(key);

    const refsMap: Record<string, StepResult> = {};
    for (const dep of [...(step.after ?? []), ...extractStepRefs(step.params)]) {
      const base = await kv.get<{ result: StepResult }>(ledger(dep));
      if (base) refsMap[dep] = base.result;
      for (const entry of await kv.list(`${ledger(dep)}:`)) {
        const res = (entry.value as { result?: StepResult }).result;
        if (res) {
          const suffix = entry.key.slice(`${ledger(dep)}:`.length);
          refsMap[`${dep}[${suffix}]`] = res;
        }
      }
    }

    const params = interpolate(step.params ?? {}, vars, refsMap, clock, row, o.context) as Record<string, unknown>;
    const hash = canonicalJson(params);

    if (previous?.state === "done") {
      if (previous.paramsHash === hash) return;
      if (o.manifest.options?.drift !== "recreate") return;
    }

    const ctx: StepCtx = { kv, manifest: o.manifest, step, clock, ...(row ? { row } : {}), ...(o.context ? { context: o.context } : {}) };

    if (previous?.state === "done" && o.manifest.options?.drift === "recreate") {
      await adapter.delete?.(previous.result, ctx);
    }

    let result: StepResult | undefined;
    if (adapter.find) {
      const found = await adapter.find(params, ctx);
      if (found !== null) {
        if (step.onExists === "fail") {
          throw new CoreError({ code: "SEED_CONFLICT", message: `Object already exists for step ${step.id}: ${found.id}`, retriable: false, status: 409 });
        }
        result = found;
      }
    }

    if (result === undefined) {
      let attempts = 0;
      while (attempts < 3) {
        attempts++;
        try {
          result = await adapter.apply(params, ctx);
          break;
        } catch (err: unknown) {
          const statusNum = (err as { status?: number }).status;
          if (statusNum === 403) {
            throw new CoreError({ code: "SEED_FORBIDDEN", message: err instanceof Error ? err.message : "403 Forbidden", hint: "check scopes / asApp permission", status: 403, retriable: false });
          }
          if (statusNum === 400) {
            throw new CoreError({ code: "SEED_INVALID", message: err instanceof Error ? err.message : "400 Invalid request", status: 400, retriable: false });
          }
          if (statusNum === 409) {
            throw new CoreError({ code: "SEED_CONFLICT", message: err instanceof Error ? err.message : "409 Conflict", status: 409, retriable: false });
          }
          if (statusNum === 429 || (statusNum !== undefined && statusNum >= 500 && statusNum < 600)) {
            if (attempts < 3) continue;
          }
          throw err;
        }
      }
    }

    if (result === undefined) {
      throw new CoreError({ code: "SEED_FAILED", message: `Step ${step.id} failed to produce a result`, retriable: false });
    }

    await kv.set(key, { state: "done", result, paramsHash: hash, at: clock.now().toISOString() });
  };

  return {
    start: async () => {
      const validation = validateManifest(o.manifest, adapters);
      if (!validation.ok) {
        return { ok: false, error: new CoreError({ code: "MANIFEST_INVALID", message: "Manifest validation failed", details: validation.error, retriable: false }) };
      }
      return withLock(kv, `seed:${o.manifest.seedId}:lock`, 5000, async () => {
        const old = await status();
        if (old.state === "running") {
          throw new CoreError({ code: "SEED_BUSY", message: "A seed run is already active", retriable: true });
        }
        const runId = `${o.manifest.seedId}-${clock.now().getTime()}`;
        await save({
          state: "running",
          runId,
          total: o.manifest.steps.length,
          done: 0,
          steps: o.manifest.steps.map((s) => ({ id: s.id, state: "pending" })),
          startedAt: clock.now().toISOString(),
        });
        try {
          await o.enqueue?.({ runId });
        } catch (error) {
          await kv.delete(runKey);
          throw new CoreError({ code: "SEED_QUEUE_FAILED", message: error instanceof Error ? error.message : "Could not queue seed run", retriable: true });
        }
        return { runId };
      });
    },

    runSlice: async (runId) => {
      const s = await status();
      if (s.runId !== runId) throw new CoreError({ code: "RUN_NOT_FOUND", message: "Seed run not found", retriable: false });
      if (s.state === "done" || s.state === "failed") return "done";
      const started = clock.now().getTime();
      const budget = o.budgetMs ?? 780_000;
      const vars = await resolveVars();

      for (const step of topo()) {
        const record = s.steps.find((x) => x.id === step.id);
        if (!record || record.state === "done" || step.as === "user") continue;
        const deps = [...new Set([...(step.after ?? []), ...extractStepRefs(step.params)])];
        if (deps.some((id) => s.steps.find((x) => x.id === id)?.state !== "done")) continue;

        const stepStart = clock.now().getTime();
        try {
          let stepComplete = true;
          if (step.rows?.length) {
            for (let index = 0; index < step.rows.length; index++) {
              await perform(step, step.rows[index], vars);
              if (clock.now().getTime() - started >= budget && index < step.rows.length - 1) {
                stepComplete = false;
                break;
              }
            }
          } else {
            await perform(step, undefined, vars);
          }
          if (!stepComplete) break;
          record.state = "done";
          record.ms = clock.now().getTime() - stepStart;
          s.done++;
        } catch (e) {
          record.state = "failed";
          record.error = e instanceof Error ? e.message : "Seed step failed";
          record.ms = clock.now().getTime() - stepStart;
          s.state = "failed";
          s.failed = (s.failed ?? 0) + 1;
          await save(s);
          return "done";
        }
        await o.publish?.({ runId, done: s.done, total: s.total, step: step.id, state: "running" });
        if (clock.now().getTime() - started >= budget) break;
      }

      const nonUserSteps = o.manifest.steps.filter((st) => st.as !== "user").length;
      if (s.done >= nonUserSteps) {
        s.state = "done";
        s.finishedAt = clock.now().toISOString();
        await save(s);
        await o.publish?.({ runId, done: s.done, total: s.total, state: "done" });
        return "done";
      }
      await save(s);
      return "continue";
    },

    status,

    reset: async () => {
      const runId = `reset-${clock.now().getTime()}`;
      for (const step of topo().reverse()) {
        if (step.reset === "keep") continue;
        const adapter = adapters.get(step.kind);
        const prefix = ledger(step.id);
        const entries = (await kv.list(prefix)).filter((x) => x.key === prefix || x.key.startsWith(`${prefix}:`));
        if (adapter?.delete) {
          for (const entry of entries) {
            const value = entry.value as { result?: StepResult };
            if (value?.result) {
              await adapter.delete(value.result, { kv, manifest: o.manifest, step, clock });
            }
          }
        }
        for (const entry of entries) await kv.delete(entry.key);
      }
      await kv.delete(runKey);
      return { ok: true, value: { runId } };
    },

    refresh: async () => {
      for (const step of o.manifest.steps) {
        if (step.volatile) {
          const prefix = ledger(step.id);
          const entries = (await kv.list(prefix)).filter((x) => x.key === prefix || x.key.startsWith(`${prefix}:`));
          for (const entry of entries) await kv.delete(entry.key);
        }
      }
      return { ok: true, value: { runId: `refresh-${clock.now().getTime()}` } };
    },

    runUserSlice: async (runId) => {
      const s = await status();
      if (s.runId !== runId) throw new CoreError({ code: "RUN_NOT_FOUND", message: "Seed run not found", retriable: false });
      const pending = topo().filter((x) => x.as === "user" && s.steps.find((y) => y.id === x.id)?.state !== "done");
      const started = clock.now().getTime();
      const vars = await resolveVars();

      for (const step of pending) {
        await perform(step, undefined, vars);
        const record = s.steps.find((x) => x.id === step.id);
        if (record) {
          record.state = "done";
          s.done++;
        }
        if (clock.now().getTime() - started >= 20_000) break;
      }
      await save(s);
      return {
        done: pending.every((x) => s.steps.find((y) => y.id === x.id)?.state === "done"),
        remaining: pending.filter((x) => s.steps.find((y) => y.id === x.id)?.state !== "done").length,
      };
    },
  };
}

/** Wraps a seeder in a Forge queue consumer handler. */
export function seedConsumer(
  seeder: Seeder
): (event: { runId?: string; body?: { runId?: string } }, context?: unknown) => Promise<void> {
  return async (event) => {
    const runId = event.runId ?? event.body?.runId;
    if (runId) {
      await seeder.runSlice(runId);
    }
  };
}

/** Exposes typed resolvers for Custom UI or backend invocation. */
export function seedResolvers(
  seeder: Seeder
): Record<string, (req: { payload?: Record<string, unknown> }) => Promise<unknown>> {
  return {
    "seed.start": () => seeder.start(),
    "seed.status": () => seeder.status(),
    "seed.reset": (req) => seeder.reset(req.payload as { keepStructure?: boolean } | undefined),
    "seed.refresh": () => seeder.refresh(),
    "seed.userSlice": (req) => seeder.runUserSlice(String(req.payload?.runId ?? "")),
  };
}
