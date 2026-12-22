const SAFE_SEGMENT = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;

function segment(value: string, label: string): string {
  if (!SAFE_SEGMENT.test(value)) throw new Error(`Invalid R2 ${label}`);
  return encodeURIComponent(value);
}

function workspacePrefix(workspaceId: string): string {
  return `workspaces/${segment(workspaceId, 'workspace ID')}`;
}

export const r2ObjectKeys = {
  workspacePrefix,
  head: (workspaceId: string) => `${workspacePrefix(workspaceId)}/head.json`,
  // TEMP-COMPAT[B3-15][remove-before=3.2.0] Beta migration only. Remove after verified v6 cutover.
  legacyRevision: (workspaceId: string, id: string) => workspacePrefix(workspaceId) + '/revisions/' + segment(id, 'revision ID') + '.json',
  revisionPrefix: (workspaceId: string) => `${workspacePrefix(workspaceId)}/v6/revisions/`,
  revision: (workspaceId: string, revisionId: string) =>
    `${workspacePrefix(workspaceId)}/v6/revisions/${segment(revisionId, 'revision ID')}.json`,
  cleanupPrefix: (workspaceId: string) => `${workspacePrefix(workspaceId)}/private/cleanup/`,
  webdav: (workspaceId: string) => `${workspacePrefix(workspaceId)}/private/webdav.json`,
  lastExport: (workspaceId: string) => `${workspacePrefix(workspaceId)}/private/last-export.json`,
  remoteChecks: (workspaceId: string) => `${workspacePrefix(workspaceId)}/private/remote-checks.json`,
  privateCredentials: (workspaceId: string) => `${workspacePrefix(workspaceId)}/private/credentials.json`,
};
