import { assessEpic, saveAssessment, type Assessment, type Ctx } from "../assess/service.js";
import { verifyQuote } from "../assess/verify.js";

interface Edit { node: string; answer?: "YES" | "NO"; rationale: string; quote?: { item: string; text: string } }

/** Seed wording only: each answer on the sample changes reads correctly to a regulatory reader. Outcomes never change (checked by the golden test). */
const edits: Record<number, Edit[]> = {
  22: [
    { node: "Q3A.1", rationale: "A linked risk (an exported PDF omitting units) was raised from Negligible to Minor in this release window. Priority stands in for severity in this sample." },
    { node: "Q3A.2", rationale: "No linked risk reached Serious or worse, so the harm is not significant." },
    { node: "Q4", rationale: "A read-only printable history. It does not change how doses are calculated, shown or alerted." },
  ],
  23: [{ node: "Q4", rationale: "A crash fix that restores documented behavior. It does not change dosing, alerts or the model." }],
  24: [{ node: "Q4", rationale: "Security hardening of the sync connection only; the change text says there is no change to dosing logic or the UI." }],
  25: [{ node: "Q4", rationale: "Display and accessibility settings; the change text says there is no change to dose calculation or alerts." }],
  27: [
    { node: "Q3A.3", rationale: "The linked risk (a wrong automatic correction dose) is Serious, and nothing in the sample records shows it is already controlled in the most recently cleared device." },
    { node: "Q4", answer: "YES", rationale: "The change makes the app suggest a correction dose by itself, which affects clinical functionality tied to the intended use.", quote: { item: "summary", text: "Automatic correction-bolus suggestion" } },
  ],
};

/** Assess a sample change with the keyword baseline, then apply the seed wording. */
export async function seedAssess(ctx: Ctx, epicKey: string, logicalId: number, fresh = false): Promise<Assessment> {
  const a = await assessEpic(ctx, epicKey, "Seed");
  if (fresh) { a.rev = 1; a.audit = a.audit.slice(-1); a.audit[0] = { ...(a.audit[0] as { at: string; by: string; event: string }), event: "Assessed (rev 1, keyword baseline)" }; }
  for (const e of edits[logicalId] ?? []) {
    const cur = a.answers[e.node];
    if (cur === undefined) continue;
    cur.rationale = e.rationale;
    if (e.answer !== undefined) cur.proposed = e.answer;
    if (e.quote !== undefined) {
      const c = { key: `${epicKey}#${e.quote.item}`, quote: e.quote.text };
      if (!verifyQuote(c, a.items).ok) throw new Error(`Seed quote not found in ${epicKey}: ${c.quote}`);
      cur.citations = [c];
      cur.citationState = "verified";
    }
  }
  await saveAssessment(ctx, a);
  return a;
}
