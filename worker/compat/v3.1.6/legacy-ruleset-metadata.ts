import type { RuleBucket, RulesetMetadata, RulesetSource } from '../../../shared';


const RULESET_METADATA_KEY = '_sing_sub';

const RULE_FIELDS = ['domain', 'domain_suffix', 'domain_keyword', 'domain_regex'] as const;
type RuleField = typeof RULE_FIELDS[number];

function emptyBucket(): RuleBucket {
  return { domain: [], domain_suffix: [], domain_keyword: [], domain_regex: [] };
}

function isPrivateHostname(hostname: string): boolean {
  const normalized = hostname.toLowerCase();
  if (normalized === 'localhost' || normalized.includes(':')) return true;
  const parts = normalized.split('.').map(Number);
  if (parts.length !== 4 || parts.some(Number.isNaN)) return false;
  const [a, b] = parts;
  return a === 0 || a === 10 || a === 127 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168);
}

function parsePublicJsonUrl(raw: string): URL {
  const url = new URL(raw);
  if (url.protocol !== 'https:' || url.username || url.password || url.hash || isPrivateHostname(url.hostname)) {
    throw new Error('Only public HTTPS rule-set URLs without credentials or fragments are allowed');
  }
  return url;
}

function normalizeRuleValue(value: unknown, field: RuleField): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${field} values must be non-empty strings`);
  if (field === 'domain_regex') return value.trim();

  let normalized = value.trim().toLowerCase();
  if (field === 'domain_keyword') return normalized;
  if (field === 'domain_suffix') normalized = normalized.replace(/^\.+/, '');
  if (!normalized || /[\s/:@]/.test(normalized)) throw new Error(`Invalid ${field} value: ${value}`);
  try {
    normalized = new URL(`http://${normalized}`).hostname;
  } catch {
    throw new Error(`Invalid ${field} value: ${value}`);
  }
  if (!normalized || normalized.length > 253 || normalized.split('.').some(label =>
    !label || label.length > 63 || !/^[a-z0-9-]+$/.test(label) || label.startsWith('-') || label.endsWith('-'))) {
    throw new Error(`Invalid ${field} value: ${value}`);
  }
  return normalized;
}

function values(value: unknown, field: RuleField): string[] {
  const list = typeof value === 'string' ? [value] : value;
  if (!Array.isArray(list)) throw new Error(`${field} must be a string or string array`);
  return list.map(item => normalizeRuleValue(item, field));
}

function mergeRuleBuckets(buckets: RuleBucket[]): RuleBucket {
  const merged = emptyBucket();
  const seen = {
    domain: new Set<string>(),
    domain_suffix: new Set<string>(),
    domain_keyword: new Set<string>(),
    domain_regex: new Set<string>(),
  };
  for (const bucket of buckets) {
    for (const field of RULE_FIELDS) {
      for (const value of bucket[field]) {
        const normalized = normalizeRuleValue(value, field);
        if (!seen[field].has(normalized)) {
          seen[field].add(normalized);
          merged[field].push(normalized);
        }
      }
    }
  }
  return merged;
}

export function readRulesetMetadata(content: string): RulesetMetadata {
  const document = JSON.parse(content) as Record<string, unknown>;
  if (!document || typeof document !== 'object' || Array.isArray(document)) throw new Error('Rule-set must be a JSON object');
  if (Object.keys(document).some(key => !['version', 'rules', RULESET_METADATA_KEY].includes(key))) {
    throw new Error('Rule-set has unsupported top-level fields');
  }
  const metadata = document[RULESET_METADATA_KEY];
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) throw new Error('_sing_sub metadata is required');
  const record = metadata as Record<string, unknown>;
  if (Object.keys(record).some(key => !['note', 'manual', 'sources'].includes(key))) throw new Error('Unsupported _sing_sub field');
  if (record.note !== undefined && typeof record.note !== 'string') throw new Error('_sing_sub.note must be a string');
  const manual = record.manual === undefined ? emptyBucket() : parseBucket(record.manual, 'manual');
  if (!Array.isArray(record.sources)) throw new Error('_sing_sub.sources must be an array');
  const sources = record.sources.map((source, index) => parseSource(source, index));
  if (new Set(sources.map(source => source.url)).size !== sources.length) throw new Error('Source URLs must be unique');
  return { note: record.note as string | undefined, manual, sources };
}

function parseBucket(value: unknown, label: string): RuleBucket {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${label} must be an object`);
  const record = value as Record<string, unknown>;
  if (Object.keys(record).some(key => !RULE_FIELDS.includes(key as RuleField))) throw new Error(`${label} has unsupported fields`);
  return mergeRuleBuckets([{
    domain: values(record.domain ?? [], 'domain'),
    domain_suffix: values(record.domain_suffix ?? [], 'domain_suffix'),
    domain_keyword: values(record.domain_keyword ?? [], 'domain_keyword'),
    domain_regex: values(record.domain_regex ?? [], 'domain_regex'),
  }]);
}

function parseSource(value: unknown, index: number): RulesetSource {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`source ${index + 1} must be an object`);
  const record = value as Record<string, unknown>;
  if (Object.keys(record).some(key => !['url', 'interval_hours', 'last_updated'].includes(key))) {
    throw new Error(`source ${index + 1} has unsupported fields`);
  }
  if (typeof record.url !== 'string') throw new Error(`source ${index + 1} URL is required`);
  const url = parsePublicJsonUrl(record.url).toString();
  if (![0, 24, 168, 720, 8760].includes(record.interval_hours as number)) throw new Error(`source ${index + 1} has invalid interval`);
  if (record.last_updated !== undefined && typeof record.last_updated !== 'string') throw new Error(`source ${index + 1} has invalid timestamp`);
  return { url, interval_hours: record.interval_hours as number, last_updated: record.last_updated as string | undefined };
}
