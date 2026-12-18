import { canonicalJson, sha256Hex } from "@forge-core/core-common";

export interface ReceiptRow {
  issue_key: string;
  event: string;
  hash: string;
  actor: string;
  detail: unknown;
  prev_hash: string;
  row_hash: string;
  created_at: string;
}

export interface ReceiptInput {
  issueKey: string;
  event: string;
  hash: string;
  actor: string;
  detail: unknown;
  createdAt: string;
  prevHash?: string;
}

/** Create one tamper-evident receipt row, using the issue-specific genesis hash. */
export async function createReceipt(input: ReceiptInput): Promise<ReceiptRow> {
  const prevHash = input.prevHash ?? await sha256Hex(input.issueKey);
  const payload = canonicalJson({ issue_key: input.issueKey, event: input.event, hash: input.hash, actor: input.actor, detail: input.detail, created_at: input.createdAt });
  const rowHash = await sha256Hex(`${prevHash}${payload}`);
  return { issue_key: input.issueKey, event: input.event, hash: input.hash, actor: input.actor, detail: input.detail, prev_hash: prevHash, row_hash: rowHash, created_at: input.createdAt };
}

/** Validate a receipt chain in row order. */
export async function verifyReceiptChain(rows: ReceiptRow[]): Promise<boolean> {
  const priorByIssue = new Map<string, string>();
  for (const row of rows) {
    const expectedPrev = priorByIssue.get(row.issue_key) ?? await sha256Hex(row.issue_key);
    if (row.prev_hash !== expectedPrev) return false;
    const payload = canonicalJson({ issue_key: row.issue_key, event: row.event, hash: row.hash, actor: row.actor, detail: row.detail, created_at: row.created_at });
    if (row.row_hash !== await sha256Hex(`${row.prev_hash}${payload}`)) return false;
    priorByIssue.set(row.issue_key, row.row_hash);
  }
  return true;
}
