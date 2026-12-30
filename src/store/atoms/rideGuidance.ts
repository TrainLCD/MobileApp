import { atom } from 'jotai';
import { Platform } from 'react-native';
import { STORAGE_KEYS } from '~/constants/storage';
import { storage } from '~/lib/storage';

export type RideGuidancePreference =
  | 'default'
  | 'typescript'
  | 'rust'
  | 'compare';

export const supportsRideGuidanceSelection = () =>
  Platform.OS === 'ios' || Platform.OS === 'android';

// A store reads this once. The engine must not depend on subsequent edits:
// replacing it mid-ride would discard the current visit and pending notices.
export const initialRideGuidancePreferenceAtom = atom(
  (): RideGuidancePreference => {
    if (!supportsRideGuidanceSelection()) return 'default';
    try {
      const value = storage.getString(STORAGE_KEYS.RIDE_GUIDANCE_MODE);
      if (value === 'rust' || value === 'typescript' || value === 'compare')
        return value;
    } catch (error) {
      console.error('Failed to read ride guidance mode', error);
    }
    return 'default';
  }
);

const editedPreferenceAtom = atom<RideGuidancePreference | null>(null);

export const rideGuidancePreferenceAtom = atom(
  (get) => get(editedPreferenceAtom) ?? get(initialRideGuidancePreferenceAtom),
  (_get, set, value: RideGuidancePreference) => {
    storage.set(STORAGE_KEYS.RIDE_GUIDANCE_MODE, value);
    set(editedPreferenceAtom, value);
  }
);
