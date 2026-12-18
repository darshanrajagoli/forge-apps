/** Clock abstraction used to keep time dependent code testable. */
export interface Clock {
  now(): Date;
}

/** System clock for runtime adapters. */
export const systemClock: Clock = { now: () => new Date() };

/** Fixed clock for deterministic tests. */
export function fixedClock(iso: string): Clock {
  const instant = new Date(iso);
  if (Number.isNaN(instant.getTime())) throw new Error("Invalid fixed clock date");
  return { now: () => new Date(instant) };
}
