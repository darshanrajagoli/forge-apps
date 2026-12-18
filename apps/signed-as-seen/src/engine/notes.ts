export interface NoteFacts {
  amount: number;
  peerAmounts: number[];
  costCentre: string;
  newVendor?: boolean;
  bankChanged?: boolean;
  changedSinceServed?: boolean;
  overLimit?: boolean;
  authority?: number;
}

function median(values: number[]): number | null {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2 : sorted[middle] ?? null;
}

/** Produce short, deterministic review notes from already-computed facts. */
export function createNotes(facts: NoteFacts): string[] {
  const notes: string[] = [];
  const baseline = median(facts.peerAmounts);
  if (baseline !== null && facts.peerAmounts.length >= 3 && baseline > 0 && facts.amount >= baseline * 5) {
    const ratio = (facts.amount / baseline).toFixed(1).replace(/\.0$/u, "");
    const amountText = Number.isInteger(baseline) ? baseline.toLocaleString("en-US") : baseline.toLocaleString("en-US", { maximumFractionDigits: 2 });
    notes.push(`${ratio}x the ${facts.costCentre} median ($${amountText}).`);
  }
  if (facts.newVendor) notes.push("First request for this vendor.");
  if (facts.bankChanged) notes.push("Vendor bank account differs from the last approved request.");
  if (facts.changedSinceServed) notes.push("Changed since you first opened this packet.");
  if (facts.overLimit && facts.authority !== undefined) notes.push(`Exceeds your limit ($${facts.authority.toLocaleString("en-US")}).`);
  return notes.slice(0, 3);
}
