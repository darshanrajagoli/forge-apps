import { diffSnapshots } from "../engine/index.js";

export interface ShownChange { label: string; from: string; to: string }

function money(value: unknown): string {
  const n = Number(value);
  return Number.isFinite(n) ? `$${n.toLocaleString("en-US")}` : String(value ?? "");
}

type Snap = { fields?: Record<string, { label?: string; value?: unknown }>; assets?: { objectKey: string; attrs: Record<string, unknown> }[]; attachments?: { name: string }[] };

function indexed(s: Snap): unknown {
  const byIndex = (list: unknown[] | undefined): Record<string, unknown> => Object.fromEntries((list ?? []).map((item, i) => [String(i), item]));
  return { ...s, assets: byIndex(s.assets), attachments: byIndex(s.attachments) };
}

/** Turn a canonical-snapshot diff into plain-English changes. Raw bank numbers never exist in snapshots; only masks. */
export function humanDiff(before: unknown, after: unknown): ShownChange[] {
  const b = before as Snap;
  const a = after as Snap;
  const out: ShownChange[] = [];
  const seenBank = new Set<string>();
  for (const change of diffSnapshots(indexed(b), indexed(a))) {
    const field = /^fields\.([^.]+)\.value$/u.exec(change.field);
    if (field !== null) {
      const key = field[1] ?? "";
      const label = a.fields?.[key]?.label ?? b.fields?.[key]?.label ?? key;
      const fmt = key === "amount" ? money : (v: unknown) => String(v ?? "none");
      out.push({ label, from: fmt(change.from), to: fmt(change.to) });
      continue;
    }
    const asset = /^assets\.(\d+)\.attrs\.(.+?)(?:\.(hmac|mask|sensitive))?$/u.exec(change.field);
    if (asset !== null) {
      const index = Number(asset[1]);
      const attr = asset[2] ?? "";
      const part = asset[3];
      if (part === undefined) {
        out.push({ label: `Vendor ${attr.toLowerCase()}`, from: String(change.from ?? "none"), to: String(change.to ?? "none") });
        continue;
      }
      if (seenBank.has(`${index}.${attr}`)) continue;
      seenBank.add(`${index}.${attr}`);
      const mask = (s: Snap | undefined): string => String((s?.assets?.[index]?.attrs[attr] as { mask?: string } | undefined)?.mask ?? "none");
      const from = mask(b);
      const to = mask(a);
      out.push({ label: `Vendor ${attr.toLowerCase()}`, from, to: from === to ? `${to} (changed, same last 4 digits)` : to });
      continue;
    }
    if (change.field.startsWith("attachments")) {
      const names = (s: Snap): string => (s.attachments ?? []).map((x) => x.name).join(", ") || "none";
      if (!out.some((c) => c.label === "Attachments")) out.push({ label: "Attachments", from: names(b), to: names(a) });
      continue;
    }
    if (change.field === "issue" || change.field === "v") continue;
    out.push({ label: change.field, from: String(change.from ?? "none"), to: String(change.to ?? "none") });
  }
  return out;
}
