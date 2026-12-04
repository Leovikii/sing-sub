export interface SubscriptionTokenClaims {
  workspaceId: string;
  tokenVersion: number;
  purpose: 'subscription';
}

export interface AuthTokenService {
  issueSubscription(claims: SubscriptionTokenClaims): Promise<string>;
  verifySubscription(token: string, expected: SubscriptionTokenClaims): Promise<SubscriptionTokenClaims | null>;
}
