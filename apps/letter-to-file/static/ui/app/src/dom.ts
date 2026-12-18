/* eslint-disable */
// @ts-nocheck
/* eslint-disable */
export type Child = Node | string | null | undefined | false;
export function h(tag: string, attrs: Record<string, any> = {}, ...kids: Child[]): HTMLElement {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === "disabled" || k === "checked") (el as any)[k] = true;
    else el.setAttribute(k, v === true ? "" : String(v));
  }
  for (const kid of kids) if (kid !== null && kid !== undefined && kid !== false) el.append(kid);
  return el;
}
export function fill(el: HTMLElement, ...kids: Child[]): void { el.replaceChildren(...(kids.filter((k) => k !== null && k !== undefined && k !== false) as Node[])); }
export const root = (): HTMLElement => document.getElementById("root") as HTMLElement;
export function mount(...kids: Child[]): void { const r = root(); r.replaceChildren(...(kids.filter(Boolean) as Node[])); }
export const DISCLAIMER = "Decision support. The regulatory lead decides. Fictional sample devices. Not an FDA-validated system; no 21 CFR Part 11 claim.";
export const footer = (): HTMLElement => h("div", { class: "footer muted" }, DISCLAIMER);

export const OUTCOME_TEXT: Record<string, [string, string, string]> = {
  LETTER_TO_FILE: ["Letter to file", "green", "✓"],
  CYBERSECURITY_ONLY: ["Letter to file (security only)", "green", "✓"],
  WITHIN_PCCP: ["Within the agreed change plan", "blue", "◆"],
  NEEDS_510K: ["Needs 510(k) review", "red", "▲"],
  INCOMPLETE: ["Needs your answers", "grey", "?"],
};
export function badge(outcome: string | undefined, outside = false, changed = false): HTMLElement {
  if (changed) return h("span", { class: "badge grey" }, "? Needs a new check");
  const [text, color, icon] = OUTCOME_TEXT[outcome ?? ""] ?? ["Not assessed yet", "grey", "·"];
  return h("span", { class: `badge ${color}` }, `${icon} ${text}`, outside ? " · outside the agreed plan" : "");
}
const CHIPS: Record<string, [string, string]> = {
  none: ["Not assessed yet", ""], awaiting_attestation: ["Waiting for FDA's extra checks", "amber"], awaiting_ra: ["Waiting for a decision", "amber"],
  in_review: ["Decision in progress", "amber"], approved: ["Decided", "ok"], stale: ["Changed since checked", "amber"],
};
export function chip(state: string, by?: string): HTMLElement | null {
  if (state === "none") return null; // the badge already says "Not assessed yet"
  const [text, cls] = CHIPS[state] ?? [state, ""];
  return h("span", { class: `chip ${cls}` }, state === "approved" && by ? `${text} by ${by}` : text);
}
