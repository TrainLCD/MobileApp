import { atom } from 'jotai';
import { atomWithLazy } from 'jotai/vanilla/utils';
import { STORAGE_KEYS } from '~/constants/storage';
import type { BarometerWindow } from '~/lib/barometerWindow';
import type { RideTrial } from '~/lib/imuParity';
import type { Leg } from '~/lib/imuShadow';
import type {
  StopTrialLeg,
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

// Barometer and magnetic stop assistance are forced on whenever subway support is enabled.
// Telemetry also opens a pressure window for users who only share observations.
export const ridePressureAssistAtom = atom((get) =>
  get(imuShadowEnabledAtom) ? get(barometerWindowAtom) : undefined
);

export const imuMagneticGuidanceAtom = atom((get) => get(imuShadowEnabledAtom));

// Exposed only while the recorder synchronously publishes its final phase reset.
export const backgroundTrialHandoffAtom = atom<RideTrial | null>(null);

// IMU recordings compare guidance against raw GPS.
export const shadowRecordingActiveAtom = atom(false);

export const imuRecordingActiveAtom = atom(false);

// Only ride guidance publishes this leg. Manual labels and the recorder's
// display-only departure must never select the ETA used by the classifier.
export const recordedGuidanceLegAtom = atom<
  | (Leg &
      StopTrialLeg & {
        rideKey?: symbol;
        hasPendingDeparture?: () => boolean;
        retryDeparture?: (timeMs: number) => void;
      })
  | undefined
>(undefined);

// The foreground recorder owns the sensor during a recording.
// It publishes phase changes and each subsequent stop decision so ride guidance
// can retry a pending arrival when a new stop decision arrives.
export const recordedRidePhaseAtom = atom<{
  rideKey?: symbol;
  phase: StopTrialPhase;
  observation?: StopTrialObservation;
  trial?: RideTrial;
  timeMs: number;
} | null>(null);
