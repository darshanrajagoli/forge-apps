export interface ChangeLine { label: string; from: string; to: string }

/** True when one of the changes is the vendor's bank account. */
export function bankAccountChanged(changes: readonly ChangeLine[]): boolean {
  return changes.some((c) => /bank/iu.test(c.label));
}

/** One short sentence naming what changed, for a refused workflow step (Jira shows it next to the button). */
export function refusalMessage(changes: readonly ChangeLine[]): string {
  const parts = changes.slice(0, 3).map((c) => `${c.label.replace(/\s*\(USD\)$/u, "")} changed from ${c.from} to ${c.to}`);
  const more = changes.length > 3 ? ` (and ${changes.length - 3} more)` : "";
  return `${parts.join("; ")}${more} after approval. Open the approval packet and approve again.`.slice(0, 280);
}

/** Jira writes offsets as +0000; make it a form every runtime parses. */
export function jiraTimeMs(value: string): number {
  // eslint-disable-next-line no-restricted-globals -- parsing a given timestamp, not reading the clock
  return Date.parse(value.replace(/([+-]\d{2})(\d{2})$/u, "$1:$2"));
}

export interface ChangelogItem { fieldId?: string; field?: string }
export interface ChangelogEntry { created: string; author?: { accountId?: string }; items: ChangelogItem[] }

/** Which material facts did this person change after the approval time? Amount and vendor come from the Jira changelog. */
export function changedByPerson(entries: readonly ChangelogEntry[], fieldIds: { amount: string; vendor: string }, accountId: string, sinceMs: number): { amount: boolean; vendor: boolean } {
  const out = { amount: false, vendor: false };
  for (const e of entries) {
    if (e.author?.accountId !== accountId) continue;
    const at = jiraTimeMs(e.created);
    if (Number.isFinite(sinceMs) && Number.isFinite(at) && at < sinceMs) continue;
    for (const item of e.items) {
      if (item.fieldId === fieldIds.amount) out.amount = true;
      if (item.fieldId === fieldIds.vendor) out.vendor = true;
    }
  }
  return out;
}

/** The sentence shown to an approver who changed the request themselves. */
export function sameHandMessage(what: { amount: boolean; vendor: boolean; bank: boolean }): string {
  const list = [what.amount ? "the amount" : "", what.vendor ? "the vendor" : "", what.bank ? "the vendor's bank account" : ""].filter((x) => x !== "");
  const text = list.length <= 1 ? (list[0] ?? "this request") : `${list.slice(0, -1).join(", ")} and ${list[list.length - 1]}`;
  return `You changed ${text} after the last approval, so someone else has to approve it.`;
}
