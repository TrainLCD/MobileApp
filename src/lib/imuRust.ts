import { requireOptionalNativeModule } from 'expo';
import {
  type CompareImu,
  compareEstimator,
  compareTrial,
  eventTimeMs,
  imuDifference,
  type RideEstimator,
  type RideTrial,
} from './imuParity';
import { ImuShadowEstimator, type Leg } from './imuShadow';
import type { ImuStopTrial } from './imuStopTrial';

type NativeModule = {
  available: boolean;
  ImuSession: new () => { send(event: string): string | null };
};

// Totals span handoffs and leg changes. A silent log alone cannot distinguish
// a successful comparison from a build without the optional library.
const totals =
  __DEV__ && process.env.EXPO_PUBLIC_IMU_PROFILE === '1'
    ? { sessions: 0, matches: 0, mismatches: 0, errors: 0 }
    : null;

// Each comparison belongs to the original TS object's lifetime, including
// handoff and resubscription. Never publish a second decision to ride atoms.
function nativeComparison(): CompareImu | null {
  if (!__DEV__ || process.env.EXPO_PUBLIC_IMU_ENGINE === 'typescript')
    return null;
  try {
    const module = requireOptionalNativeModule<NativeModule>('TrainLCDImu');
    if (!module?.available) return null;
    const session = new module.ImuSession();
    if (totals) totals.sessions++;
    let active = true;
    return (event, expected) => {
      if (!active) return;
      try {
        const output = session.send(JSON.stringify(event));
        if (output == null) throw new Error();
        const field = imuDifference(expected, JSON.parse(output));
        if (field) {
          active = false;
          if (totals) totals.mismatches++;
          console.warn(
            '[IMU] Rust mismatch',
            event.kind,
            field,
            eventTimeMs(event)
          );
        } else if (totals) totals.matches++;
      } catch {
        active = false;
        if (totals) totals.errors++;
        console.warn('[IMU] Rust comparison failed', event.kind);
      }
    };
  } catch {
    if (totals) totals.errors++;
    console.warn('[IMU] Rust comparison unavailable');
    return null;
  }
}

export function rideEstimator(leg: Leg, receivedAtMs?: number): RideEstimator {
  const estimator = new ImuShadowEstimator(leg, receivedAtMs);
  const compare = nativeComparison();
  return compare
    ? compareEstimator(estimator, compare, receivedAtMs)
    : estimator;
}
export function rideTrial(trial: ImuStopTrial): RideTrial {
  const compare = nativeComparison();
  return compare ? compareTrial(trial, compare) : trial;
}

// Explicit opt-in for the development console. Keep the recording and scores
// on-device and load the replay harness only on demand.
if (__DEV__ && totals) {
  Object.assign(globalThis, {
    trainLCDImuStatus: () => ({ ...totals }),
    trainLCDImuProfile: (engine: 'rust' | 'typescript') =>
      (
        require('./imuProfile') as typeof import('./imuProfile')
      ).profileLastRide(engine),
  });
}
