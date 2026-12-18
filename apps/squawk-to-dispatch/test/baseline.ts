import type { MelItem } from "../src/engine/types.js";

const words = (text: string): string[] => (text.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter((w) => w.length > 2 && !/^n\d/.test(w));

function best(text: string, mel: MelItem[], haystack: (i: MelItem) => string): string | null {
  const ws = words(text);
  let top: { id: string; n: number } | null = null;
  for (const item of mel) {
    const hay = haystack(item).toLowerCase();
    const n = ws.filter((w) => hay.includes(w)).length;
    if (n > 0 && (top === null || n > top.n)) top = { id: item.id, n };
  }
  return top?.id ?? null;
}

/** Baseline 1: plain word search over item titles only (a search box over the binder index). */
export const titlesOnly = (text: string, mel: MelItem[]): string | null => best(text, mel, (i) => i.title);
/** Baseline 2: the same plain word search over titles plus the app's own keyword lists. */
export const titlesAndKeywords = (text: string, mel: MelItem[]): string | null => best(text, mel, (i) => `${i.title} ${i.keywords}`);
