import type {
  RemoteBinding, RemoteInput, RemoteStats, RemoteWrite, AssetSnapshot, EntityMetadata, MetadataCommand,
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
  UpdateSettingsRequest,
  GithubSyncConnectionRequest,
  GithubSyncConnectionResult,
  SyncOperationRequest,
  SyncOperationResult,
  SyncStatusResult,
} from '../../shared';
import { apiRequest } from './client';

const remote = '/api/nodes/remote';

export const api = {
  previewRemote: (input: RemoteInput) => apiRequest<RemoteStats & { outbounds: Array<Record<string, unknown> & { tag: string }> }>(remote + '/preview',
    { method: 'POST', body: JSON.stringify(input) }),
  bindRemote: (input: RemoteBinding) =>
    apiRequest<PutFileResult>(remote, { method: 'PUT', body: JSON.stringify(input) }),
  refreshRemote: (path: string, expectedRevision: string) => apiRequest<RemoteStats & { revision: string }>(remote + '/refresh',
    { method: 'POST', body: JSON.stringify({ path, expectedRevision }) }),
  detachRemote: (input: RemoteWrite & { content?: string }) =>
    apiRequest<PutFileResult>(remote, { method: 'DELETE', body: JSON.stringify(input) }),
  bootstrap: () => apiRequest<BootstrapResult>('/api/bootstrap'),
  saveSettings: (data: UpdateSettingsRequest) => apiRequest<WorkspaceSettingsResult>('/api/settings', { method: 'PUT', body: JSON.stringify(data) }),
  getState: () => apiRequest<StateResult>('/api/state'),
  saveState: (state: StateData, expectedRevision: string, profileName?: string, oldProfileName?: string) =>
    apiRequest<SaveResult>('/api/state', {
      method: 'PUT',
      body: JSON.stringify({ state, expectedRevision, profileName, oldProfileName }),
    }),
  postPreview: (profile: Profile) => apiRequest<PreviewResult>('/api/preview', { method: 'POST', body: JSON.stringify(profile) }),
  saveMetadata: (data: MetadataCommand) => apiRequest<{ revision: string }>('/api/metadata', { method: 'PUT', body: JSON.stringify(data) }),
  getAssets: () => apiRequest<AssetSnapshot>('/api/assets'),
  getFile: (path: string) => apiRequest<FileContent>(`/api/file?path=${encodeURIComponent(path)}`),
  getTemplate: (source: string) => apiRequest<{ content: unknown; metadata?: EntityMetadata }>(`/api/template?source=${encodeURIComponent(source)}`),
  putFile: (data: PutFileRequest) => apiRequest<PutFileResult>('/api/file', { method: 'PUT', body: JSON.stringify(data) }),
  deleteFile: (path: string, expectedRevision: string) => apiRequest<PutFileResult>(
    `/api/file?path=${encodeURIComponent(path)}&expectedRevision=${encodeURIComponent(expectedRevision)}`,
    { method: 'DELETE' },
  ),
  getGithubSync: () => apiRequest<SyncStatusResult>('/api/github-sync'),
  connectGithubSync: (data: GithubSyncConnectionRequest) => apiRequest<GithubSyncConnectionResult>(
    '/api/github-sync/connection',
    { method: 'PUT', body: JSON.stringify(data) },
  ),
  disconnectGithubSync: () => apiRequest<GithubSyncConnectionResult>(
    '/api/github-sync/connection',
    { method: 'DELETE' },
  ),
  pushGithubSync: (data: SyncOperationRequest) => apiRequest<SyncOperationResult>(
    '/api/github-sync/push',
    { method: 'POST', body: JSON.stringify(data) },
  ),
  pullGithubSync: (data: SyncOperationRequest) => apiRequest<SyncOperationResult>(
    '/api/github-sync/pull',
    { method: 'POST', body: JSON.stringify(data) },
  ),
};
