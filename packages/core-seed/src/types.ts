import type { Clock, KvStore, Result } from "@forge-core/core-common";

export interface SeedStep {
  id: string;
  kind: string;
  label?: string;
  after?: string[];
  as?: "app" | "user";
  params?: Record<string, unknown>;
  rows?: Record<string, unknown>[];
  rowsFile?: string;
  onExists?: "reuse" | "suffix" | "fail";
  volatile?: boolean;
  reset?: "delete" | "keep";
  weight?: number;
}

export interface SeedVarLiteral {
  kind: "literal";
  value: unknown;
}

export interface SeedVarCollision {
  kind: "collisionSafeKey";
  base: string;
  check: "jira.project" | "assets.schema" | "jsm.requestType" | "custom";
  maxLen?: number;
}

export interface SeedVarNow {
  kind: "now";
  offset?: string;
}

export type SeedVar = SeedVarLiteral | SeedVarCollision | SeedVarNow;

export interface SeedOptions {
  stopOnError?: boolean;
  drift?: "warn" | "ignore" | "recreate";
  throttleRps?: number;
}

export interface SeedManifest {
  version: 1;
  seedId: string;
  app: string;
  label?: string;
  disclaimer?: string;
  options?: SeedOptions;
  vars?: Record<string, SeedVar>;
  steps: SeedStep[];
}

export interface StepResult {
  id: string;
  ids?: Record<string, string>;
  data?: unknown;
}

export interface StepCtx {
  kv: KvStore;
  manifest: SeedManifest;
  step: SeedStep;
  clock: Clock;
  row?: Record<string, unknown>;
  context?: { cloudId?: string; accountId?: string };
}

export interface StepAdapter<P = unknown> {
  kind: string;
  paramsSchema: object;
  find?: (params: P, ctx: StepCtx) => Promise<StepResult | null>;
  apply: (params: P, ctx: StepCtx) => Promise<StepResult>;
  delete?: (result: StepResult, ctx: StepCtx) => Promise<void>;
}

export type AdapterRegistry = Map<string, StepAdapter>;

export interface ManifestIssue {
  code: string;
  message: string;
  path?: string;
}

export interface SeedProgress {
  runId: string;
  done: number;
  total: number;
  step?: string;
  state: "running" | "done" | "failed";
}

export interface StepStatusRecord {
  id: string;
  state: "pending" | "running" | "done" | "failed";
  rows?: number;
  ms?: number;
  error?: string;
}

export interface SeedStatus {
  state: "idle" | "running" | "done" | "failed";
  runId?: string;
  total: number;
  done: number;
  failed?: number;
  reused?: number;
  created?: number;
  steps: StepStatusRecord[];
  startedAt?: string;
  finishedAt?: string;
}

export interface Seeder {
  start(): Promise<Result<{ runId: string }>>;
  runSlice(runId: string): Promise<"done" | "continue">;
  status(): Promise<SeedStatus>;
  reset(o?: { keepStructure?: boolean }): Promise<Result<{ runId: string }>>;
  refresh(): Promise<Result<{ runId: string }>>;
  runUserSlice(runId: string): Promise<{ done: boolean; remaining: number }>;
}

export interface SeederOptions {
  manifest: SeedManifest;
  adapters?: AdapterRegistry;
  kv?: KvStore;
  clock?: Clock;
  publish?: (ev: SeedProgress) => Promise<void>;
  enqueue?: (event: { runId: string }) => Promise<void>;
  budgetMs?: number;
  throttleRps?: number;
  context?: { cloudId?: string; accountId?: string };
}
