import type { Clock } from "@forge-core/core-common";
import type { StepResult } from "./types.js";

/** Extract all step ids referenced by {{ref.STEP...}} in an object or string. */
export function extractStepRefs(value: unknown): string[] {
  if (typeof value === "string") {
    return [...value.matchAll(/\{\{ref\.([a-z][a-z0-9_]*)/g)].map((m) => m[1] ?? "");
  }
  if (Array.isArray(value)) {
    return value.flatMap(extractStepRefs);
  }
  if (value !== null && typeof value === "object") {
    return Object.values(value).flatMap(extractStepRefs);
  }
  return [];
}

/** Interpolate templates within params or rows. Single-token strings preserve types. */
export function interpolate(
  value: unknown,
  vars: Record<string, unknown>,
  refsMap: Record<string, StepResult>,
  clock: Clock,
  row?: Record<string, unknown>,
  ctx?: { cloudId?: string; accountId?: string }
): unknown {
  if (Array.isArray(value)) {
    return value.map((x) => interpolate(x, vars, refsMap, clock, row, ctx));
  }
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, interpolate(v, vars, refsMap, clock, row, ctx)])
    );
  }
  if (typeof value !== "string") return value;

  const resolve = (token: string): unknown => {
    if (token === "now") return clock.now().toISOString();
    const nowMatch = token.match(/^now([+-])(\d+)(m|h|d)$/);
    if (nowMatch) {
      const sign = nowMatch[1] === "-" ? -1 : 1;
      const amount =
        Number(nowMatch[2]) *
        (nowMatch[3] === "m" ? 60_000 : nowMatch[3] === "h" ? 3_600_000 : 86_400_000) *
        sign;
      const date = clock.now();
      date.setTime(date.getTime() + amount);
      return date.toISOString();
    }
    if (token === "site.cloudId") return ctx?.cloudId ?? "";
    if (token === "self.accountId") return ctx?.accountId ?? "";
    if (token.startsWith("vars.")) {
      const key = token.slice(5);
      return key
        .split(".")
        .reduce<unknown>(
          (acc, part) => (acc && typeof acc === "object" ? (acc as Record<string, unknown>)[part] : undefined),
          vars
        );
    }
    if (token.startsWith("row.")) {
      return row?.[token.slice(4)];
    }
    if (token.startsWith("ref.")) {
      const match = token.slice(4).match(/^([a-z][a-z0-9_]*)(?:\[([^\]]+)\])?\.(ids(?:\.[A-Za-z0-9_.-]+)?|id)$/);
      if (!match) return undefined;
      const stepId = match[1] ?? "";
      const rowKey = match[2];
      const propPath = match[3] ?? "id";
      const lookupKey = rowKey ? `${stepId}[${rowKey}]` : stepId;
      const res = refsMap[lookupKey];
      if (!res) return undefined;
      if (propPath === "id") return res.id;
      if (propPath === "ids") return res.ids;
      if (propPath.startsWith("ids.")) {
        const idKey = propPath.slice(4);
        return res.ids?.[idKey];
      }
    }
    return undefined;
  };

  const exact = value.match(/^\{\{([^}]+)\}\}$/);
  if (exact) {
    const resolved = resolve(exact[1]?.trim() ?? "");
    return resolved !== undefined ? resolved : value;
  }

  return value.replace(/\{\{([^}]+)\}\}/g, (match, token: string) => {
    const resolved = resolve(token.trim());
    return resolved !== undefined ? String(resolved) : match;
  });
}
