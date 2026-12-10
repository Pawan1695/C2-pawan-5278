import { queryTerms } from "./text.js";

/** Turns text into a unit-length vector. Swap in a neural model here if one is available. */
export interface Embedder {
  embed(text: string): Float32Array;
}

const DIMENSIONS = 768;
const WORD_WEIGHT = 1;
const BIGRAM_WEIGHT = 0.6;
const NGRAM_WEIGHT = 0.25;

function fnv1a(text: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/**
 * Dependency-free embedder using signed feature hashing. Each feature is hashed to a bucket and a
 * sign (so collisions tend to cancel instead of add up). Features are stems, adjacent stem pairs
 * and character 3/4-grams, which keeps related word forms and small typos close together.
 */
export class HashingEmbedder implements Embedder {
  embed(text: string): Float32Array {
    const counts = new Map<string, number>();
    const add = (feature: string, weight: number): void => {
      counts.set(feature, (counts.get(feature) ?? 0) + weight);
    };

    const { words, stems, bigrams } = queryTerms(text);
    for (const stem of stems) add(`w|${stem}`, WORD_WEIGHT);
    for (const pair of bigrams) add(`b|${pair}`, BIGRAM_WEIGHT);
    for (const word of words) {
      const padded = `^${word}$`;
      for (const size of [3, 4]) {
        for (let start = 0; start + size <= padded.length; start += 1) {
          add(`n|${padded.slice(start, start + size)}`, NGRAM_WEIGHT);
        }
      }
    }

    const vector = new Float32Array(DIMENSIONS);
    for (const [feature, weight] of counts) {
      const hash = fnv1a(feature);
      const sign = (Math.imul(hash, 0x9e3779b1) >>> 31) === 0 ? 1 : -1;
      vector[hash % DIMENSIONS]! += sign * (1 + Math.log(weight + 1)) ;
    }

    let norm = 0;
    for (const value of vector) norm += value * value;
    norm = Math.sqrt(norm);
    if (norm > 0) for (let index = 0; index < vector.length; index += 1) vector[index]! /= norm;
    return vector;
  }
}

export function cosine(a: Float32Array, b: Float32Array): number {
  let dot = 0;
  const length = Math.min(a.length, b.length);
  for (let index = 0; index < length; index += 1) dot += a[index]! * b[index]!;
  return dot;
}
