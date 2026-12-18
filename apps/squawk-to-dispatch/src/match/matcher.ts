import type { Candidate, MelItem } from "../engine/types.js";
import { ABBREV, DEFECT_WORDS } from "./abbrev.js";

export const TAIL_RE = /\bN\d{1,5}[A-Z]{0,2}\b/i;
const THRESHOLD = 4;

/** Plural-insensitive token. */
function stem(t: string): string {
  return t.length > 3 && t.endsWith("s") && !t.endsWith("ss") ? t.slice(0, -1) : t;
}

function tokens(text: string): string[] {
  return (text.toLowerCase().replace(/#/g, " ").match(/[a-z0-9]+(?:\/[a-z]+)?/g) ?? []).map(stem);
}

function expandTerm(raw: string): string[] {
  const full = ABBREV[raw] ?? ABBREV[stem(raw)];
  return full === undefined ? [stem(raw)] : tokens(full);
}

/** First tail-looking token that exists in the fleet. */
export function detectTail(text: string, fleet: string[]): string | null {
  for (const m of text.toUpperCase().matchAll(/\bN\d{1,5}[A-Z]{0,2}\b/g)) if (fleet.includes(m[0])) return m[0];
  return null;
}

/** Position words in the pilot's note. */
export function positionOf(text: string): { positionNote: string; inopCount: number } {
  const t = text.toLowerCase();
  if (/\b(both|all)\b/.test(t) || /\b(left|lh)\b.*\b(right|rh)\b/.test(t)) return { positionNote: "both", inopCount: 2 };
  if (/\b(left|lh)\b/.test(t)) return { positionNote: "left", inopCount: 1 };
  if (/\b(right|rh)\b/.test(t)) return { positionNote: "right", inopCount: 1 };
  const n = /(?:#|\bno\.?\s?|\bnumber\s)([12])\b/.exec(t);
  return n?.[1] !== undefined ? { positionNote: `#${n[1]}`, inopCount: 1 } : { positionNote: "", inopCount: 1 };
}

interface Doc { item: MelItem; title: Set<string>; keywords: Set<string>; keywordText: string }
function docs(mel: MelItem[]): Doc[] {
  return mel.map((item) => ({ item, title: new Set(tokens(item.title)), keywords: new Set(tokens(item.keywords)), keywordText: ` ${tokens(item.keywords).join(" ")} ` }));
}

/** Rank approved-list items for a pilot note. Deterministic: same text, same list, same order. */
export function matchSquawk(text: string, mel: MelItem[], tail: string | null): { candidates: Candidate[]; notDeferrable: boolean } {
  const cleaned = text.replace(TAIL_RE, " ");
  const pos = positionOf(cleaned);
  const all = docs(mel);
  const ata = new Set([...cleaned.matchAll(/\b(\d{2})-(\d{2})\b/g)].map((m) => `${m[1]}-${m[2]}`));
  const rawTerms = (cleaned.toLowerCase().match(/[a-z0-9]+(?:\/[a-z]+)?/g) ?? []).filter((t) => !DEFECT_WORDS.has(t));
  const terms = [...new Set(rawTerms.flatMap(expandTerm))].filter((t) => !DEFECT_WORDS.has(t) && t.length > 0);
  const dfOf = (t: string): number => all.filter((d) => d.title.has(t) || d.keywords.has(t)).length;
  const querySeq = ` ${rawTerms.flatMap(expandTerm).join(" ")} `;
  const scored = all.map((d) => {
    let score = 0;
    const hits: string[] = [];
    for (const t of terms) {
      const df = dfOf(t);
      if (df === 0) continue;
      const idf = Math.log(1 + all.length / df);
      const w = (d.title.has(t) ? 3 : 0) + (d.keywords.has(t) ? 3 : 0);
      if (w > 0) { score += w * idf; hits.push(t); }
    }
    for (const phrase of d.item.keywords.split(",").map((p) => tokens(p).join(" ")).filter((p) => p.includes(" "))) if (querySeq.includes(` ${phrase} `)) score += 6;
    if (ata.has(d.item.id)) score += 4 * 3;
    return { d, score, hits };
  }).filter((s) => s.score > 0).sort((a, b) => b.score - a.score || a.d.item.id.localeCompare(b.d.item.id));
  const top = scored[0];
  if (top === undefined || top.score < THRESHOLD) return { candidates: [], notDeferrable: true };
  const candidates: Candidate[] = scored.slice(0, 3).map(({ d, score, hits }) => ({
    itemId: d.item.id, title: d.item.title, category: d.item.category, score: Math.round(score * 10) / 10,
    quote: d.item.title, why: hits.length > 0 ? `Matched: ${[...new Set(hits)].join(", ")}` : "Matched by item number",
    positionNote: pos.positionNote, inopCount: Math.min(pos.inopCount, d.item.installed),
  }));
  void tail;
  return { candidates, notDeferrable: false };
}
