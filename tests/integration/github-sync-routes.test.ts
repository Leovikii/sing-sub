import { accessAssertion, accessBindings, stubAccessKeys } from '../fakes/cloudflare-access';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AssetSnapshot, FileContent, SyncOperationResult, WorkspaceSnapshot } from '../../shared';
import worker from '../../worker/index';
import type { Env } from '../../worker/types';
import { R2WorkspaceStore } from '../../worker/infrastructure/r2/r2-workspace-store';
import { R2PrivateMetadataStore } from '../../worker/infrastructure/r2/r2-private-metadata-store';
import { InMemoryR2Bucket } from '../fakes/in-memory-r2-bucket';

function snapshot(): WorkspaceSnapshot {
  return {
    schemaVersion: 5,
    workspaceId: 'primary',
    revisionId: 'revision-1',
    previousRevisionId: null,
    createdAt: '2026-07-15T05:00:00.000Z',
    settings: { userLogin: 'Administrator', userAvatar: '', tokenVersion: 1 },
    profiles: [{
      name: 'default', note: 'local', templateUrl: '', nodesPaths: [],
      rules: [], inboundRules: [], order: 0,
    }],
    assets: { nodes: {}, templates: {} },
    metadata: { schemaVersion: 1, entities: {} },
    sync: { status: 'never' },
  };
}

function environment(bucket: InMemoryR2Bucket): Env {
  return {
    WORKSPACE_BUCKET: bucket,
    ...accessBindings,
    SUBSCRIPTION_SIGNING_SECRET: 'subscription-secret-with-at-least-32-bytes',
  } as unknown as Env;
}

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

async function data<T>(response: Response): Promise<T> {
  return (await response.json() as { data: T }).data;
}



class StatefulGitHub {
  seedMetadata() {
    this.managed.set('sing-sub/metadata.json', JSON.stringify({ schemaVersion: 1, entities: {} }));
  }
  private commitNumber = 1;
  private treeNumber = 1;
  private blobNumber = 1;
  private currentCommit = 'commit-1';
  private currentTree = 'tree-1';
  private managed = new Map<string, string>();
  private pendingManaged: Map<string, string> | null = null;
  private pendingTree: string | null = null;
  readonly requests: Array<{ path: string; method: string; body?: string }> = [];
  commitCreates = 0;

  readonly fetch: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const path = url.pathname.replace('/repos/owner/private-data', '');
    const method = init?.method || 'GET';
    this.requests.push({ path, method, ...(init?.body ? { body: String(init.body) } : {}) });
    if (path === '' && method === 'GET') {
      return json({
        private: true,
        archived: false,
        disabled: false,
        default_branch: 'main',
        full_name: 'owner/private-data',
        size: 1,
        permissions: { push: true },
      });
    }
    if (path === '/git/ref/heads/main' && method === 'GET') return json({ object: { sha: this.currentCommit } });
    if (path === `/git/commits/${this.currentCommit}` && method === 'GET') {
      return json({ tree: { sha: this.currentTree } });
    }
    if (path === `/git/trees/${this.currentTree}` && method === 'GET' && url.searchParams.get('recursive') === '1') {
      const tree = [
        { path: 'README.md', type: 'blob', sha: 'a'.repeat(40), size: 10 },
        ...Array.from(this.managed.entries()).map(([managedPath, content]) => {
          const sha = (this.blobNumber++).toString(16).padStart(40, '0');
          this.blobs.set(sha, content);
          return { path: managedPath, type: 'blob', sha, size: Buffer.byteLength(content) };
        }),
      ];
      return json({ truncated: false, tree });
    }
    if (path.startsWith('/git/blobs/') && method === 'GET') {
      const content = this.blobs.get(path.slice('/git/blobs/'.length));
      return content === undefined
        ? json({}, 404)
        : json({ encoding: 'base64', content: Buffer.from(content).toString('base64'), size: Buffer.byteLength(content) });
    }
    if (path === '/git/trees' && method === 'POST') {
      const body = JSON.parse(String(init?.body)) as { tree: Array<{ path: string; content?: string; sha?: null }> };
      const next = new Map(this.managed);
      for (const entry of body.tree) {
        if (entry.sha === null) next.delete(entry.path);
        else if (typeof entry.content === 'string') next.set(entry.path, entry.content);
      }
      this.treeNumber += 1;
      this.pendingTree = `tree-${this.treeNumber}`;
      this.pendingManaged = next;
      return json({ sha: this.pendingTree }, 201);
    }
    if (path === '/git/commits' && method === 'POST') {
      this.commitCreates += 1;
      this.commitNumber += 1;
      return json({ sha: `commit-${this.commitNumber}` }, 201);
    }
    if (path === '/git/refs/heads/main' && method === 'PATCH') {
      const body = JSON.parse(String(init?.body)) as { sha: string; force: boolean };
      if (body.force || !this.pendingManaged || !this.pendingTree) return json({}, 422);
      this.currentCommit = body.sha;
      this.currentTree = this.pendingTree;
      this.managed = this.pendingManaged;
      this.pendingManaged = null;
      this.pendingTree = null;
      return json({ object: { sha: this.currentCommit } });
    }
    return json({}, 404);
  };

  private readonly blobs = new Map<string, string>();

  editProfile(note: string): void {
    const path = 'sing-sub/metadata.json';
    const metadata = JSON.parse(this.managed.get(path)!);
    metadata.entities['sing-sub/configs/default.json'].note = note;
    this.managed.set(path, JSON.stringify(metadata));
    this.commitNumber += 1;
    this.treeNumber += 1;
    this.currentCommit = `commit-${this.commitNumber}`;
    this.currentTree = `tree-${this.treeNumber}`;
  }

  readFile(path: string): string { return this.managed.get(path)!; }

  editBody(path: string, content: unknown): void {
    this.managed.set(path, JSON.stringify(content));
    this.commitNumber += 1;
    this.treeNumber += 1;
    this.currentCommit = `commit-${this.commitNumber}`;
    this.currentTree = `tree-${this.treeNumber}`;
  }
}

afterEach(() => vi.unstubAllGlobals());

describe('GitHub sync routes', () => {
  it.each([
    ['missing', 'push'], ['missing', 'pull'], ['mismatch', 'push'], ['mismatch', 'pull'],
  ])('recovers a %s baseline only after explicit %s', async (kind, direction) => {
    const bucket = new InMemoryR2Bucket();
    const store = new R2WorkspaceStore(bucket);
    const source = snapshot();
    source.sync = {
      status: 'synced', baseWorkspaceRevision: kind === 'missing' ? 'old' : source.revisionId,
      baseContentHash: '0'.repeat(64), baseRemoteRevision: 'old', baseRepository: 'owner/private-data', baseFormatVersion: 4,
    };
    await store.create({ workspaceId: 'primary', snapshot: source });
    const env = environment(bucket);
    const github = new StatefulGitHub();
    github.seedMetadata();
    stubAccessKeys(github.fetch);
    const headers = { 'Cf-Access-Jwt-Assertion': await accessAssertion(), 'Content-Type': 'application/json' };
    const call = (path = '', payload?: object) => worker.fetch(new Request('https://example.com/api/github-sync' + path, {
      headers, method: payload ? 'POST' : 'GET', body: JSON.stringify(payload),
    }), env);
    expect(await data(await call())).toMatchObject({ connected: false, local: { changedFromBase: true } });
    await new R2PrivateMetadataStore(bucket, env.SUBSCRIPTION_SIGNING_SECRET).create({
      schemaVersion: 1, workspaceId: 'primary', updatedAt: source.createdAt,
      github: { owner: 'owner', repo: 'private-data', pat: 'fixture', defaultBranch: 'main' },
    });
    expect(await data(await call())).toMatchObject({ connected: true, status: 'never', requiresResolution: true, canPush: false, canPull: false });
    expect((await call('/' + direction, { expectedRevision: source.revisionId, resolution: 'safe' })).status).toBe(409);
    expect(github.commitCreates).toBe(0);
    expect((await call('/' + direction, { expectedRevision: source.revisionId, resolution: 'overwrite' })).status).toBe(200);
    expect(await data(await call())).toMatchObject({ status: 'synced', sameContent: true });
  });
  it('pulls repeated GitHub body edits through R2 without losing times or writing metadata back', async () => {
    const bucket = new InMemoryR2Bucket();
    const store = new R2WorkspaceStore(bucket);
    const source = snapshot();
    const path = 'sing-sub/templates/base.json';
    const updatedAt = '2026-10-15T00:00:00.000Z';
    source.assets.templates.base = { path, content: { log: { level: 'info' } }, note: 'known note', updatedAt };
    source.profiles[0].updated_at = Date.parse(updatedAt);
    await store.create({ workspaceId: 'primary', snapshot: source });
    const env = environment(bucket);
    const github = new StatefulGitHub();
    stubAccessKeys(github.fetch);
    await new R2PrivateMetadataStore(bucket, environment(bucket).SUBSCRIPTION_SIGNING_SECRET).create({ schemaVersion: 1, workspaceId: 'primary', updatedAt,
      github: { owner: 'owner', repo: 'private-data', pat: 'test', defaultBranch: 'main' } });
    const assertion = await accessAssertion();
    const headers = { 'Cf-Access-Jwt-Assertion': assertion, 'Content-Type': 'application/json' };
    const pushed = await worker.fetch(new Request('https://example.com/api/github-sync/push', {
      method: 'POST', headers, body: JSON.stringify({ expectedRevision: 'revision-1', resolution: 'overwrite' }),
    }), env);
    expect(pushed.status).toBe(200);
    let revision = (await data<SyncOperationResult>(pushed)).revision;
    const originalMetadata = github.readFile('sing-sub/metadata.json');
    const writeCount = github.requests.filter(request => request.method !== 'GET').length;
    for (const level of ['debug', 'warn']) {
      github.editBody(path, { log: { level } });
      const status = await worker.fetch(new Request('https://example.com/api/github-sync', { headers }), env);
      expect(await data(status)).toMatchObject({ status: 'remote-ahead', canPull: true });
      const pull = await worker.fetch(new Request('https://example.com/api/github-sync/pull', {
        method: 'POST', headers, body: JSON.stringify({ expectedRevision: revision, resolution: 'safe' }),
      }), env);
      expect(pull.status).toBe(200);
      const result = await data<SyncOperationResult>(pull);
      revision = result.revision;
      expect(result.warnings).toEqual([]);
      const assets = await data<AssetSnapshot>(await worker.fetch(new Request('https://example.com/api/assets', { headers }), env));
      expect(assets.templates[0]).toMatchObject({ path, note: 'known note', updatedAt });
      const file = await data<FileContent>(await worker.fetch(new Request(`https://example.com/api/file?path=${encodeURIComponent(path)}`, { headers }), env));
      expect(JSON.parse(file.content)).toEqual({ log: { level } });
      expect(file.metadata).toEqual(JSON.parse(originalMetadata).entities[path]);
      const current = (await store.read('primary')).snapshot;
      expect(current.profiles[0].updated_at).toBe(Date.parse(updatedAt));
      expect(current.metadata!.entities[path]).toEqual(file.metadata);
      expect(await data(await worker.fetch(new Request('https://example.com/api/github-sync', { headers }), env)))
        .toMatchObject({ status: 'synced', sameContent: true, canPull: true,
          local: { changes: { added: [], modified: [], deleted: [] } }, remote: { changes: { added: [], modified: [], deleted: [] } } });
      expect(github.readFile('sing-sub/metadata.json')).toBe(originalMetadata);
    }
    expect(github.requests.filter(request => request.method !== 'GET')).toHaveLength(writeCount);
  });
  it('connects, previews, blocks unsafe first sync, pushes once, and pulls actual remote edits', async () => {
    const bucket = new InMemoryR2Bucket();
    const store = new R2WorkspaceStore(bucket);
    await store.create({ workspaceId: 'primary', snapshot: snapshot() });
    const env = environment(bucket);
    const github = new StatefulGitHub();
    stubAccessKeys(github.fetch);

    const unauthenticated = await worker.fetch(new Request('https://example.com/api/github-sync'), env);
    expect(unauthenticated.status).toBe(401);

    const assertion = await accessAssertion();

    const connected = await worker.fetch(new Request('https://example.com/api/github-sync/connection', {
      method: 'PUT',
      headers: { 'Cf-Access-Jwt-Assertion': assertion, 'Content-Type': 'application/json' },
      body: JSON.stringify({ owner: 'owner', repo: 'private-data', pat: 'fine-grained-token' }),
    }), env);
    expect(connected.status).toBe(200);
    await expect(data(connected)).resolves.toMatchObject({
      connected: true, repository: 'owner/private-data', defaultBranch: 'main',
    });

    const initialStatus = await worker.fetch(new Request('https://example.com/api/github-sync', {
      headers: { 'Cf-Access-Jwt-Assertion': assertion },
    }), env);
    await expect(data(initialStatus)).resolves.toMatchObject({
      status: 'never', sameContent: false, canPush: false, canPull: false, requiresResolution: true,
    });

    const blocked = await worker.fetch(new Request('https://example.com/api/github-sync/push', {
      method: 'POST',
      headers: { 'Cf-Access-Jwt-Assertion': assertion, 'Content-Type': 'application/json' },
      body: JSON.stringify({ expectedRevision: 'revision-1', resolution: 'safe' }),
    }), env);
    expect(blocked.status).toBe(409);
    await expect(blocked.json()).resolves.toMatchObject({ error: { code: 'SYNC_CONFLICT' } });

    const pushed = await worker.fetch(new Request('https://example.com/api/github-sync/push', {
      method: 'POST',
      headers: { 'Cf-Access-Jwt-Assertion': assertion, 'Content-Type': 'application/json' },
      body: JSON.stringify({ expectedRevision: 'revision-1', resolution: 'overwrite' }),
    }), env);
    expect(pushed.status).toBe(200);
    const pushedData = await data<{ revision: string; action: string }>(pushed);
    expect(pushedData.action).toBe('pushed');
    expect(github.commitCreates).toBe(1);
    expect(github.requests.find(request => request.method === 'PATCH')?.body).toContain('"force":false');

    github.editProfile('remote');
    const remoteAhead = await worker.fetch(new Request('https://example.com/api/github-sync', {
      headers: { 'Cf-Access-Jwt-Assertion': assertion },
    }), env);
    await expect(data(remoteAhead)).resolves.toMatchObject({ status: 'remote-ahead', canPull: true });

    const pulled = await worker.fetch(new Request('https://example.com/api/github-sync/pull', {
      method: 'POST',
      headers: { 'Cf-Access-Jwt-Assertion': assertion, 'Content-Type': 'application/json' },
      body: JSON.stringify({ expectedRevision: pushedData.revision, resolution: 'safe' }),
    }), env);
    expect(pulled.status).toBe(200);
    await expect(data(pulled)).resolves.toMatchObject({ action: 'pulled' });
    await expect(store.read('primary')).resolves.toMatchObject({
      snapshot: { profiles: [{ note: 'remote' }], sync: { status: 'synced' } },
    });

    const requestCount = github.requests.length;
    const disconnected = await worker.fetch(new Request('https://example.com/api/github-sync/connection', {
      method: 'DELETE', headers: { 'Cf-Access-Jwt-Assertion': assertion },
    }), env);
    await expect(data(disconnected)).resolves.toMatchObject({ connected: false });
    const disconnectedStatus = await worker.fetch(new Request('https://example.com/api/github-sync', {
      headers: { 'Cf-Access-Jwt-Assertion': assertion },
    }), env);
    await expect(data(disconnectedStatus)).resolves.toMatchObject({
      connected: false, status: 'never', canPush: false, canPull: false,
    });
    expect(github.requests).toHaveLength(requestCount);
    const privateMetadata = await new R2PrivateMetadataStore(bucket, env.SUBSCRIPTION_SIGNING_SECRET).read('primary');
    expect(privateMetadata?.credentials).not.toHaveProperty('github');
  });
});
