import type { WorkspaceSnapshot } from '../../../shared';
import { PRIMARY_WORKSPACE_ID } from '../../domain/workspace/primary-workspace';
import type { AuthTokenService } from '../ports/auth-token-service';
import type { WorkspaceRead } from '../ports/workspace-store';

export interface AuthorizedSubscription {
  workspaceId: string;
  revision: string;
  loadSnapshot: () => Promise<WorkspaceRead<WorkspaceSnapshot>>;
}

interface SubscriptionWorkspaceReader {
  authorizeSubscription(
    workspaceId: string,
    authorize: (tokenVersion: number) => Promise<boolean>,
  ): Promise<AuthorizedSubscription | null>;
}

export async function authenticateSubscriptionAccess(
  token: string,
  workspaceStore: SubscriptionWorkspaceReader,
  tokenService: AuthTokenService,
): Promise<AuthorizedSubscription | null> {
  return workspaceStore.authorizeSubscription(PRIMARY_WORKSPACE_ID, async tokenVersion => {
    const claims = await tokenService.verifySubscription(token, {
      workspaceId: PRIMARY_WORKSPACE_ID,
      tokenVersion,
      purpose: 'subscription',
    });
    return claims?.workspaceId === PRIMARY_WORKSPACE_ID && claims.purpose === 'subscription';
  });
}
