import { CoreError, type Result } from "@forge-core/core-common";
import type { AdapterRegistry, ManifestIssue, SeedManifest, SeedStep, StepAdapter } from "./types.js";
import { extractStepRefs } from "./template.js";

const manifestKeys = new Set(["version", "seedId", "app", "label", "disclaimer", "options", "vars", "steps"]);
const optionKeys = new Set(["stopOnError", "drift", "throttleRps"]);
const stepKeys = new Set(["id", "kind", "label", "after", "as", "params", "rows", "rowsFile", "onExists", "volatile", "reset", "weight"]);

/** Defines a seed manifest without changing its shape. */
export function defineSeed<T extends SeedManifest>(manifest: T): T {
  return manifest;
}

/** Registers an adapter and rejects duplicate kinds. */
export function registerAdapter(reg: AdapterRegistry, adapter: StepAdapter): void {
  if (reg.has(adapter.kind)) {
    throw new CoreError({ code: "ADAPTER_EXISTS", message: `Adapter already registered: ${adapter.kind}`, retriable: false });
  }
  reg.set(adapter.kind, adapter);
}

/** Validates manifest structure, adapter availability, references and dependency cycles against seed-manifest.v1.json. */
export function validateManifest(value: unknown, adapters?: AdapterRegistry): Result<SeedManifest, ManifestIssue[]> {
  const issues: ManifestIssue[] = [];
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { ok: false, error: [{ code: "TYPE", message: "Manifest must be an object" }] };
  }
  const m = value as Partial<SeedManifest> & Record<string, unknown>;

  for (const key of Object.keys(m)) {
    if (!manifestKeys.has(key)) issues.push({ code: "UNKNOWN_KEY", message: `Unknown manifest field ${key}`, path: key });
  }
  if (m.version !== 1) issues.push({ code: "VERSION", message: "Manifest version must be 1", path: "version" });
  if (typeof m.seedId !== "string" || !/^[a-z0-9][a-z0-9-]{2,40}$/.test(m.seedId)) {
    issues.push({ code: "SEED_ID", message: "seedId must match ^[a-z0-9][a-z0-9-]{2,40}$", path: "seedId" });
  }
  if (typeof m.app !== "string" || !m.app.trim()) issues.push({ code: "APP", message: "app must be a non-empty string", path: "app" });
  if (m.label !== undefined && (typeof m.label !== "string" || m.label.length > 120)) {
    issues.push({ code: "LABEL", message: "label must be a string of at most 120 characters", path: "label" });
  }
  if (m.disclaimer !== undefined && (typeof m.disclaimer !== "string" || m.disclaimer.length > 300)) {
    issues.push({ code: "DISCLAIMER", message: "disclaimer must be a string of at most 300 characters", path: "disclaimer" });
  }

  if (m.options !== undefined) {
    if (typeof m.options !== "object" || m.options === null || Array.isArray(m.options)) {
      issues.push({ code: "OPTIONS", message: "options must be an object", path: "options" });
    } else {
      const opts = m.options as Record<string, unknown>;
      for (const k of Object.keys(opts)) {
        if (!optionKeys.has(k)) issues.push({ code: "OPTIONS_KEY", message: `Unknown option ${k}`, path: `options.${k}` });
      }
      if (opts.stopOnError !== undefined && typeof opts.stopOnError !== "boolean") {
        issues.push({ code: "STOP_ON_ERROR", message: "stopOnError must be a boolean", path: "options.stopOnError" });
      }
      if (opts.drift !== undefined && !["warn", "ignore", "recreate"].includes(String(opts.drift))) {
        issues.push({ code: "DRIFT", message: "drift must be warn, ignore or recreate", path: "options.drift" });
      }
      if (opts.throttleRps !== undefined && (typeof opts.throttleRps !== "number" || opts.throttleRps < 0.5 || opts.throttleRps > 20)) {
        issues.push({ code: "THROTTLE_RPS", message: "throttleRps must be between 0.5 and 20", path: "options.throttleRps" });
      }
    }
  }

  if (m.vars !== undefined) {
    if (typeof m.vars !== "object" || m.vars === null || Array.isArray(m.vars)) {
      issues.push({ code: "VARS", message: "vars must be an object", path: "vars" });
    } else {
      for (const [varName, varDef] of Object.entries(m.vars)) {
        if (!varDef || typeof varDef !== "object" || Array.isArray(varDef)) {
          issues.push({ code: "VAR_TYPE", message: `Variable ${varName} must be an object`, path: `vars.${varName}` });
          continue;
        }
        const v = varDef as unknown as Record<string, unknown>;
        if (v.kind === "literal") {
          if (!Object.hasOwn(v, "value")) issues.push({ code: "VAR_LITERAL", message: `Literal variable ${varName} requires a value`, path: `vars.${varName}` });
        } else if (v.kind === "collisionSafeKey") {
          if (typeof v.base !== "string" || !/^[A-Z][A-Z0-9]{1,9}$/.test(v.base)) {
            issues.push({ code: "VAR_COLLISION_BASE", message: `Collision variable ${varName} base must match ^[A-Z][A-Z0-9]{1,9}$`, path: `vars.${varName}.base` });
          }
          if (!["jira.project", "assets.schema", "jsm.requestType", "custom"].includes(String(v.check))) {
            issues.push({ code: "VAR_COLLISION_CHECK", message: `Invalid check type for ${varName}`, path: `vars.${varName}.check` });
          }
          if (v.maxLen !== undefined && (typeof v.maxLen !== "number" || v.maxLen < 2 || v.maxLen > 10 || !Number.isInteger(v.maxLen))) {
            issues.push({ code: "VAR_COLLISION_MAXLEN", message: `maxLen for ${varName} must be integer 2..10`, path: `vars.${varName}.maxLen` });
          }
        } else if (v.kind === "now") {
          if (v.offset !== undefined && (typeof v.offset !== "string" || !/^[+-]\d+(m|h|d)$/.test(v.offset))) {
            issues.push({ code: "VAR_NOW_OFFSET", message: `Invalid offset for ${varName}`, path: `vars.${varName}.offset` });
          }
        } else {
          issues.push({ code: "VAR_KIND", message: `Unknown variable kind for ${varName}`, path: `vars.${varName}.kind` });
        }
      }
    }
  }

  if (!Array.isArray(m.steps) || m.steps.length < 1 || m.steps.length > 400) {
    issues.push({ code: "STEPS", message: "steps must be an array of 1 to 400 items", path: "steps" });
  }

  const stepsList = (m.steps ?? []) as SeedStep[];
  const stepIds = new Set<string>();

  for (let i = 0; i < stepsList.length; i++) {
    const s = stepsList[i];
    const p = `steps[${i}]`;
    if (!s || typeof s !== "object" || Array.isArray(s)) {
      issues.push({ code: "STEP_TYPE", message: `Step at index ${i} must be an object`, path: p });
      continue;
    }
    for (const key of Object.keys(s)) {
      if (!stepKeys.has(key)) issues.push({ code: "STEP_KEY", message: `Unknown field ${key} in step ${s.id ?? i}`, path: `${p}.${key}` });
    }
    if (typeof s.id !== "string" || !/^[a-z][a-z0-9_]{0,40}$/.test(s.id)) {
      issues.push({ code: "STEP_ID", message: `Invalid step id ${s.id ?? ""}`, path: `${p}.id` });
    } else if (stepIds.has(s.id)) {
      issues.push({ code: "STEP_ID_DUPLICATE", message: `Duplicate step id ${s.id}`, path: `${p}.id` });
    } else {
      stepIds.add(s.id);
    }
    if (typeof s.kind !== "string" || !s.kind.trim()) issues.push({ code: "STEP_KIND", message: `Missing kind for step ${s.id ?? i}`, path: `${p}.kind` });
    if (s.label !== undefined && (typeof s.label !== "string" || s.label.length > 80)) {
      issues.push({ code: "STEP_LABEL", message: `label for ${s.id} must be at most 80 chars`, path: `${p}.label` });
    }
    if (s.after !== undefined && (!Array.isArray(s.after) || new Set(s.after).size !== s.after.length)) {
      issues.push({ code: "STEP_AFTER", message: `after for ${s.id} must be an array of unique strings`, path: `${p}.after` });
    }
    if (s.as !== undefined && !["app", "user"].includes(s.as)) {
      issues.push({ code: "IDENTITY", message: `as for ${s.id} must be 'app' or 'user'`, path: `${p}.as` });
    }
    if (s.rows !== undefined && s.rowsFile !== undefined) {
      issues.push({ code: "ROWS_SOURCE", message: `${s.id} cannot set both rows and rowsFile`, path: p });
    }
    if (s.rows !== undefined) {
      if (!Array.isArray(s.rows) || s.rows.length > 200) {
        issues.push({ code: "ROWS_LIMIT", message: `${s.id} rows must be an array of at most 200 items`, path: `${p}.rows` });
      } else {
        for (let rIdx = 0; rIdx < s.rows.length; rIdx++) {
          const row = s.rows[rIdx];
          if (!row || typeof row !== "object" || typeof row.key !== "string" || !/^[A-Za-z0-9_.-]{1,60}$/.test(row.key)) {
            issues.push({ code: "ROW_KEY", message: `${s.id} row at ${rIdx} has invalid key`, path: `${p}.rows[${rIdx}].key` });
          }
        }
      }
    }
    if (s.onExists !== undefined && !["reuse", "suffix", "fail"].includes(s.onExists)) {
      issues.push({ code: "ON_EXISTS", message: `Invalid onExists for ${s.id}`, path: `${p}.onExists` });
    }
    if (s.volatile !== undefined && typeof s.volatile !== "boolean") {
      issues.push({ code: "VOLATILE", message: `volatile must be boolean for ${s.id}`, path: `${p}.volatile` });
    }
    if (s.reset !== undefined && !["delete", "keep"].includes(s.reset)) {
      issues.push({ code: "RESET", message: `reset must be 'delete' or 'keep' for ${s.id}`, path: `${p}.reset` });
    }
    if (s.weight !== undefined && (typeof s.weight !== "number" || s.weight < 0)) {
      issues.push({ code: "WEIGHT", message: `weight must be non-negative for ${s.id}`, path: `${p}.weight` });
    }
    if (adapters && !adapters.has(s.kind)) {
      issues.push({ code: "ADAPTER_MISSING", message: `No adapter registered for ${s.kind}`, path: `${p}.kind` });
    }
  }

  const graph = new Map<string, Set<string>>();
  for (const s of stepsList) {
    if (!s.id) continue;
    const deps = new Set<string>();
    for (const a of s.after ?? []) deps.add(a);
    for (const r of extractStepRefs(s.params)) deps.add(r);
    if (s.rows) {
      for (const row of s.rows) {
        for (const r of extractStepRefs(row)) deps.add(r);
      }
    }
    graph.set(s.id, deps);
  }

  for (const [id, deps] of graph) {
    for (const d of deps) {
      if (!stepIds.has(d)) issues.push({ code: "REF_UNKNOWN", message: `${id} references unknown step ${d}`, path: id });
    }
  }

  const visiting = new Set<string>();
  const visited = new Set<string>();
  const detectCycles = (id: string, path: string[]): void => {
    if (visiting.has(id)) {
      issues.push({ code: "CYCLE", message: `Dependency cycle detected: ${[...path, id].join(" -> ")}`, path: id });
      return;
    }
    if (visited.has(id)) return;
    visiting.add(id);
    for (const dep of graph.get(id) ?? []) {
      if (graph.has(dep)) detectCycles(dep, [...path, id]);
    }
    visiting.delete(id);
    visited.add(id);
  };

  for (const id of graph.keys()) detectCycles(id, []);

  return issues.length > 0 ? { ok: false, error: issues } : { ok: true, value: m as unknown as SeedManifest };
}
