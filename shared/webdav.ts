import type { BackupPreview } from './backup';

export function davFolder(input: string) {
  const url = new URL(input);
  if (url.protocol !== 'https:' || url.username || url.password || /[?#]/.test(input)) throw new Error();
  const path = url.pathname.replace(/\/+$/, '');
  url.pathname = path + (decodeURIComponent(path.slice(path.lastIndexOf('/') + 1)) === 'sing-sub' ? '/' : '/sing-sub/');
  return url.href;
}

export type DavPause = 'changed' | 'missing' | 'auth' | 'unsupported' | 'uncertain';
export interface DavStatus {
  version: string;
  revision: string;
  directory?: string;
  syncedAt?: string;
  undoAt?: string;
  state: 'off' | 'pending' | 'current' | DavPause;
}
export type DavCommand =
  | { action: 'connect'; version: string; directory: string; username: string; password: string }
  | { action: 'sync' | 'disconnect' | 'preview'; version: string }
  | { action: 'pull' | 'overwrite'; version: string; expectedRevision: string; confirm: true };
export interface DavResult {
  preview?: BackupPreview;
  version?: string;
  recordFailed?: boolean;
  failure?: 'cleanup' | 'auth' | 'unsupported' | 'invalid' | 'retry' | 'uncertain';
}
