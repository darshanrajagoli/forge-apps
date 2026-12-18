import { canonicalJson, sha256Hex } from "../core.js";

export interface EvidenceItem { key: string; text: string }
export interface EvidenceHashInput {
  items: EvidenceItem[];
  structure: unknown;
  deviceId: string;
  pccpVersion: string;
  graphVersion: string;
}

/** Hash the canonical evidence and decision context, independent of item key order. */
export async function hashEvidence(input: EvidenceHashInput): Promise<string> {
  const items = [...input.items].sort((left, right) => left.key.localeCompare(right.key));
  return sha256Hex(canonicalJson({ items, structure: input.structure, deviceId: input.deviceId, pccpVersion: input.pccpVersion, graphVersion: input.graphVersion }));
}
