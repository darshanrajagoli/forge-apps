import { invoke } from "@forge/bridge";

type Child = Node | string | null | undefined | false;
/** Tiny element builder. Text goes in as text nodes only, so nothing a user typed is ever parsed as HTML. */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, unknown> = {}, ...kids: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === false) continue;
    if (k === "class") el.className = String(v);
    else if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v as EventListener);
    else if (k in el) (el as unknown as Record<string, unknown>)[k] = v;
    else el.setAttribute(k, String(v));
  }
  for (const kid of kids) if (kid !== null && kid !== undefined && kid !== false) el.append(kid);
  return el;
}

export interface Reply { ok?: boolean; code?: string; message?: string; [k: string]: any } // eslint-disable-line @typescript-eslint/no-explicit-any
export async function call(name: string, payload: Record<string, unknown> = {}): Promise<Reply> {
  try { return (await invoke(name, payload)) as Reply; } catch { return { ok: false, code: "UNAVAILABLE", message: "Could not reach the app. Try again." }; }
}

export const DISCLAIMER = "Decision support. The certificated person decides. Fictional sample data modelled on the FAA's public master list format; not for operational use.";
export const STATUS_TEXT = { GREEN: "Green: can fly", AMBER: "Amber: deadline", RED: "Red: Not released" } as const;
export const STATUS_ICON = { GREEN: "\u2713", AMBER: "\u25B2", RED: "\u2716" } as const;

export function chip(status: "GREEN" | "AMBER" | "RED"): HTMLElement {
  return h("span", { class: `chip ${status}` }, `${STATUS_ICON[status]} ${STATUS_TEXT[status]}`);
}

export function errorBox(message: string, retry?: () => void): HTMLElement {
  return h("div", { class: "card", role: "alert" }, h("p", { class: "err" }, message), retry ? h("button", { onclick: retry }, "Retry") : null);
}

export function copyButton(text: string): HTMLElement {
  const b = h("button", { type: "button" }, "Copy");
  b.addEventListener("click", () => { void navigator.clipboard?.writeText(text).then(() => { b.textContent = "Copied"; }, () => { b.textContent = "Select and copy"; }); });
  return b;
}

export function savedName(): string { try { return localStorage.getItem("sqd.name") ?? ""; } catch { return ""; } }
export function saveName(v: string): void { try { localStorage.setItem("sqd.name", v); } catch { /* storage may be blocked */ } }
