/** Strip control characters, trim and cap length. Agent and UI text is plain text only. */
export function cleanText(v: string, max: number): string {
  return [...v].map((c) => (c.charCodeAt(0) < 32 ? " " : c)).join("").trim().slice(0, max);
}
