// Compare raw structured clones, including absent vs undefined fields and unrounded weights.
export function sameStoredValue(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (!left || !right || typeof left !== 'object' || typeof right !== 'object' || Array.isArray(left) !== Array.isArray(right)) return false;
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length && keys.every(key => Object.hasOwn(right, key)
    && sameStoredValue((left as Record<string, unknown>)[key], (right as Record<string, unknown>)[key]));
}
