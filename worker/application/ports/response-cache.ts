export interface RevisionedCacheIdentity {
  version?: number;
  workspaceId: string;
  revision: string;
  entityId: string;
}

export interface CachedPayload {
  body: Uint8Array<ArrayBuffer>;
  contentType: string;
}

export interface ResponseCache {
  get(identity: RevisionedCacheIdentity): Promise<CachedPayload | null>;
  put(identity: RevisionedCacheIdentity, payload: CachedPayload, ttlSeconds: number): Promise<void>;
}
