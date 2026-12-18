/* eslint-disable no-restricted-globals */
/** Parse an ISO or Jira timestamp to epoch milliseconds (NaN when unreadable). The only place that touches Date.parse. */
export function parseMs(value: string): number {
  return Date.parse(value);
}
