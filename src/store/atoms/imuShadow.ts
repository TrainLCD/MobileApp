import { atom } from 'jotai';
import { atomWithLazy } from 'jotai/vanilla/utils';
import { STORAGE_KEYS } from '~/constants/storage';
import type {
  ImuStopTrial,
  StopTrialObservation,
  StopTrialPhase,
} from '~/lib/imuStopTrial';
import { storage } from '~/lib/storage';

// Restore the opt-in before the ride screen chooses which IMU mode to use.
export const imuShadowEnabledAtom = atomWithLazy(
  () => storage.getString(STORAGE_KEYS.IMU_SHADOW_ENABLED) === 'true'
);

const magneticGuidancePreferenceAtom = atomWithLazy(
  () => storage.getString(STORAGE_KEYS.IMU_MAGNETIC_GUIDANCE) === 'true'
);

export const imuMagneticGuidanceAtom = atom(
  (get) => get(imuShadowEnabledAtom) && get(magneticGuidancePreferenceAtom),
  (_get, set, enabled: boolean) => set(magneticGuidancePreferenceAtom, enabled)
);

// Exposed only while the recorder synchronously publishes its final phase reset.
export const backgroundTrialHandoffAtom = atom<ImuStopTrial | null>(null);

// Both baseline and IMU recordings compare guidance against raw GPS.
export const shadowRecordingActiveAtom = atom(false);

export const imuRecordingActiveAtom = atom(false);

// The foreground recorder owns the sensor during a recording.
// It publishes phase changes and each subsequent stop decision so ride guidance
// can retry a pending arrival when a new stop decision arrives.
export const recordedRidePhaseAtom = atom<{
  phase: StopTrialPhase;
  observation?: StopTrialObservation;
  timeMs: number;
} | null>(null);
