import { pureProfile } from './workspace-metadata';
import type { ProfileDefinition, WorkspaceSnapshot } from '../../shared';
import { buildProfile, type BuildResourceLoader } from './builder';

function localAsset(snapshot: WorkspaceSnapshot, path: string): unknown {
  for (const assets of [snapshot.assets.nodes, snapshot.assets.templates]) {
    const asset = Object.values(assets).find(candidate => candidate.path === path);
    if (asset) return structuredClone(asset.content);
  }
  return null;
}

export async function buildProfileFromWorkspace(
  profile: ProfileDefinition,
  snapshot: WorkspaceSnapshot,
): Promise<string> {
  const resources: BuildResourceLoader = {
    loadTemplate: async source => {
      if (/^https?:\/\//i.test(source)) throw new Error('External templates are not supported');
      return localAsset(snapshot, source);
    },
    loadRepoJson: async path => localAsset(snapshot, path),
  };
  return buildProfile(pureProfile(profile), resources);
}
