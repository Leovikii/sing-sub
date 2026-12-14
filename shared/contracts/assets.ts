import type { EntityMetadata, RemoteSubscription } from '../schemas/metadata.schema';
import type { StateData } from '../schemas/profile.schema';
export interface AssetSummary {
  remoteSubscription?: RemoteSubscription;
  order?: number;
  path: string;
  note: string;
  updatedAt?: string;
}

export interface AssetSnapshot {
  nodes: AssetSummary[];
  templates: AssetSummary[];
}

export interface FileContent {
  metadata?: EntityMetadata;
  content: string;
  sha: string;
}

export type { PutFileRequest } from '../schemas/asset.schema';

export interface PutFileResult {
  success: boolean;
  revision: string;
  state?: StateData;
  content?: string;
  warning?: string;
}

export type RemoteInput = { url?: string; path?: string; rawText?: string; userAgent?: string; tagPrefix?: string };
export type RemoteWrite = { path: string; oldPath?: string; expectedRevision: string; note?: string };
export type RemoteStats = { stats: { nodeCount: number; skippedCount: number }; subscriptionInfo?: RemoteSubscription['subscriptionInfo'] };
export type RemoteBinding = RemoteWrite & Omit<RemoteInput, 'rawText'> & {
  intervalHours?: RemoteSubscription['intervalHours'];
  enabled?: boolean;
  createOnly?: boolean;
};
