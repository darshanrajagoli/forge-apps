/** Pure time helpers. All instants are epoch milliseconds; zones come from Intl (DST-safe). */
export const TZ = "America/Chicago";
const DAY_MS = 86_400_000;
export interface LocalParts { y: number; m: number; d: number; h: number; mi: number; s: number }

/** Days since 1970-01-01 for a civil date (proleptic Gregorian). */
export function civilToDays(y: number, m: number, d: number): number {
  const yy = m <= 2 ? y - 1 : y;
  const era = Math.floor(yy / 400);
  const yoe = yy - era * 400;
  const doy = Math.floor((153 * (m + (m > 2 ? -3 : 9)) + 2) / 5) + d - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}

/** Inverse of civilToDays. */
export function daysToCivil(z0: number): { y: number; m: number; d: number } {
  const z = z0 + 719468;
  const era = Math.floor(z / 146097);
  const doe = z - era * 146097;
  const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const d = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const m = mp < 10 ? mp + 3 : mp - 9;
  return { y: yoe + era * 400 + (m <= 2 ? 1 : 0), m, d };
}

const formatters = new Map<string, Intl.DateTimeFormat>();
function parts(tz: string): Intl.DateTimeFormat {
  let f = formatters.get(tz);
  if (f === undefined) {
    f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" });
    formatters.set(tz, f);
  }
  return f;
}

/** Wall-clock fields of an instant in a zone. */
export function localParts(ms: number, tz = TZ): LocalParts {
  const out: Record<string, number> = {};
  for (const p of parts(tz).formatToParts(ms)) if (p.type !== "literal") out[p.type] = Number(p.value);
  return { y: out.year ?? 0, m: out.month ?? 0, d: out.day ?? 0, h: out.hour ?? 0, mi: out.minute ?? 0, s: out.second ?? 0 };
}

function asUtcMs(p: LocalParts): number {
  return civilToDays(p.y, p.m, p.d) * DAY_MS + ((p.h * 60 + p.mi) * 60 + p.s) * 1000;
}

/** Instant for a wall-clock time in a zone. */
export function zonedToMs(p: LocalParts, tz = TZ): number {
  let guess = asUtcMs(p);
  for (let i = 0; i < 3; i += 1) {
    const offset = asUtcMs(localParts(guess, tz)) - guess;
    guess = asUtcMs(p) - offset;
  }
  return guess;
}

/** Local calendar date shifted by whole days. */
export function addCivilDays(p: { y: number; m: number; d: number }, n: number): { y: number; m: number; d: number } {
  return daysToCivil(civilToDays(p.y, p.m, p.d) + n);
}

/** Whole local calendar days from a to b (b - a), ignoring time of day. */
export function localDayDiff(a: number, b: number, tz = TZ): number {
  const pa = localParts(a, tz);
  const pb = localParts(b, tz);
  return civilToDays(pb.y, pb.m, pb.d) - civilToDays(pa.y, pa.m, pa.d);
}

/** Next instant (strictly after `after`) at a given local hour and minute. */
export function nextLocalTime(after: number, h: number, mi: number, tz = TZ): number {
  const base = localParts(after, tz);
  for (let n = 0; n < 3; n += 1) {
    const day = addCivilDays(base, n);
    const t = zonedToMs({ ...day, h, mi, s: 0 }, tz);
    if (t > after) return t;
  }
  return after + DAY_MS;
}

/** Local time of day as HH:mm. */
export function fmtTime(ms: number, tz = TZ): string {
  const p = localParts(ms, tz);
  return `${String(p.h).padStart(2, "0")}:${String(p.mi).padStart(2, "0")}`;
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** Local date like "Fri 12 Dec". */
export function fmtDay(ms: number, tz = TZ): string {
  const p = localParts(ms, tz);
  const dow = ((civilToDays(p.y, p.m, p.d) % 7) + 11) % 7;
  return `${WEEKDAYS[dow] ?? ""} ${p.d} ${MONTHS[p.m - 1] ?? ""}`;
}

/** Local date and time like "Fri 12 Dec 23:59". */
export function fmtDayTime(ms: number, tz = TZ): string {
  return `${fmtDay(ms, tz)} ${fmtTime(ms, tz)}`;
}

/** Parse an ISO date-time. Values with Z or an offset keep it; bare values are wall-clock time in the operator zone. */
export function parseDeparture(iso: string, tz = TZ): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})?$/i.exec(iso.trim());
  if (m === null) return null;
  if (m[7] !== undefined) {
    const t = globalThis.Date.parse(iso.trim().replace(/([+-]\d\d)(\d\d)$/, "$1:$2"));
    return Number.isFinite(t) ? t : null;
  }
  return zonedToMs({ y: Number(m[1]), m: Number(m[2]), d: Number(m[3]), h: Number(m[4]), mi: Number(m[5]), s: Number(m[6] ?? 0) }, tz);
}
