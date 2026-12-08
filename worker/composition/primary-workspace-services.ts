import type { Env } from '../types';
import { R2PrivateMetadataStore } from '../infrastructure/r2/r2-private-metadata-store';
import { R2WorkspaceStore } from '../infrastructure/r2/r2-workspace-store';
import { WebCryptoAuthTokenService } from '../infrastructure/security/web-crypto-auth-token-service';

export function createPrimaryWorkspaceStore(env: Env) {
  return new R2WorkspaceStore(env.WORKSPACE_BUCKET);
}

export function createPrimaryWorkspaceServices(env: Env) {
  return {
    workspaceStore: createPrimaryWorkspaceStore(env),
    privateMetadataStore: new R2PrivateMetadataStore(env.WORKSPACE_BUCKET, env.SUBSCRIPTION_SIGNING_SECRET),
    tokenService: new WebCryptoAuthTokenService(env.SUBSCRIPTION_SIGNING_SECRET),
  };
}
