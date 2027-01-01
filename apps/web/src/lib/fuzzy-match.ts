// Duplicate-detection helpers shared by the AI import wizard (src/actions/import.ts)
// and the Diving Log logbook import (src/actions/dive-import.ts).

// Strips diacritics, punctuation, and extra whitespace for consistent comparison.
export function normalize(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^\w\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// The distance between two texts, or Infinity once it is sure to go over
// `max`: only the diagonal band that can still fit is computed.
export function levenshtein(a: string, b: string, max = Infinity): number {
  const m = a.length, n = b.length;
  if (Math.abs(m - n) > max) return Infinity;
  const dp: number[] = Array.from({ length: n + 1 }, (_, j) => (j <= max ? j : Infinity));
  for (let i = 1; i <= m; i++) {
    const from = Math.max(1, i - max);
    const to = Math.min(n, i + max);
    let prev = dp[from - 1];
    dp[from - 1] = from === 1 && i <= max ? i : Infinity;
    let best = dp[from - 1];
    for (let j = from; j <= to; j++) {
      const temp = dp[j];
      dp[j] = a[i - 1] === b[j - 1] ? prev : 1 + Math.min(prev, dp[j], dp[j - 1]);
      if (dp[j] < best) best = dp[j];
      prev = temp;
    }
    if (best > max) return Infinity;
  }
  return dp[n] <= max ? dp[n] : Infinity;
}

// "Act 01" and "Act 1" carry the same number; the order doesn't matter, as with words.
function numbersOf(normalized: string): string {
  return (normalized.match(/\d+/g) ?? []).map(Number).sort((a, b) => a - b).join(" ");
}

// A name ready to compare, so that one compared with many is normalized once.
export type ComparableName = { readonly text: string; readonly numbers: string };

// Sorts words before comparing so "Hotel Marriott" ≈ "Marriott Hotel",
// then applies Levenshtein for typos and minor AI variations.
export function comparableName(name: string): ComparableName {
  const text = normalize(name).split(" ").sort().join(" ");
  return { text, numbers: numbersOf(text) };
}

export function isSameName(a: ComparableName, b: ComparableName, threshold = 0.85): boolean {
  if (a.text === b.text) return true;
  // Two names that both carry numbers, and not the same ones, are two things:
  // "Act 01" and "Act 02" are one letter apart, but they aren't a typo.
  if (a.numbers && b.numbers && a.numbers !== b.numbers) return false;
  const maxLen = Math.max(a.text.length, b.text.length);
  // One more than what fits, so that rounding never decides: the comparison
  // with the threshold is the same as with the whole distance.
  const max = Math.ceil(maxLen * (1 - threshold)) + 1;
  return maxLen > 0 && 1 - levenshtein(a.text, b.text, max) / maxLen >= threshold;
}

export function isFuzzyMatch(a: string, b: string, threshold = 0.85): boolean {
  return isSameName(comparableName(a), comparableName(b), threshold);
}
