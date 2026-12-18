import { describe, expect, it } from 'vitest';
import {
  r2BudgetConfigFromEnvironment,
  R2UsageBudgetService,
} from '../../worker/infrastructure/r2/r2-usage-budget';
import { InMemoryR2Bucket } from '../fakes/in-memory-r2-bucket';

async function bucketWithObjects(): Promise<InMemoryR2Bucket> {
  const bucket = new InMemoryR2Bucket();
  await bucket.put('workspaces/workspace-1/head.json', '12345');
  await bucket.put('workspaces/workspace-1/revisions/revision-1.json', '1234567890');
  await bucket.put('workspaces/workspace-1/artifacts/srs/ruleset-1/hash.srs', new Uint8Array(20));
  await bucket.put('workspaces/workspace-1/jobs/job-1.json', '1234567');
  await bucket.put('workspaces/workspace-1/private/credentials.json', '123');
  return bucket;
}

describe('R2 usage budget', () => {
  it('parses defaults and validated environment overrides', () => {
    expect(r2BudgetConfigFromEnvironment({})).toEqual({ warningBytes: 1024 ** 3 });
    const legacy = { R2_WARNING_BYTES: '200', R2_HISTORY_PAUSE_BYTES: 'invalid' };
    expect(r2BudgetConfigFromEnvironment(legacy)).toEqual({ warningBytes: 200 });
    expect(() => r2BudgetConfigFromEnvironment({ R2_WARNING_BYTES: '0' })).toThrow();
  });

  it.each([46, 45, 44])('counts paginated objects against threshold %i', async warningBytes => {
    const service = new R2UsageBudgetService(await bucketWithObjects(), { warningBytes }, 2);
    await expect(service.measure()).resolves.toEqual({
      totalBytes: 45, objectCount: 5, level: warningBytes > 45 ? 'normal' : 'warning',
    });
  });
});
