import type { R2BucketPort } from './r2-workspace-store';

const GIB = 1024 ** 3;
const DEFAULT_WARNING_BYTES = GIB;

export interface R2BudgetConfig {
  warningBytes: number;
}

export type R2BudgetLevel = 'normal' | 'warning';

export interface R2UsageReport {
  totalBytes: number;
  objectCount: number;
  level: R2BudgetLevel;
}

export interface R2BudgetEnvironment {
  R2_WARNING_BYTES?: string;
}

function positiveInteger(value: string | undefined, fallback: number, label: string): number {
  if (value === undefined || value === '') return fallback;
  if (!/^\d+$/.test(value)) throw new Error(`Invalid ${label}`);
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) throw new Error(`Invalid ${label}`);
  return parsed;
}

export function r2BudgetConfigFromEnvironment(env: R2BudgetEnvironment): R2BudgetConfig {
  const warningBytes = positiveInteger(env.R2_WARNING_BYTES, DEFAULT_WARNING_BYTES, 'R2 warning budget');
  return { warningBytes };
}

export class R2UsageBudgetService {
  constructor(
    private readonly bucket: R2BucketPort,
    private readonly config: R2BudgetConfig,
    private readonly pageSize = 1000,
  ) {
    if (!Number.isSafeInteger(config.warningBytes) || config.warningBytes <= 0 ||
        !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 1000) {
      throw new Error('Invalid R2 usage budget configuration');
    }
  }

  async measure(): Promise<R2UsageReport> {
    let totalBytes = 0;
    let objectCount = 0;
    let cursor: string | undefined;
    do {
      const page = await this.bucket.list({ prefix: 'workspaces/', limit: this.pageSize, cursor });
      for (const object of page.objects) {
        objectCount += 1;
        totalBytes += object.size;
      }
      if (page.truncated && !page.cursor) throw new Error('R2 usage list cursor is missing');
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);

    return { totalBytes, objectCount, level: totalBytes >= this.config.warningBytes ? 'warning' : 'normal' };
  }
}
