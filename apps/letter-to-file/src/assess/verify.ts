import { verifyCitation } from "../core.js";
import type { EvidenceItem } from "../engine/hash.js";

/**
 * Check a quote against the stored evidence snapshot: verbatim, whitespace and case tolerant, at least 12 characters.
 * Quotes containing an ellipsis are rejected outright (core's checker would accept letters stitched together in order).
 */
export function verifyQuote(c: { key: string; quote: string }, items: EvidenceItem[]): { ok: boolean; reason?: string } {
  if (/…|\.\.\./.test(c.quote)) return { ok: false, reason: "ellipsis_not_allowed" };
  if (c.key.startsWith("PROPOSED#")) return { ok: false, reason: "what_if_text_is_not_evidence" };
  const r = verifyCitation(c, items.map((i) => ({ key: i.key, text: i.text, source: "issue" })));
  return r.ok ? { ok: true } : { ok: false, reason: r.reason };
}
