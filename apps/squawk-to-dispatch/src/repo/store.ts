import type { KvStore } from "@forge-core/core-common";
import type { StateKv } from "./kvs.js";
import type { Aircraft, AuditRow, Config, Deferral, Squawk, State } from "../engine/types.js";

/**
 * State is stored as one document per plane plus one small meta document. Each document's revision is part of its key
 * (`...:000000007`). A write creates revision N+1 with Forge's "fail if the key exists" policy, so when two editors
 * start from the same revision exactly one create succeeds and the other gets a conflict. `updateState` then reloads
 * and reruns the change on top of the winner. Old revisions are deleted after the new one exists.
 */
const LEGACY_KEY = "sqd:state:v1";
const PREFIX = "sqd:v2:";
const META_BASE = `${PREFIX}meta`;
const planeBase = (tail: string): string => `${PREFIX}plane:${tail}`;
const AUDIT_CAP = 200;
const DEFAULT_RETRIES = 8;
const revKey = (base: string, rev: number): string => `${base}:${String(rev).padStart(9, "0")}`;

type Create = (key: string, value: unknown) => Promise<boolean>;
/** Atomic when the store can create-if-absent (Forge, memoryStateKv); a plain get-then-set otherwise. */
const creator = (kv: KvStore): Create => {
  const c = (kv as Partial<StateKv>).createIfAbsent;
  if (c !== undefined) return (k, v) => c.call(kv, k, v);
  return async (k, v) => { if ((await kv.get(k)) !== undefined) return false; await kv.set(k, v); return true; };
};

/** Everything that does not belong to one plane: config, id counter, the plane order and rows with no known plane. */
interface MetaData { cfg: Config; nextId: number; planes: string[]; squawks: Squawk[]; deferrals: Deferral[]; audit: AuditRow[] }
interface PlaneData { aircraft: Aircraft; squawks: Squawk[]; deferrals: Deferral[]; audit: AuditRow[] }

export class StoreConflict extends Error {
  constructor(readonly key: string) { super(`Concurrent write on ${key}`); this.name = "StoreConflict"; }
}

/** Split a whole State into its stored documents. Deterministic, so unchanged parts compare equal. */
export function splitState(state: State): Map<string, unknown> {
  const known = new Set(state.aircraft.map((a) => a.tail));
  const out = new Map<string, unknown>();
  for (const aircraft of state.aircraft) {
    const t = aircraft.tail;
    const plane: PlaneData = {
      aircraft,
      squawks: state.squawks.filter((s) => s.tail === t),
      deferrals: state.deferrals.filter((d) => d.tail === t),
      audit: state.audit.filter((r) => r.tail === t),
    };
    out.set(planeBase(t), plane);
  }
  const meta: MetaData = {
    cfg: state.cfg,
    nextId: state.nextId,
    planes: state.aircraft.map((a) => a.tail),
    squawks: state.squawks.filter((s) => s.tail === null || !known.has(s.tail)),
    deferrals: state.deferrals.filter((d) => !known.has(d.tail)),
    audit: state.audit.filter((r) => r.tail === undefined || !known.has(r.tail)),
  };
  out.set(META_BASE, meta);
  return out;
}

/** Rebuild a State from stored documents. Audit is newest first, as before. */
export function joinState(meta: MetaData, planes: Map<string, PlaneData>): State {
  const aircraft: Aircraft[] = [];
  const squawks: Squawk[] = [...meta.squawks];
  const deferrals: Deferral[] = [...meta.deferrals];
  const audit: AuditRow[] = [...meta.audit];
  for (const tail of meta.planes) {
    const p = planes.get(tail);
    if (p === undefined) continue;
    aircraft.push(p.aircraft);
    squawks.push(...p.squawks);
    deferrals.push(...p.deferrals);
    audit.push(...p.audit);
  }
  deferrals.sort((a, b) => a.id - b.id);
  const ordered = audit.map((row, i) => ({ row, i })).sort((a, b) => b.row.at - a.row.at || a.i - b.i).map((x) => x.row).slice(0, AUDIT_CAP);
  return { cfg: meta.cfg, aircraft, deferrals, squawks, audit: ordered, nextId: meta.nextId };
}

export interface Snapshot { state: State; revs: Map<string, number>; baseline: Map<string, string> }
interface Found { rev: number; value: unknown; stale: string[] }

/** Group listed keys by base name and keep the highest revision of each. */
function latest(rows: { key: string; value: unknown }[]): Map<string, Found> {
  const out = new Map<string, Found>();
  for (const { key, value } of rows) {
    const i = key.lastIndexOf(":");
    const base = key.slice(0, i);
    const rev = Number(key.slice(i + 1));
    if (!Number.isInteger(rev)) continue;
    const cur = out.get(base);
    if (cur === undefined) out.set(base, { rev, value, stale: [] });
    else if (rev > cur.rev) { cur.stale.push(revKey(base, cur.rev)); cur.rev = rev; cur.value = value; }
    else cur.stale.push(key);
  }
  return out;
}

/** Write the legacy single entry out as per-plane documents, once. Creates only what is missing and keeps the old entry. */
async function migrateLegacy(kv: KvStore): Promise<boolean> {
  const legacy = await kv.get<State>(LEGACY_KEY);
  if (legacy === undefined) return false;
  const create = creator(kv);
  const docs = splitState(legacy);
  for (const [base, data] of docs) if (base !== META_BASE) await create(revKey(base, 1), data);
  await create(revKey(META_BASE, 1), docs.get(META_BASE)); // meta last: its presence means "migrated"
  return true;
}

async function readAll(kv: KvStore): Promise<Map<string, Found> | undefined> {
  const all = latest(await kv.list(PREFIX, 1000));
  return all.has(META_BASE) ? all : undefined;
}

export async function loadSnapshot(kv: KvStore): Promise<Snapshot | undefined> {
  let all = await readAll(kv);
  if (all === undefined) {
    if (!(await migrateLegacy(kv))) return undefined;
    all = await readAll(kv);
    if (all === undefined) return undefined;
  }
  const meta = all.get(META_BASE)?.value as MetaData;
  const planes = new Map<string, PlaneData>();
  for (const tail of meta.planes) {
    const f = all.get(planeBase(tail));
    if (f !== undefined) planes.set(tail, f.value as PlaneData);
  }
  const state = joinState(meta, planes);
  const revs = new Map([...all].map(([base, f]) => [base, f.rev]));
  // The baseline is what a fresh split of the loaded state produces, so only real changes count as changes.
  const baseline = new Map([...splitState(state)].map(([k, v]) => [k, JSON.stringify(v)]));
  return { state, revs, baseline };
}

export async function loadState(kv: KvStore): Promise<State | undefined> {
  return (await loadSnapshot(kv))?.state;
}

/**
 * Write only the documents that changed. Each is created at revision+1; if any create loses the race, the ones this
 * call already made are removed again and StoreConflict is thrown, so nothing half-applies.
 */
export async function commit(kv: KvStore, snap: Snapshot, next: State): Promise<boolean> {
  const docs = splitState(next);
  const changed = [...docs].filter(([k, v]) => snap.baseline.get(k) !== JSON.stringify(v));
  if (changed.length === 0) return false;
  const create = creator(kv);
  // Meta first: if the run dies midway, the worst outcome is a skipped id, never a reused one.
  changed.sort(([a], [b]) => (a === META_BASE ? -1 : b === META_BASE ? 1 : a.localeCompare(b)));
  const made: string[] = [];
  for (const [base, data] of changed) {
    const key = revKey(base, (snap.revs.get(base) ?? 0) + 1);
    if (!(await create(key, data))) {
      for (const k of made) await kv.delete(k);
      throw new StoreConflict(base);
    }
    made.push(key);
  }
  for (const [base] of changed) { const old = snap.revs.get(base); if (old !== undefined) await kv.delete(revKey(base, old)); }
  return true;
}

export type Updated<T> = { seeded: false } | { seeded: true; value: T };

/**
 * Load, change, write; retry the whole change if another writer got in between.
 * `fn` must be safe to run more than once: no network calls or quota use inside it. Throwing aborts without writing.
 */
export async function updateState<T>(kv: KvStore, fn: (state: State) => T | Promise<T>, retries = DEFAULT_RETRIES): Promise<Updated<T>> {
  for (let attempt = 0; ; attempt += 1) {
    const snap = await loadSnapshot(kv);
    if (snap === undefined) return { seeded: false };
    const value = await fn(snap.state);
    try {
      await commit(kv, snap, snap.state);
      return { seeded: true, value };
    } catch (error) {
      if (!(error instanceof StoreConflict) || attempt >= retries) throw error;
    }
  }
}

/** Replace everything (seed). Revisions continue from the old ones, so a writer holding an old snapshot loses its create. */
export async function saveState(kv: KvStore, state: State): Promise<void> {
  const existing = latest(await kv.list(PREFIX, 1000));
  const create = creator(kv);
  const docs = splitState(state);
  for (const [base, f] of existing) if (!docs.has(base)) for (const k of [...f.stale, revKey(base, f.rev)]) await kv.delete(k);
  const order = [...docs.keys()].sort((a) => (a === META_BASE ? 1 : -1)); // meta last
  for (const base of order) {
    const f = existing.get(base);
    if (!(await create(revKey(base, (f?.rev ?? 0) + 1), docs.get(base)))) throw new StoreConflict(base);
    if (f !== undefined) for (const k of [...f.stale, revKey(base, f.rev)]) await kv.delete(k);
  }
}
