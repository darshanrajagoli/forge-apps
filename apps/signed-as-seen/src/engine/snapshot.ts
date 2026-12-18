import { canonicalJson, hmacHex, sha256Hex } from "@forge-core/core-common";

export type FieldType = "number" | "text" | "summary" | "select" | "user" | "adf" | "date" | "datetime" | "assets-reference";
export type SnapshotValue = string | number | boolean | null | { [key: string]: SnapshotValue } | SnapshotValue[];

export interface FieldInput {
  key: string;
  label: string;
  type: FieldType;
  value: unknown;
  multi?: boolean;
  sensitive?: boolean;
}

export interface SnapshotInput {
  issue: string;
  requestTypeId: string;
  fields: FieldInput[];
  assets?: { objectKey: string; attrs: Record<string, { value: unknown; sensitive?: boolean; hashed?: { hmac: string; mask: string } }> }[];
  attachments?: { id: string; name: string; size: number; sha256: string | null }[];
}

export interface CanonicalSnapshot {
  v: 1;
  issue: string;
  requestTypeId: string;
  fields: Record<string, { label: string; value: SnapshotValue }>;
  assets: { objectKey: string; attrs: Record<string, SnapshotValue> }[];
  attachments: { id: string; name: string; size: number; sha256: string | null }[];
}

export interface HashedSnapshot {
  snapshot: CanonicalSnapshot;
  canonical: string;
  hash: string;
}

function text(value: unknown): string {
  return String(value ?? "").normalize("NFC").trim();
}

function adfToText(value: unknown): string {
  if (typeof value === "string") return text(value);
  const paragraphs: string[] = [];
  let current: string[] = [];
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) { for (const child of node) visit(child); return; }
    if (node === null || typeof node !== "object") return;
    const record = node as Record<string, unknown>;
    if (record.type === "text" && typeof record.text === "string") current.push(record.text);
    if (record.type === "hardBreak") current.push("\n");
    if (record.type === "paragraph" || record.type === "heading") {
      visit(record.content);
      const str = current.join("").normalize("NFC").trim();
      if (str.length > 0) paragraphs.push(str);
      current = [];
      return;
    }
    visit(record.content);
  };
  visit(value);
  if (current.length > 0) {
    const str = current.join("").normalize("NFC").trim();
    if (str.length > 0) paragraphs.push(str);
  }
  return paragraphs.join("\n");
}

function scalar(type: FieldType, value: unknown, installKey: string): SnapshotValue {
  if (type === "number") {
    const number = typeof value === "number" ? value : Number(value);
    if (!Number.isFinite(number)) throw new TypeError("Invalid numeric field value");
    return Number(number.toString());
  }
  if (type === "select") {
    if (value !== null && typeof value === "object") {
      const option = value as Record<string, unknown>;
      return `${text(option.id)}:${text(option.value)}`;
    }
    return text(value);
  }
  if (type === "user") {
    const accountId = value !== null && typeof value === "object" ? (value as Record<string, unknown>).accountId : value;
    return hmacHex(installKey, `pid:${text(accountId)}`);
  }
  if (type === "adf") return adfToText(value);
  if (type === "date") return text(value).slice(0, 10);
  if (type === "datetime") {
    const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(Z|[+-]\d{2}:\d{2})$/u.exec(text(value));
    if (!match) throw new TypeError("Invalid datetime field value");
    let year = Number(match[1]);
    let month = Number(match[2]);
    let day = Number(match[3]);
    let hour = Number(match[4]);
    let minute = Number(match[5]);
    const second = Number(match[6]);
    const zone = match[7] ?? "Z";
    const offset = zone === "Z" ? 0 : (zone[0] === "+" ? 1 : -1) * (Number(zone.slice(1, 3)) * 60 + Number(zone.slice(4, 6)));
    minute -= offset;
    while (minute < 0) { minute += 60; hour -= 1; }
    while (minute >= 60) { minute -= 60; hour += 1; }
    const leap = (candidate: number): boolean => candidate % 4 === 0 && (candidate % 100 !== 0 || candidate % 400 === 0);
    const monthDays = (y: number, m: number): number => [31, leap(y) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1] ?? 0;
    while (hour < 0) { hour += 24; day -= 1; if (day < 1) { month -= 1; if (month < 1) { month = 12; year -= 1; } day = monthDays(year, month); } }
    while (hour >= 24) { hour -= 24; day += 1; if (day > monthDays(year, month)) { day = 1; month += 1; if (month > 12) { month = 1; year += 1; } } }
    return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}T${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}:${String(second).padStart(2, "0")}Z`;
  }
  if (type === "assets-reference") {
    if (value !== null && typeof value === "object") return text((value as Record<string, unknown>).objectKey ?? (value as Record<string, unknown>).key);
    return text(value);
  }
  return text(value);
}

function normalized(field: FieldInput, installKey: string): SnapshotValue {
  const values = field.multi && Array.isArray(field.value)
    ? field.value.map((value) => scalar(field.type, value, installKey)).sort((a, b) => canonicalJson(a).localeCompare(canonicalJson(b)))
    : scalar(field.type, field.value, installKey);
  if (field.sensitive) {
    const raw = text(field.value);
    return { sensitive: true, hmac: hmacHex(installKey, `val:${raw}`), mask: `••${raw.slice(-4)}` };
  }
  return field.multi && Array.isArray(values) ? values.map(String).join("|") : values;
}

function sensitiveAsset(value: unknown, installKey: string): SnapshotValue {
  const raw = text(value);
  return { sensitive: true, hmac: hmacHex(installKey, `val:${raw}`), mask: `••${raw.slice(-4)}` };
}

/** Build the v1 canonical snapshot and its content hash without retaining sensitive raw values. */
export async function buildSnapshot(input: SnapshotInput, installKey: string): Promise<HashedSnapshot> {
  const fields: CanonicalSnapshot["fields"] = {};
  for (const field of input.fields) fields[field.key] = { label: text(field.label), value: normalized(field, installKey) };
  const assets = (input.assets ?? []).map((asset) => {
    const attrs: Record<string, SnapshotValue> = {};
    for (const [label, attribute] of Object.entries(asset.attrs)) {
      attrs[label] = attribute.hashed !== undefined ? { sensitive: true, hmac: attribute.hashed.hmac, mask: attribute.hashed.mask } : attribute.sensitive ? sensitiveAsset(attribute.value, installKey) : text(attribute.value) as SnapshotValue;
    }
    return { objectKey: asset.objectKey, attrs };
  }).sort((a, b) => a.objectKey.localeCompare(b.objectKey));
  const attachments = (input.attachments ?? []).map((attachment) => ({ ...attachment, name: text(attachment.name) })).sort((a, b) => a.id.localeCompare(b.id));
  const snapshot: CanonicalSnapshot = { v: 1, issue: text(input.issue), requestTypeId: text(input.requestTypeId), fields, assets, attachments };
  const canonical = canonicalJson(snapshot);
  return { snapshot, canonical, hash: await sha256Hex(canonical) };
}

export { adfToText };
