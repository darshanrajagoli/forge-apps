import { checkBeforePaid } from "./guard.js";
import { READY, hashBank, readLive } from "./live.js";
import type { SaaConfig } from "./live.js";
import { installKey } from "./platform.js";
import type { Deps } from "./platform.js";

/** One line of a payment file, as finance would send it to the bank: request key, amount, account number. */
export interface PayLine { line: number; key: string; amount: number; account: string }
export interface PayRow { line: number; key: string; pay: boolean; reason: string; amount: number }
export type PayFileResult =
  | { ok: true; rows: PayRow[]; pay: number; hold: number; payTotal: number; holdTotal: number }
  | { ok: false; message: string };

const MAX_LINES = 200;
const MAX_CHARS = 20000;
const usd = (n: number): string => `$${n.toLocaleString("en-US")}`;
const tail = (account: string): string => `••${account.slice(-4)}`;

/** Split one line on tab, else semicolon, else comma, keeping "quoted, values" whole (so "4,800" stays one amount). */
function splitRow(row: string): string[] {
  const sep = row.includes("\t") ? "\t" : row.includes(";") ? ";" : ",";
  const cells: string[] = [];
  let cur = "";
  let quoted = false;
  for (const ch of row) {
    if (ch === '"') quoted = !quoted;
    else if (ch === sep && !quoted) { cells.push(cur.trim()); cur = ""; }
    else cur += ch;
  }
  cells.push(cur.trim());
  return cells;
}

/** Read "KEY, amount, account" lines. Tabs, semicolons or commas (quote an amount like "4,800"); a header line and blank lines are skipped. */
export function parsePayFile(text: string): { lines: PayLine[]; bad: number[] } {
  const lines: PayLine[] = [];
  const bad: number[] = [];
  text.split(/\r?\n/u).forEach((raw, i) => {
    const row = raw.trim();
    if (row === "") return;
    const cells = splitRow(row);
    const amount = Number((cells[1] ?? "").replace(/[$\s]/gu, "").replace(/,/gu, ""));
    const account = (cells[2] ?? "").replace(/\s+/gu, "");
    if (cells.length < 3 || !/^[A-Za-z][A-Za-z0-9]*-\d+$/u.test(cells[0] ?? "") || !Number.isFinite(amount) || account === "") {
      if (i === 0) return; // a header line
      bad.push(i + 1);
      return;
    }
    lines.push({ line: i + 1, key: (cells[0] ?? "").toUpperCase(), amount, account });
  });
  return { lines, bad };
}

/**
 * Check a payment file against what was approved, line by line, before it goes to the bank.
 * A line is cleared only if the request is approved, the approval still matches what the approver saw,
 * and the file pays exactly that amount to exactly that bank account. Read-only: nothing is stored or changed,
 * and account numbers from the file are hashed in memory and never kept.
 */
export async function checkPayFile(deps: Deps, cfg: SaaConfig, text: string): Promise<PayFileResult> {
  if (text.length > MAX_CHARS) return { ok: false, message: `The file is too long. Check up to ${MAX_LINES} lines at a time.` };
  const { lines, bad } = parsePayFile(text);
  if (lines.length === 0 && bad.length === 0) return { ok: false, message: "Paste the payment file first: one line per payment, with the request key, the amount and the account number." };
  if (lines.length > MAX_LINES) return { ok: false, message: `The file has ${lines.length} payments. Check up to ${MAX_LINES} at a time.` };
  const key = await installKey(deps);
  const seen = new Set<string>();
  const rows: PayRow[] = bad.map((line) => ({ line, key: "", pay: false, amount: 0, reason: "Could not read this line. Use: request key, amount, account number." }));
  for (const p of lines) {
    const hold = (reason: string): void => { rows.push({ line: p.line, key: p.key, pay: false, amount: p.amount, reason }); };
    if (!p.key.startsWith(`${cfg.projectKey}-`)) { hold(`Not a request in ${cfg.projectKey}, so nobody approved it here.`); continue; }
    if (seen.has(p.key)) { hold("This request is already in the file once. It would be paid twice."); continue; }
    seen.add(p.key);
    const live = await readLive(deps, cfg, p.key);
    if ("error" in live) { hold("Could not read this request, so it cannot be cleared."); continue; }
    if (live.status !== READY) { hold(`Not approved. The request is in "${live.status}".`); continue; }
    const still = await checkBeforePaid(deps, cfg, p.key);
    if (!still.ok) { hold(still.message); continue; }
    if (p.amount !== live.amount) { hold(`The file pays ${usd(p.amount)}. The approver approved ${usd(live.amount)}.`); continue; }
    if (live.bankHmac === undefined || live.vendor === null) { hold("The approved vendor has no bank account on record."); continue; }
    if (hashBank(key, p.account).bankHmac !== live.bankHmac) { hold(`The file pays account ${tail(p.account)}. The approver saw ${live.vendor.bankMask}.`); continue; }
    rows.push({ line: p.line, key: p.key, pay: true, amount: p.amount, reason: `Matches the approval: ${usd(live.amount)} to ${live.vendor.name} ${live.vendor.bankMask}.` });
  }
  rows.sort((a, b) => a.line - b.line);
  const sum = (pay: boolean): number => rows.filter((r) => r.pay === pay).reduce((s, r) => s + r.amount, 0);
  return { ok: true, rows, pay: rows.filter((r) => r.pay).length, hold: rows.filter((r) => !r.pay).length, payTotal: sum(true), holdTotal: sum(false) };
}
