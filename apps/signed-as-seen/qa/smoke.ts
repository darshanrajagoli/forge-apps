/** M0 placeholder: live-site smoke is added with the seeded golden path. */
export interface SmokeStatus {
  ready: false;
  reason: "NOT_IMPLEMENTED";
}

/** Report that the live-site smoke harness is not available before M3. */
export function smokeStatus(): SmokeStatus {
  return { ready: false, reason: "NOT_IMPLEMENTED" };
}
