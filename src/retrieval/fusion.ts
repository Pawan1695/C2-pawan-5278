export interface RankedList {
  ids: readonly string[];
  /** How much this list counts relative to the others. */
  weight: number;
}

/**
 * Weighted reciprocal rank fusion. A document's score is the sum over lists of
 * `weight / (k + rank)`, so only positions matter and raw scores never need to be comparable.
 * Returns ids ordered best first, with their fused scores.
 */
export function fuseRankings(lists: readonly RankedList[], k = 50): { id: string; score: number }[] {
  const scores = new Map<string, number>();
  for (const list of lists) {
    list.ids.forEach((id, position) => {
      scores.set(id, (scores.get(id) ?? 0) + list.weight / (k + position + 1));
    });
  }
  return [...scores.entries()]
    .map(([id, score]) => ({ id, score }))
    .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
}
