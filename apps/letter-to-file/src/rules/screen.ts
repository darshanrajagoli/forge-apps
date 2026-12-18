import { atLeastSerious } from "../data/severity.js";
import type { Device, PccpModification } from "../data/glucoguide.js";
import type { AnswerValue } from "../engine/outcome.js";
import type { EvidenceItem } from "../engine/hash.js";
import type { Pack } from "../evidence/pack.js";

export interface Citation { key: string; quote: string }
export interface ScreenAnswer { answer: AnswerValue; rationale: string; citations: Citation[] }
export interface ScreenResult { answers: Record<string, ScreenAnswer>; matchedModId?: string }

const clinicalTerms = /dose calculation|dosing model|dosing logic|recommendation engine|alert threshold|retrain\w*|model weights|training data/i;
const cyberWords = /security|TLS|certificate|CVE|vulnerab|pen(etration)?[- ]?test|encrypt/i;
const restoreWords = /restores?|regression|returns? to (the )?(cleared|documented|spec)|bug ?fix/i;
const contradictWords = /\bnew (feature|screen|setting)s?\b/i;
const riskControlWords = /risk control|mitigation|safeguard/i;
const negators = /no change to|without changing|does not change|no impact on/gi;

interface Hit { item: EvidenceItem; start: number; end: number; text: string }

function tokenStarts(text: string): number[] {
  return [...text.matchAll(/[\w-]+/g)].map((m) => m.index ?? 0);
}

/** A hit is negated when its first token falls within 4 tokens after the last token of a negator phrase. */
function isNegated(text: string, hitStart: number): boolean {
  const starts = tokenStarts(text);
  const hitToken = starts.findIndex((s) => s >= hitStart);
  if (hitToken < 0) return false;
  for (const match of text.matchAll(negators)) {
    const endChar = (match.index ?? 0) + match[0].length;
    const lastNeg = starts.filter((s) => s < endChar).length - 1;
    if (hitToken > lastNeg && hitToken - lastNeg <= 4) return true;
  }
  return false;
}

function findHit(items: EvidenceItem[], pattern: string | RegExp, negation: boolean): Hit | undefined {
  const re = new RegExp(typeof pattern === "string" ? pattern : pattern.source, "gi");
  for (const item of items) {
    for (const m of item.text.matchAll(re)) {
      const start = m.index ?? 0;
      if (m[0] === "" || (negation && isNegated(item.text, start))) continue;
      return { item, start, end: start + m[0].length, text: m[0] };
    }
  }
  return undefined;
}

/** A verbatim quote: the sentence around a hit (at most 200 characters). */
function quote(hit: Hit): Citation {
  const t = hit.item.text;
  const before = Math.max(t.lastIndexOf(". ", hit.start), t.lastIndexOf("; ", hit.start), t.lastIndexOf("\n", hit.start));
  const start = before < 0 ? 0 : before + (t[before] === "\n" ? 1 : 2);
  const afterRaw = t.slice(hit.end).search(/[.;\n]/);
  const end = afterRaw < 0 ? t.length : hit.end + afterRaw;
  return { key: hit.item.key, quote: t.slice(start, Math.min(end, start + 200)).trim() };
}

const ans = (answer: AnswerValue, rationale: string, ...hits: (Hit | Citation | undefined)[]): ScreenAnswer => ({
  answer, rationale,
  citations: hits.flatMap((h) => (h === undefined ? [] : ["item" in h ? quote(h) : h])),
});

const textItems = (pack: Pack): EvidenceItem[] => pack.items.filter((i) => /#(summary|description)$/.test(i.key) && !pack.structure.risks.some((r) => i.key.startsWith(`${r.key}#`)));

function matchModifications(items: EvidenceItem[], device: Device): { mods: PccpModification[]; hit?: Hit } {
  const mods: PccpModification[] = [];
  let first: Hit | undefined;
  for (const mod of device.modifications) {
    const hits = mod.match.map((group) => findHit(items, group.join("|"), false));
    if (hits.every((h) => h !== undefined)) { mods.push(mod); first ??= hits[0]; }
  }
  return first === undefined ? { mods } : { mods, hit: first };
}

/** The transparent keyword baseline: deterministic answers with verbatim citations (SPEC section 6). */
export function screen(pack: Pack, device: Device | null): ScreenResult {
  const items = textItems(pack);
  const answers: Record<string, ScreenAnswer> = {};
  let matchedModId: string | undefined;
  if (device !== null && device.modifications.length > 0) {
    const { mods, hit } = matchModifications(items, device);
    if (mods.length === 1 && mods[0] !== undefined) {
      const mod = mods[0];
      matchedModId = mod.id;
      answers.P1 = ans("YES", `Matches the agreed change plan: ${mod.title}.`, hit);
      for (const bound of mod.bounds) {
        const violation = findHit(items, bound.violation, false);
        const assurance = violation === undefined ? findHit(items, bound.assurance, true) : undefined;
        answers[`P2.${mod.id}.${bound.id}`] = violation !== undefined
          ? ans("NO", `Text suggests a change outside the bound: ${bound.text}.`, violation)
          : assurance !== undefined ? ans("YES", `Text states the bound holds: ${bound.text}.`, assurance)
            : ans("UNCLEAR", `No text says whether this bound holds: ${bound.text}.`);
      }
    } else answers.P1 = mods.length === 0 ? ans("NO", "No modification in the agreed change plan matches the change text.") : ans("UNCLEAR", "More than one modification in the change plan matches.");
  }
  const storyItems = items.filter((i) => pack.structure.stories.some((s) => i.key.startsWith(`${s.key}#`)));
  const q1Hits = pack.structure.stories.map((s) => findHit(storyItems.filter((i) => i.key.startsWith(`${s.key}#`)), cyberWords, false));
  const epicLabels = pack.items.find((i) => i.key === `${pack.epicKey}#labels`);
  const cyberLabel = epicLabels !== undefined && /cybersecurity/i.test(epicLabels.text);
  const nCyber = q1Hits.filter((h) => h !== undefined).length;
  answers.Q1 = cyberLabel || (pack.structure.stories.length > 0 && nCyber === pack.structure.stories.length)
    ? ans("YES", "Every story is about security.", ...q1Hits.slice(0, 2))
    : nCyber === 0 ? ans("NO", "No story is about security only.") : ans("UNCLEAR", "Only some stories are about security.", ...q1Hits.slice(0, 1));
  const q2Hit = findHit(items, restoreWords, false);
  const contradiction = findHit(storyItems, contradictWords, false);
  answers.Q2 = q2Hit !== undefined && contradiction === undefined ? ans("YES", "Text says the change restores documented behavior.", q2Hit)
    : q2Hit !== undefined ? ans("UNCLEAR", "Text says it restores behavior but a story adds something new.", q2Hit, contradiction) : ans("NO", "Nothing says the change only returns the system to its cleared specification.");

  // Fail safe: a "NO" that points toward a letter to file must rest on recorded evidence (linked risks and stories),
  // never on the mere absence of keywords. With nothing recorded, the reader says UNCLEAR and a person answers.
  const hasRecord = pack.structure.risks.length > 0 && pack.structure.stories.length > 0;
  const noRecord = "No linked risks or stories are recorded, so the text alone cannot rule this out.";
  const changed = pack.structure.risks.filter((r) => r.changes.length > 0 || r.labels.includes("new-hazard"));
  const q31Cites = changed.flatMap((r) => r.changes.slice(0, 1).map((c) => ({ key: c.itemKey, quote: `Severity changed ${c.from} -> ${c.to}` })));
  answers["Q3A.1"] = pack.structure.risks.length === 0 ? ans("UNCLEAR", `No risk is linked to this change. ${noRecord}`)
    : changed.length > 0 ? ans("YES", "A linked risk changed in this release window. Proxy: a Severity edit stands in for a changed hazard.", ...q31Cites.slice(0, 2))
    : ans("NO", "No linked risk changed in this release window. Proxy: a Severity edit stands in for a changed hazard.");
  const serious = changed.filter((r) => atLeastSerious(r.severity));
  answers["Q3A.2"] = pack.structure.risks.length === 0 ? ans("UNCLEAR", `No risk is linked to this change. ${noRecord}`)
    : serious.length > 0 ? ans("YES", `Current severity is Serious or worse for ${serious.map((r) => r.key).join(", ")}.`, ...serious.slice(0, 2).map((r) => ({ key: `${r.key}#severity`, quote: `Severity: ${r.severity}` })))
    : ans("NO", "No changed risk is Serious or worse.");
  const unmitigated = serious.filter((r) => !r.labels.includes("mitigated-in-cleared"));
  answers["Q3A.3"] = pack.structure.risks.length === 0 ? ans("UNCLEAR", `No risk is linked to this change. ${noRecord}`)
    : unmitigated.length > 0 ? ans("YES", `No existing control in the cleared device is recorded for ${unmitigated.map((r) => r.key).join(", ")}.`, ...unmitigated.slice(0, 1).map((r) => ({ key: `${r.key}#labels`, quote: `Labels: ${r.labels.length === 0 ? "none" : r.labels.join(", ")}` })))
    : ans("NO", "Every serious changed risk is already mitigated in the cleared device.");
  const controlStories = pack.structure.stories.filter((s) => s.labels.includes("risk-control") && pack.structure.risks.some((r) => atLeastSerious(r.severity) && r.linkedFrom.includes(s.key)));
  const lexicon = findHit(items, riskControlWords, false);
  answers.Q3B = controlStories.length > 0 ? ans("YES", "A story is labelled risk-control and linked to a Serious risk.", ...controlStories.slice(0, 1).map((s) => ({ key: `${s.key}#labels`, quote: "Labels: risk-control" })))
    : lexicon !== undefined ? ans("UNCLEAR", "Text mentions risk controls but no story is labelled as one.", lexicon) : !hasRecord ? ans("UNCLEAR", `No risk control is recorded. ${noRecord}`) : ans("NO", "No new or changed risk control is recorded.");
  const q4 = findHit(items, clinicalTerms, true);
  answers.Q4 = q4 !== undefined ? ans("YES", "The change text touches clinical functionality.", q4) : !hasRecord ? ans("UNCLEAR", `Nothing in the text names dosing, alerts or the model. ${noRecord}`) : ans("NO", "The change text does not touch dosing, alerts or the model.");
  answers.SV = ans("UNCLEAR", "Section VI is attested by the regulatory lead.");
  return { answers, ...(matchedModId === undefined ? {} : { matchedModId }) };
}
