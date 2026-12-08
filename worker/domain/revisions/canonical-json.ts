export type KeyOrder = (left: string, right: string) => number;

export function compareCodePoints(left: string, right: string): number {
  for (let index = 0; index < Math.min(left.length, right.length);) {
    const a = left.codePointAt(index)!;
    const b = right.codePointAt(index)!;
    if (a !== b) return a - b;
    index += a > 0xffff ? 2 : 1;
  }
  return left.length - right.length;
}

export const compareLegacyKeys: KeyOrder = (left, right) => left.localeCompare(right);

function normalize(value: unknown, compare: KeyOrder): unknown {
  if (Array.isArray(value)) return value.map(entry => normalize(entry, compare));
  if (!value || typeof value !== 'object') return value;

  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => compare(left, right))
      .map(([key, entry]) => [key, normalize(entry, compare)]),
  );
}

export function canonicalJson(value: unknown, compare: KeyOrder = compareCodePoints): string {
  return JSON.stringify(normalize(value, compare));
}

export function canonicalPrettyJson(value: unknown, compare: KeyOrder = compareCodePoints): string {
  return `${JSON.stringify(normalize(value, compare), null, 2)}\n`;
}

export function orderedPrettyJson(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

export async function sha256Hex(value: string | Uint8Array): Promise<string> {
  const bytes = typeof value === 'string' ? new TextEncoder().encode(value) : value;
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function matchesCanonicalHash(value: unknown, expected: string): Promise<boolean> {
  return await sha256Hex(canonicalJson(value)) === expected ||
    await sha256Hex(canonicalJson(value, compareLegacyKeys)) === expected;
}
