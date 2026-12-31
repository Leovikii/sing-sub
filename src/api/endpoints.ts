import type { DavCommand, DavResult, DavStatus } from '../../shared/webdav';
import type { BackupModule, BackupPreview } from '../../shared/backup';
import type {
  RefreshSummary, RemoteBinding, RemoteInput, RemoteStats, RemoteWrite, AssetSnapshot, EditorSelection, EditorResources, MetadataCommand,
  BootstrapResult,
  FileContent,
  WorkspaceSettingsResult,
  PreviewResult,
  Profile,
  PutFileRequest,
  PutFileResult,
  SaveResult,
  StateData,
  StateResult,
  ResetSubscriptionTokenRequest,
} from '../../shared';
import { apiRequest } from './client';

const remote = '/api/assets/remote';

export const api = {
  previewRemote: (input: RemoteInput) => apiRequest<RemoteStats & { outbounds: Array<Record<string, unknown> & { tag: string }> }>(remote + '/preview',
    { method: 'POST', body: JSON.stringify(input) }),
  previewRemoteTemplate: (input: Omit<RemoteInput, 'rawText' | 'tagPrefix'>) =>
    apiRequest<{ content: Record<string, unknown> }>(remote + '/preview',
      { method: 'POST', body: JSON.stringify({ ...input, kind: 'templates' }) }),
  bindRemote: (input: RemoteBinding) =>
    apiRequest<PutFileResult>(remote, { method: 'PUT', body: JSON.stringify(input) }),
  refreshRemote: (path: string, expectedRevision: string) => apiRequest<Partial<RemoteStats> & { revision: string }>(remote + '/refresh',
    { method: 'POST', body: JSON.stringify({ path, expectedRevision }) }),
  refreshAll: (kind: 'nodes' | 'templates', expectedRevision: string) => apiRequest<{ revision: string; summary: RefreshSummary }>(remote + '/refresh',
    { method: 'POST', body: JSON.stringify({ kind, expectedRevision }) }),
  detachRemote: (input: RemoteWrite & { content?: string }) =>
    apiRequest<PutFileResult>(remote, { method: 'DELETE', body: JSON.stringify(input) }),
  bootstrap: (signal?: AbortSignal) => apiRequest<BootstrapResult>('/api/bootstrap', { signal }),
  resetSubscriptionToken: (data: ResetSubscriptionTokenRequest) => apiRequest<WorkspaceSettingsResult>('/api/subscription-token/reset', { method: 'POST', body: JSON.stringify(data) }),
  getState: () => apiRequest<StateResult>('/api/state'),
  saveState: (state: StateData, expectedRevision: string, profileName?: string, oldProfileName?: string) =>
    apiRequest<SaveResult>('/api/state', {
      method: 'PUT',
      body: JSON.stringify({ state, expectedRevision, profileName, oldProfileName }),
    }),
  postPreview: (profile: Profile, signal?: AbortSignal) => apiRequest<PreviewResult>('/api/preview', { method: 'POST', body: JSON.stringify(profile), signal }),
  saveMetadata: (data: MetadataCommand) => apiRequest<{ revision: string }>('/api/metadata', { method: 'PUT', body: JSON.stringify(data) }),
  getAssets: () => apiRequest<AssetSnapshot>('/api/assets'),
  getFile: (path: string, includeSource = false) => apiRequest<FileContent>(
    `/api/file?path=${encodeURIComponent(path)}${includeSource ? '&includeSource=1' : ''}`,
  ),
  editorResources: (selection: EditorSelection, signal: AbortSignal) => apiRequest<EditorResources>('/api/assets/selection',
    { method: 'POST', body: JSON.stringify(selection), signal }),
  putFile: (data: PutFileRequest) => apiRequest<PutFileResult>('/api/file', { method: 'PUT', body: JSON.stringify(data) }),
  deleteFile: (path: string, expectedRevision: string) => apiRequest<PutFileResult>(
    `/api/file?path=${encodeURIComponent(path)}&expectedRevision=${encodeURIComponent(expectedRevision)}`,
    { method: 'DELETE' },
  ),
  davStatus: () => apiRequest<DavStatus>('/api/backup/webdav'),
  dav: (command: DavCommand) => apiRequest<DavResult>('/api/backup/webdav', {
    method: 'POST', body: JSON.stringify(command),
  }),
  downloadBackup: (modules: BackupModule[]) => apiRequest<{ text: string }>('/api/backup/download', {
    method: 'POST', body: JSON.stringify({ modules }),
  }),
  previewBackup: (text?: string) => apiRequest<BackupPreview>(text === undefined ? '/api/backup/undo' : '/api/backup/preview', {
    method: 'POST', body: JSON.stringify({ text }),
  }),
  restoreBackup: (text: string | undefined, expectedRevision: string) => apiRequest<{ revision: string }>(text === undefined ? '/api/backup/undo' : '/api/backup/restore', {
    method: 'POST', body: JSON.stringify({ text, expectedRevision, confirm: true }),
  }),
};
