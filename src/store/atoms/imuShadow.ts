import { atom } from 'jotai';
import { atomWithLazy } from 'jotai/vanilla/utils';
import { STORAGE_KEYS } from '~/constants/storage';
import type { BarometerWindow } from '~/lib/barometerWindow';
import type { Leg } from '~/lib/imuShadow';
import type {
  ImuStopTrial,
  StopTrialObservation,
  StopTrialPhase,
} from '~/lib/imuStopTrial';
import { storage } from '~/lib/storage';
import { lastImuArrivalAtom } from './station';

// Existing shadow-mode users retain their opt-in for motion-based guidance.
const motionPreferenceAtom = atomWithLazy(
  () => storage.getString(STORAGE_KEYS.IMU_SHADOW_ENABLED) === 'true'
);

export const imuShadowEnabledAtom = atom(
  (get) => get(motionPreferenceAtom),
  (_get, set, enabled: boolean) => {
    set(motionPreferenceAtom, enabled);
    if (!enabled) set(lastImuArrivalAtom, null);
  }
);

export const barometerWindowAtom = atom<BarometerWindow | null>(null);

export const barometerObservationAtom = atomWithLazy(
  () => storage.getString(STORAGE_KEYS.IMU_BAROMETER_OBSERVATION) === 'true'
);

// Telemetry also opens a pressure window for users who only share observations.
export const ridePressureAssistAtom = atom((get) =>
  get(imuShadowEnabledAtom) && get(barometerObservationAtom)
    ? get(barometerWindowAtom)
    : undefined
);

export const magneticGuidancePreferenceAtom = atomWithLazy(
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

// Only ride guidance publishes this leg. Manual labels and the recorder's
// display-only departure must never select the ETA used by the classifier.
export const recordedGuidanceLegAtom = atom<Leg | undefined>(undefined);

// The foreground recorder owns the sensor during a recording.
// It publishes phase changes and each subsequent stop decision so ride guidance
// can retry a pending arrival when a new stop decision arrives.
export const recordedRidePhaseAtom = atom<{
  phase: StopTrialPhase;
  observation?: StopTrialObservation;
  trial?: ImuStopTrial;
  timeMs: number;
} | null>(null);
