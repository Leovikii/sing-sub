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
  updatedAt?: string;
  nodes: AssetSummary[];
  templates: AssetSummary[];
}

export interface FileContent {
  remoteUrl?: string | null;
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
}

export type RemoteInput = { kind?: 'nodes' | 'templates'; url?: string; path?: string; rawText?: string; userAgent?: string; tagPrefix?: string };
export type RemoteTemplatePreview = { content: Record<string, unknown> };
export type RemoteWrite = { path: string; oldPath?: string; expectedRevision: string; note?: string };
export interface RefreshSummary {
  total: number;
  updated: number;
  unchanged: number;
  failed: number;
  deferred: number;
}

export type RemoteStats = { stats: { nodeCount: number; skippedCount: number }; subscriptionInfo?: RemoteSubscription['subscriptionInfo'] };
export type RemoteBinding = RemoteWrite & Omit<RemoteInput, 'rawText' | 'kind'> & {
  intervalHours?: RemoteSubscription['intervalHours'];
  createOnly?: boolean;
};
