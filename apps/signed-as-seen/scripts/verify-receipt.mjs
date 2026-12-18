#!/usr/bin/env node
/* global process, console */
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const digest = (value) => createHash("sha256").update(value).digest("hex");
const canonical = (value) => {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(",")}}`;
  return JSON.stringify(value);
};

export function verify(rows) {
  const prior = new Map();
  for (const row of rows) {
    const expectedPrev = prior.get(row.issue_key) ?? digest(row.issue_key);
    if (row.prev_hash !== expectedPrev) return false;
    const payload = canonical({ issue_key: row.issue_key, event: row.event, hash: row.hash, actor: row.actor, detail: row.detail, created_at: row.created_at });
    if (row.row_hash !== digest(`${row.prev_hash}${payload}`)) return false;
    prior.set(row.issue_key, row.row_hash);
  }
  return true;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const path = process.argv[2];
  if (!path) { console.error("Usage: node verify-receipt.mjs <receipt-export.json>"); process.exitCode = 2; }
  else {
    const parsed = JSON.parse(await readFile(path, "utf8"));
    const rows = Array.isArray(parsed) ? parsed : parsed.receipts;
    if (!Array.isArray(rows)) { console.error("Receipt export must be an array or contain a receipts array"); process.exitCode = 2; }
    else if (!verify(rows)) { console.error("Receipt chain INVALID"); process.exitCode = 1; }
    else console.log("Receipt chain valid");
  }
}
