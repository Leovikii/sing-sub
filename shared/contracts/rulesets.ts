export interface RuleBucket {
  domain: string[];
  domain_suffix: string[];
  domain_keyword: string[];
  domain_regex: string[];
}

export interface RulesetSource {
  url: string;
  interval_hours: number;
  last_updated?: string;
}

export interface RulesetMetadata {
  note?: string;
  manual: RuleBucket;
  sources: RulesetSource[];
}
