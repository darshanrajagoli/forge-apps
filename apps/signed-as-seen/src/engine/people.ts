import { hmacHex } from "@forge-core/core-common";

/** Pseudonymize an Atlassian account id before storing it in app data. */
export function pid(installKey: string, accountId: string): string {
  return hmacHex(installKey, `pid:${accountId}`);
}
