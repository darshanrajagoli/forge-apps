/** Normalise a summary field to a plain string. */
export function adfToTextSafe(value: unknown): string { return typeof value === "string" ? value : ""; }
