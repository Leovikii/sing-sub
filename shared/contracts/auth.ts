export interface PublicUserSettings {
  subToken: string;
}

export interface BootstrapResult {
  settings: PublicUserSettings;
  state: import('./profiles').StateData;
  revision: string;
}

export type WorkspaceSettingsResult = PublicUserSettings & { revision: string };

export type { ResetSubscriptionTokenRequest } from '../schemas/auth.schema';
