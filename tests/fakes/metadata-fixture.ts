import type { WorkspaceSnapshot } from '../../shared';

export function metadataSnapshot(): WorkspaceSnapshot {
  return { schemaVersion: 5, workspaceId: 'primary', revisionId: 'r1', previousRevisionId: null,
    createdAt: '2026-10-16T00:00:00.000Z', settings: { userLogin: 'admin', userAvatar: '', tokenVersion: 1 },
    profiles: [{ name: 'home', templateUrl: '', nodesPaths: [], rules: [], inboundRules: [], note: 'private-profile', order: 2, created_at: 1234567890123, updated_at: 1234567890124 }],
    assets: { nodes: {}, templates: { base: { path: 'sing-sub/templates/base.json', note: 'private-root', updatedAt: '2026-10-15T00:00:00.000Z',
      content: { outbounds: [{ tag: 'proxy', type: 'direct', transport: { headers: { note: 'business', _sing_sub: 'business' } } }] } } } },
    metadata: { schemaVersion: 1, entities: {
      'sing-sub/configs/home.json': { order: 2, note: 'private-profile', createdAt: new Date(1234567890123).toISOString(), updatedAt: new Date(1234567890124).toISOString() },
      'sing-sub/templates/base.json': { note: 'private-root', updatedAt: '2026-10-15T00:00:00.000Z',
        editor: { annotations: [{ direction: 'outbound', tag: 'proxy', note: 'private-child' }] } },
    } }, sync: { status: 'never' } };
}
