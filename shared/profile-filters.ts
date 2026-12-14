import type { FilterAction } from './schemas/profile.schema';

export type FilterNode = Record<string, unknown> & { tag: string };

export function filterKeywords(keyword: string): string[] {
  return keyword.split(/[,，]/).map(value => value.trim()).filter(Boolean);
}

export function readFilterNodes(data: unknown, direction: 'inbounds' | 'outbounds'): FilterNode[] {
  const record = data && typeof data === 'object' && !Array.isArray(data) ? data as Record<string, unknown> : undefined;
  const collection = record && ('inbounds' in record || 'outbounds' in record);
  const values = collection ? record[direction] : direction === 'inbounds' ? [] :
    record?.type && record.tag ? [record] : data;
  if (!Array.isArray(values)) return [];
  return values.filter((value): value is FilterNode =>
    value && typeof value === 'object' && !Array.isArray(value) && typeof value.tag === 'string' && value.tag.length > 0);
}

export function mergeFilterNodes(files: unknown[], direction: 'inbounds' | 'outbounds') {
  const nodes = new Map<string, FilterNode>();
  const duplicates = new Set<string>();
  for (const file of files) {
    for (const node of readFilterNodes(file, direction)) {
      if (nodes.has(node.tag)) duplicates.add(node.tag);
      else nodes.set(node.tag, node);
    }
  }
  return { nodes: [...nodes.values()], duplicates: [...duplicates] };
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
