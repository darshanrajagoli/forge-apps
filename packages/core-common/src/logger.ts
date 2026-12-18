type LogLevel = "info" | "warn" | "error";
type Fields = Record<string, unknown>;

const sensitiveKey = /token|authorization|email|account.?name|display.?name|(^|[._-])name($|[._-])|(^|[._-])body($|[._-])|issue.?body|description|comment/i;
const emailPattern = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;

function redact(value: unknown, key = ""): unknown {
  if (sensitiveKey.test(key)) return "[REDACTED]";
  if (typeof value === "string") {
    const safe = value.replace(emailPattern, "[REDACTED_EMAIL]");
    return safe.length > 500 ? `${safe.slice(0, 500)}…[truncated]` : safe;
  }
  if (Array.isArray(value)) return value.map((child) => redact(child));
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([childKey, child]) => [childKey, redact(child, childKey)]));
  }
  return value;
}

function write(level: LogLevel, message: string, fields?: Fields): void {
  const line = JSON.stringify(redact({ level, message, ...(fields === undefined ? {} : { fields }) }));
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.info(line);
}

/** JSON line logger that redacts user data and credentials. */
export const log = {
  info: (message: string, fields?: Fields): void => write("info", message, fields),
  warn: (message: string, fields?: Fields): void => write("warn", message, fields),
  error: (message: string, fields?: Fields): void => write("error", message, fields),
};
