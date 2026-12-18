import type { Deferral, MelItem } from "./types.js";
import { fmtDay } from "./time.js";

/** Draft placard text for the tech log. A person decides what is actually posted. */
export function placardDraft(item: MelItem, d: Pick<Deferral, "discoveredAt" | "expiresAt" | "category">, tz: string): string {
  return `PLACARD: ${item.title.toUpperCase()} INOP. MEL ${item.id} Cat ${d.category}. Deferred ${fmtDay(d.discoveredAt, tz)}. Expires ${fmtDay(d.expiresAt, tz)} 23:59. ${item.oProc}`;
}
