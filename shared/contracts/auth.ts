export interface UserSettings {
  owner?: string;
  repo?: string;
  pat?: string;
  subToken: string;
  userLogin: string;
  userAvatar: string;
  defaultBranch?: string;
}

export type PublicUserSettings = Omit<UserSettings, 'pat'>;

export interface BootstrapResult {
  settings: PublicUserSettings;
  state: import('./profiles').StateData;
  revision: string;
}

export type WorkspaceSettingsResult = PublicUserSettings & { revision: string; warning?: string };

export interface GithubUser {
  login: string;
  avatar_url: string;
}

export type { UpdateSettingsRequest } from '../schemas/auth.schema';
