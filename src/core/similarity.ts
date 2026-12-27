import { normalizeIdentityValue } from "./canonical";

export function levenshteinDistance(left: string, right: string): number {
  if (left === right) return 0;
  if (!left.length) return right.length;
  if (!right.length) return left.length;
  const previous = Array.from({ length: right.length + 1 }, (_, index) => index);
  const current = new Array<number>(right.length + 1);

  for (let leftIndex = 1; leftIndex <= left.length; leftIndex += 1) {
    current[0] = leftIndex;
    for (let rightIndex = 1; rightIndex <= right.length; rightIndex += 1) {
      const substitution = previous[rightIndex - 1] + (left[leftIndex - 1] === right[rightIndex - 1] ? 0 : 1);
      current[rightIndex] = Math.min(previous[rightIndex] + 1, current[rightIndex - 1] + 1, substitution);
    }
    for (let index = 0; index < current.length; index += 1) previous[index] = current[index];
  }
  return previous[right.length];
}

export function normalizedSimilarity(left: string, right: string): number {
  const normalizedLeft = normalizeIdentityValue(left).replace(/-/g, " ");
  const normalizedRight = normalizeIdentityValue(right).replace(/-/g, " ");
  const maxLength = Math.max(normalizedLeft.length, normalizedRight.length);
  if (maxLength === 0) return 1;
  return 1 - levenshteinDistance(normalizedLeft, normalizedRight) / maxLength;
}
