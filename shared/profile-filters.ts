import type { FilterAction } from './schemas/profile.schema';

export type FilterNode = Record<string, unknown> & { tag: string };

export function filterKeywords(keyword: string): string[] {
  return keyword.split(/[,，]/).map(value => value.trim()).filter(Boolean);
}

export function readFilterNodes(data: unknown, direction: 'inbounds' | 'outbounds'): FilterNode[] {
  const record = data && typeof data === 'object' && !Array.isArray(data) ? data as Record<string, unknown> : undefined;
  const values = record ? record[direction] ?? (record.type && record.tag ? [record] : []) : data;
  if (!Array.isArray(values)) return [];
  return values.filter((value): value is FilterNode =>
    value && typeof value === 'object' && !Array.isArray(value) && typeof value.tag === 'string' && value.tag.length > 0);
}

export function applyFilters<T extends FilterNode>(nodes: T[], filters: FilterAction[]): T[] {
  let result = nodes;
  for (const { action, keyword } of filters) {
    const keywords = filterKeywords(keyword);
    if (keywords.length) {
      result = result.filter(node => keywords.some(value => node.tag.includes(value)) === (action === 'include'));
    }
  }
  return result;
}
