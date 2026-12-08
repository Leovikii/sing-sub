import { SAFE_ENTITY_NAME } from '../../../shared/schemas/profile.schema';

export type SyncEntityKind = 'configs' | 'nodes' | 'templates';
export const SYNC_METADATA_PATH = 'sing-sub/metadata.json';
export const SYNC_MANIFEST_PATH = 'sing-sub/manifest.json';

export interface SyncFile {
  path: string;
  content: string;
  contentHash: string;
}

const SYNC_PATH = /^sing-sub\/(configs|nodes|templates)\/([a-zA-Z0-9][a-zA-Z0-9._-]{0,127})\.json$/;

export interface SyncEntityPath {
  kind: SyncEntityKind;
  entityId: string;
}

export function encodeSyncPath(kind: SyncEntityKind, entityId: string): string {
  if (entityId.length > 128 || !SAFE_ENTITY_NAME.test(entityId)) throw new Error('Invalid sync entity ID');
  return `sing-sub/${kind}/${entityId}.json`;
}

export function parseSyncPath(path: string): SyncEntityPath | null {
  const match = SYNC_PATH.exec(path);
  return match ? { kind: match[1] as SyncEntityKind, entityId: match[2] } : null;
}
