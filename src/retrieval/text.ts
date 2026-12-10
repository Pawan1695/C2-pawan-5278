const STOP_WORDS = new Set(
  (
    "a about after all also am an and any are as at be been before but by can could did do does for from get got " +
    "had has have having how i if in into is it its just me my of on or our out should so some than that the their " +
    "them then there these they this those to up us was we were what when where which who whom whose why will with " +
    "would you your tell please explain give know long far soon fast quick quickly often allowed able much many " +
    "must need needs per"
  ).split(" "),
);

/** Lowercase alphanumeric tokens. Thousands separators are removed so "7,500" becomes "7500". */
export function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/(\d),(?=\d{3}\b)/g, "$1")
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length > 0);
}

/**
 * A small rule-based stemmer. It only has to make two forms of the same word agree
 * ("reimburse", "reimbursement", "reimbursed"), not produce dictionary words.
 */
export function stem(word: string): string {
  if (word.length <= 3 || /\d/.test(word)) return word;
  let result = word;

  if (result.length > 4 && result.endsWith("ies")) {
    result = `${result.slice(0, -3)}y`;
  } else if (result.length > 5 && result.endsWith("ing")) {
    result = result.slice(0, -3);
  } else if (result.length > 4 && result.endsWith("ed")) {
    result = result.slice(0, -2);
  } else if (result.length > 4 && result.endsWith("es") && !/[^aeiou]e$/.test(result.slice(0, -1))) {
    result = result.slice(0, -2);
  } else if (result.length > 3 && result.endsWith("s") && !/(ss|us|is)$/.test(result)) {
    result = result.slice(0, -1);
  }

  if (result.length > 6 && result.endsWith("ment")) result = result.slice(0, -4);
  else if (result.length > 5 && result.endsWith("al")) result = result.slice(0, -2);
  if (result.length > 3 && result.endsWith("e")) result = result.slice(0, -1);
  if (result.length > 3 && /([^aeiouls])\1$/.test(result)) result = result.slice(0, -1);
  return result;
}

export interface QueryTerms {
  /** Distinct non-stop words as typed (lowercase). The FTS index stems these itself. */
  words: string[];
  /** Distinct stems of those words. Used by the reranker. */
  stems: string[];
  /** Adjacent stem pairs from the original word order, for the phrase bonus. */
  bigrams: string[];
}

function contentTokens(text: string): string[] {
  return tokenize(text).filter((token) => !STOP_WORDS.has(token));
}

export function queryTerms(text: string): QueryTerms {
  const tokens = contentTokens(text);
  const stems = tokens.map(stem);
  const bigrams: string[] = [];
  for (let index = 0; index + 1 < stems.length; index += 1) bigrams.push(`${stems[index]} ${stems[index + 1]}`);
  return { words: [...new Set(tokens)], stems: [...new Set(stems)], bigrams: [...new Set(bigrams)] };
}

/** Everything the reranker needs to know about a chunk's vocabulary. */
export function vocabulary(text: string): { stems: Set<string>; bigrams: Set<string> } {
  const stems = contentTokens(text).map(stem);
  const bigrams = new Set<string>();
  for (let index = 0; index + 1 < stems.length; index += 1) bigrams.add(`${stems[index]} ${stems[index + 1]}`);
  return { stems: new Set(stems), bigrams };
}
