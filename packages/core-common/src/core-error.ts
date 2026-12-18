/** Error type for expected platform and input failures. */
export class CoreError extends Error {
  readonly code: string;
  readonly retriable: boolean;
  readonly hint?: string;
  readonly details?: unknown;
  readonly status?: number;

  constructor(o: { code: string; message: string; retriable?: boolean; hint?: string; details?: unknown; status?: number } | string, message?: string) {
    const options = typeof o === "string" ? { code: o, message: message ?? o } : o;
    super(options.message);
    this.name = "CoreError";
    this.code = options.code;
    this.retriable = options.retriable ?? false;
    if (options.hint !== undefined) this.hint = options.hint;
    if (options.details !== undefined) this.details = options.details;
    if (options.status !== undefined) this.status = options.status;
  }
}

/** Discriminated result for expected failures. */
export type Result<T, E = CoreError> = { ok: true; value: T } | { ok: false; error: E };
