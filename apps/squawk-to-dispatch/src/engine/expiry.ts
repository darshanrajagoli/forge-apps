import type { Category, MelItem } from "./types.js";
import { addCivilDays, localParts, zonedToMs } from "./time.js";

const INTERVALS: Record<Exclude<Category, "A">, number> = { B: 3, C: 10, D: 120 };

/** Repair interval in days: A uses the item's own interval; null means "enter interval". */
export function intervalDays(item: Pick<MelItem, "category" | "aIntervalDays">): number | null {
  if (item.category === "A") return item.aIntervalDays ?? null;
  return INTERVALS[item.category];
}

/** Expiry: 23:59:59 operator-local, N calendar days after the local discovery date (day of discovery excluded). */
export function computeExpiry(discoveredAt: number, days: number, tz: string): number {
  const found = localParts(discoveredAt, tz);
  const day = addCivilDays(found, days);
  return zonedToMs({ ...day, h: 23, mi: 59, s: 59 }, tz);
}
