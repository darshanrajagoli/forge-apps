import { canonicalJson } from "@forge-core/core-common";

export interface SnapshotChange { field: string; from: unknown; to: unknown }

/** Return deterministic leaf-level changes between two JSON-compatible snapshots. */
export function diffSnapshots(before: unknown, after: unknown): SnapshotChange[] {
  const changes: SnapshotChange[] = [];
  const visit = (left: unknown, right: unknown, path: string): void => {
    if (left === right || (left !== undefined && right !== undefined && canonicalJson(left) === canonicalJson(right))) return;
    if (left !== null && right !== null && typeof left === "object" && typeof right === "object" && !Array.isArray(left) && !Array.isArray(right)) {
      const keys = [...new Set([...Object.keys(left), ...Object.keys(right)])].sort();
      for (const key of keys) visit((left as Record<string, unknown>)[key], (right as Record<string, unknown>)[key], path ? `${path}.${key}` : key);
      return;
    }
    changes.push({ field: path || "snapshot", from: left ?? null, to: right ?? null });
  };
  visit(before, after, "");
  return changes;
}
