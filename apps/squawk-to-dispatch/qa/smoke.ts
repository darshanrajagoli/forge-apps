/** Smoke steps run by the orchestrator in the browser (see night/squawk.md UI-CHECK). Automated coverage lives in test/. */
export const smokeSteps = ["seed", "board 3 green 5 amber", "first squawk amber", "second squawk red", "rovo answer", "move the run"] as const;
