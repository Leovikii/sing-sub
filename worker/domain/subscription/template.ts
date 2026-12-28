import { parseStrictJson } from '../../../shared/strict-json';
import { isPureAssetContent, type JsonAsset } from '../../../shared';

export class InvalidRemoteTemplateError extends Error {
  constructor() { super('REMOTE_INVALID'); }
}

const CORE_SECTIONS = [
  'outbounds', 'route', 'dns', 'inbounds', 'experimental', 'log',
  'ntp', 'endpoints', 'services', 'certificate', 'http_clients',
] as const;
const OBJECT_SECTIONS = ['dns', 'route', 'log', 'experimental', 'ntp', 'certificate'] as const;
const ARRAY_SECTIONS = ['inbounds', 'outbounds', 'endpoints', 'services', 'http_clients'] as const;

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const isNonEmptyString = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0;

// Validate standard sing-box JSON structure without locking out new top-level keys or fields.
export function parseRemoteTemplate(raw: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = parseStrictJson(raw.replace(/^\uFEFF/, ''));
  } catch {
    throw new InvalidRemoteTemplateError();
  }
  if (!isPlainObject(parsed) || !isPureAssetContent(parsed as JsonAsset['content'])) {
    throw new InvalidRemoteTemplateError();
  }
  if (!CORE_SECTIONS.some(key => Object.hasOwn(parsed, key))) {
    throw new InvalidRemoteTemplateError();
  }
  for (const key of OBJECT_SECTIONS) {
    if (Object.hasOwn(parsed, key) && !isPlainObject(parsed[key])) {
      throw new InvalidRemoteTemplateError();
    }
  }
  for (const key of ARRAY_SECTIONS) {
    if (Object.hasOwn(parsed, key) && !Array.isArray(parsed[key])) {
      throw new InvalidRemoteTemplateError();
    }
  }
  if (Array.isArray(parsed.inbounds)) {
    for (const item of parsed.inbounds) {
      if (!isPlainObject(item) || !isNonEmptyString(item.type)) {
        throw new InvalidRemoteTemplateError();
      }
    }
  }
  if (Array.isArray(parsed.outbounds)) {
    const tags = new Set<string>();
    for (const item of parsed.outbounds) {
      if (!isPlainObject(item) || !isNonEmptyString(item.type) || !isNonEmptyString(item.tag)) {
        throw new InvalidRemoteTemplateError();
      }
      if (tags.has(item.tag)) throw new InvalidRemoteTemplateError();
      tags.add(item.tag);
    }
  }
  return parsed;
}
