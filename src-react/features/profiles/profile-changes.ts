import type { Profile, StateData } from '../../../shared';

export type ProfileChange =
  | { kind: 'save'; profile: Profile; oldName?: string }
  | { kind: 'remove'; name: string }
  | { kind: 'order'; names: string[] };

export function applyProfileChange(state: StateData, change: ProfileChange): StateData | null {
  let profiles = [...state.profiles];
  switch (change.kind) {
    case 'save': {
      const previous = profiles.findIndex(profile => profile.name === change.oldName);
      if (change.oldName && previous === -1) return null;
      if (profiles.some((profile, index) => index !== previous && profile.name === change.profile.name)) return null;
      if (previous === -1) profiles.push(change.profile);
      else profiles[previous] = change.profile;
      break;
    }
    case 'remove':
      profiles = profiles.filter(profile => profile.name !== change.name);
      break;
    case 'order': {
      const byName = new Map(profiles.map(profile => [profile.name, profile]));
      const reordered = change.names.map(name => byName.get(name)).filter(profile => profile !== undefined);
      const selected = new Set(change.names);
      let index = 0;
      profiles = profiles.map(profile => selected.has(profile.name) ? reordered[index++] : profile);
      break;
    }
  }
  return { profiles: profiles.map((profile, order) => ({ ...profile, order })) };
}
