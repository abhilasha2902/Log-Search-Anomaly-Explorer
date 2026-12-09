import { parseQuery } from "../search/parseQuery.js";
import { QueryError, type ParsedQuery } from "../search/types.js";

const DAY_MS = 86_400_000;

/**
 * Parses an alert rule's search string (same syntax as the explorer). `from:` and `to:` are not
 * allowed: the rule's window decides the time range. Throws QueryError for bad input.
 */
export function parseRuleQuery(query: string, startParam: number): ParsedQuery {
  // `now` only matters for from:/to:, which are rejected below, so any date works here.
  const parsed = parseQuery(query, { now: new Date(0), startParam, maxRangeMs: DAY_MS });
  if (parsed.filters.from !== null || parsed.filters.to !== null) {
    throw new QueryError("an alert rule cannot use from: or to:; its window sets the time range");
  }
  return parsed;
}
