// TEMP-COMPAT[B3-15][remove-before=3.2.0] Beta migration only. Remove after verified v6 cutover.
import { describe, expect, it, vi, afterEach } from 'vitest';
import worker from '../../worker';
import type { Env } from '../../worker/types';
import { accessAssertion, accessBindings, stubAccessKeys } from '../fakes/cloudflare-access';
import { canonicalJson, sha256Hex } from '../../worker/domain/revisions/canonical-json';
import { r2ObjectKeys } from '../../worker/infrastructure/r2/r2-object-keys';
import { R2WorkspaceStore, MigrationPendingError } from '../../worker/infrastructure/r2/r2-workspace-store';
import { R2PrivateMetadataStore } from '../../worker/infrastructure/r2/r2-private-metadata-store';
import { InMemoryR2Bucket } from '../fakes/in-memory-r2-bucket';

const workspace = 'primary';
const path = 'sing-sub/nodes/remote.json';
const head = r2ObjectKeys.head(workspace);
const credentials = r2ObjectKeys.privateCredentials(workspace);
const checks = r2ObjectKeys.remoteChecks(workspace);
const previous = r2ObjectKeys.legacyRevision(workspace, 'old');
const time = '2026-11-11T00:00:00.000Z';

async function fixture() {
  stubAccessKeys();
  const bucket = new InMemoryR2Bucket();
  const store = new R2WorkspaceStore(bucket);
  const secret = 'test-signing-secret-for-v5-migration-only';
  const vault = new R2PrivateMetadataStore(bucket, secret);
  const bindingId = crypto.randomUUID();
  const source = { url: 'https://fixture.example/token' };
  await vault.stage(workspace, path, bindingId, source);
  const original = JSON.parse(await (await bucket.get(credentials))!.text());
  await bucket.put(credentials, JSON.stringify({ ...original, github: { pat: { ciphertext: 'unused' } } }));
  const remote = { enabled: false, intervalHours: 24, host: 'fixture.example', bindingId };
  await bucket.put(checks, JSON.stringify({ [bindingId]: { ...remote, lastCheckedAt: time } }));
  const raw = {
    schemaVersion: 5, workspaceId: workspace, revisionId: 'old', previousRevisionId: 'older', createdAt: time,
    profiles: [], assets: { nodes: { remote: { path, content: { outbounds: [] } } }, templates: {} },
    metadata: { schemaVersion: 1, entities: { [path]: { order: 1, note: 'keep', updatedAt: time,
      contentHash: 'a'.repeat(64), editor: { annotations: [], remoteSubscription: remote } } } },
    settings: { tokenVersion: 7, owner: 'owner', repo: 'repo' }, sync: { status: 'never' }, migration: {},
  };
  await bucket.put(previous, JSON.stringify(raw));
  await bucket.put(head, canonicalJson({ schemaVersion: 1, workspaceId: workspace, currentRevision: 'old',
    previousRevision: 'older', contentHash: await sha256Hex(canonicalJson(raw)), updatedAt: time }),
  { customMetadata: { tokenVersion: '7' } });
  const env = { WORKSPACE_BUCKET: bucket, SUBSCRIPTION_SIGNING_SECRET: secret, ...accessBindings } as unknown as Env;
  const bootstrap = async (authenticated = true) => worker.fetch(new Request('https://fixture.example/api/bootstrap', {
    headers: authenticated ? { 'Cf-Access-Jwt-Assertion': await accessAssertion() } : {},
  }), env);
  const cron = () => worker.scheduled({ cron: '17 3 * * *' } as ScheduledController, env);
  return { bucket, store, secret, bindingId, vault, raw, source, bootstrap, cron };
}
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('one-time v5 migration', () => {
  it('uses only authenticated initialization, preserves an independent archive and original binding', async () => {
    const { bucket, store, bindingId, vault, raw, source, bootstrap, cron } = await fixture();
    const archived = new InMemoryR2Bucket();
    for (const { key, customMetadata } of (await bucket.list({ prefix: 'workspaces/', include: ['customMetadata'] })).objects) {
      await archived.put(key, await (await bucket.get(key))!.bytes(), { customMetadata });
    }
    const writes = vi.spyOn(bucket, 'put');
    expect((await bootstrap(false)).status).toBe(401);
    await cron();
    await expect(store.read(workspace)).rejects.toBeInstanceOf(MigrationPendingError);
    await expect(store.readHead(workspace)).rejects.toBeInstanceOf(MigrationPendingError);
    const before = await store.readForSubscription(workspace, async version => version === 7);
    expect(before?.revision).toBe('old');
    expect(writes).not.toHaveBeenCalled();
    const results = await Promise.all([bootstrap(), bootstrap()]);
    expect(results.map(r => r.status)).toEqual([200, 200]);
    const current = await store.read(workspace);
    expect(current.snapshot).toMatchObject({ schemaVersion: 6, previousRevisionId: null, settings: { tokenVersion: 7 } });
    expect(current.snapshot).not.toHaveProperty('sync');
    expect(current.snapshot.settings).not.toHaveProperty('owner');
    expect(current.snapshot.metadata.entities[path]).toEqual({ order: 1, note: 'keep', updatedAt: time,
      editor: { remoteSubscription: { bindingId, intervalHours: 0, host: 'fixture.example' } } });
    expect((await vault.observations(workspace))[bindingId]).toMatchObject({ intervalHours: 0, lastCheckedAt: time });
    expect(await vault.source(workspace, path, bindingId)).toEqual(source);
    expect(await (await bucket.get(credentials))!.text()).not.toContain('github');
    expect((await bucket.get(head))!.customMetadata).toEqual({ tokenVersion: '7' });
    expect(JSON.parse(await (await bucket.get(head))!.text()).previousRevision).toBeNull();
    await cron();
    expect(await (await bucket.get(previous))!.text()).toBe(JSON.stringify(raw));
    expect((await new R2WorkspaceStore(archived).readForSubscription(workspace, async v => v === 7))?.snapshot).toEqual(before?.snapshot);
    expect(await (await archived.get(credentials))!.text()).toContain('github');
    expect((await bootstrap()).status).toBe(200);
    expect((await store.read(workspace)).revision).toBe(current.revision);
  });

  it('resumes a failed private cleanup without publishing another revision after a lost response', async () => {
    const { bucket, bootstrap, store } = await fixture();
    const put = bucket.put.bind(bucket);
    let lost = false;
    const writes = vi.spyOn(bucket, 'put').mockImplementation(async (key, value, options) => {
      if (key === checks) return null;
      const result = await put(key, value, options);
      if (key === head && !lost) { lost = true; throw new Error('response lost'); }
      return result;
    });
    expect((await bootstrap()).status).toBe(409);
    const pending = JSON.parse(await (await bucket.get(head))!.text());
    await expect(store.read(workspace)).rejects.toBeInstanceOf(MigrationPendingError);
    writes.mockRestore();
    expect((await bootstrap()).status).toBe(200);
    expect((await store.read(workspace)).revision).toBe(pending.currentRevision);
  });

  it('refuses a corrupt old snapshot without editing the head', async () => {
    const { bucket, bootstrap } = await fixture();
    await bucket.put(previous, '{}');
    const writes = vi.spyOn(bucket, 'put');
    expect((await bootstrap()).status).toBe(500);
    expect(writes).not.toHaveBeenCalled();
  });
});
