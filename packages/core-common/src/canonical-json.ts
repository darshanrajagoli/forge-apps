/** Serialize JSON data with sorted object keys and reject values JSON would lose. */
export function canonicalJson(value: unknown): string {
  const seen = new Set<object>();
  const normalize = (item: unknown): unknown => {
    if (item === null || typeof item === "string" || typeof item === "boolean") return item;
    if (typeof item === "number") {
      if (!Number.isFinite(item)) throw new TypeError("canonicalJson rejects non-finite numbers");
      return item;
    }
    if (typeof item !== "object") throw new TypeError("canonicalJson accepts JSON values only");
    if (seen.has(item)) throw new TypeError("canonicalJson rejects cyclic values");
    seen.add(item);
    try {
      if (Array.isArray(item)) return item.map((child) => normalize(child));
      const prototype = Object.getPrototypeOf(item);
      if (prototype !== Object.prototype && prototype !== null) throw new TypeError("canonicalJson accepts plain objects only");
      const record = item as Record<string, unknown>;
      const sorted: Record<string, unknown> = {};
      for (const key of Object.keys(record).sort()) sorted[key] = normalize(record[key]);
      return sorted;
    } finally {
      seen.delete(item);
    }
  };
  return JSON.stringify(normalize(value));
}
