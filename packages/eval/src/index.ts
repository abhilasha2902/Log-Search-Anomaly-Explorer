/**
 * Metrics for the AI parts of the project. Pure functions over plain data, so they are easy to
 * test and the API's eval script only has to collect the data and print the numbers.
 */

/** Share of cited ids that were really in the context the model was shown (1 = all grounded). */
export function citationValidity(cited: string[], contextIds: Set<string>): number | null {
  if (cited.length === 0) return null;
  return cited.filter((id) => contextIds.has(id)).length / cited.length;
}

/** 1 if one of the first `k` ranked labels equals `expected`, else 0. */
export function hitAtK(ranked: string[], expected: string, k: number): number {
  return ranked.slice(0, k).includes(expected) ? 1 : 0;
}

/** 1 / (position of the first correct label), or 0 when it is not in the list. */
export function reciprocalRank(ranked: string[], expected: string): number {
  const index = ranked.indexOf(expected);
  return index < 0 ? 0 : 1 / (index + 1);
}

export function mean(values: number[]): number | null {
  return values.length === 0 ? null : values.reduce((a, b) => a + b, 0) / values.length;
}

/** Precision and recall of found items against expected items, matched by `same`. */
export function precisionRecall<F, E>(
  found: F[],
  expected: E[],
  same: (f: F, e: E) => boolean,
): { precision: number | null; recall: number | null } {
  const truePositives = found.filter((f) => expected.some((e) => same(f, e))).length;
  const recalled = expected.filter((e) => found.some((f) => same(f, e))).length;
  return {
    precision: found.length === 0 ? null : truePositives / found.length,
    recall: expected.length === 0 ? null : recalled / expected.length,
  };
}

/** "0.83 (5/6)" style formatting for the report; "n/a" when there was nothing to measure. */
export function formatRatio(
  value: number | null,
  numerator?: number,
  denominator?: number,
): string {
  if (value === null) return "n/a";
  const fraction =
    numerator !== undefined && denominator !== undefined ? ` (${numerator}/${denominator})` : "";
  return `${value.toFixed(2)}${fraction}`;
}
