import type { RemoteErrorCode, RemoteSubscription } from '../../../shared';
import type { parseUserInfo } from '../../domain/subscription/converter';

export type RemoteSource = { url: string; userAgent?: string };
export class DownloadBudgetExceeded extends Error {}
export class RemoteError extends Error {
  constructor(readonly code: RemoteErrorCode) { super(code); }
}

export interface Download {
  rawText: string;
  subscriptionInfo?: ReturnType<typeof parseUserInfo>;
}
export type Downloader = (source: RemoteSource) => Promise<Download>;

export interface RemoteStore {
  source(workspace: string, path: string, id: string): Promise<RemoteSource>;
  sourceLoader(workspace: string): Promise<(path: string, id: string) => Promise<RemoteSource>>;
  stage(workspace: string, path: string, id: string, source: RemoteSource): Promise<void>;
  discard(workspace: string, path: string, id: string): Promise<void>;
  observations(workspace: string): Promise<Record<string, RemoteSubscription>>;
  observe(workspace: string, updates: Record<string, RemoteSubscription>): Promise<void>;
}
