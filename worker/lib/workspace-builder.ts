import { pureProfile } from './workspace-metadata';
import type { ProfileDefinition, WorkspaceSnapshot } from '../../shared';
import { buildProfile, ProfileBuildValidationError, type BuildResourceLoader } from './builder';

function localAsset(assets: WorkspaceSnapshot['assets']['nodes'], path: string): unknown {
  return Object.values(assets).find(asset => asset.path === path)?.content ?? null;
}

export async function buildProfileFromWorkspace(
  profile: ProfileDefinition,
  snapshot: WorkspaceSnapshot,
): Promise<string> {
  const resources: BuildResourceLoader = {
    loadTemplate: async source => {
      if (/^https?:\/\//i.test(source)) throw new ProfileBuildValidationError('External templates are not supported');
      return localAsset(snapshot.assets.templates, source);
    },
    loadRepoJson: async path => localAsset(snapshot.assets.nodes, path),
  };
  return buildProfile(pureProfile(profile), resources);
}
