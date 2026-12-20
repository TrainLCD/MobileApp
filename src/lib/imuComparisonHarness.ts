import {
  type CompareImu,
  compareEstimator,
  compareTrial,
  eventTimeMs,
  type RideEstimator,
  type RideTrial,
} from './imuParity';
import { ImuShadowEstimator, type Leg } from './imuShadow';
import type { ImuStopTrial } from './imuStopTrial';
import { comparisonTotals, nativeComparison } from './rustComparison';

const totals = comparisonTotals();
const imuComparison = (): CompareImu | null =>
  nativeComparison('IMU', totals, eventTimeMs);

export function rideEstimator(leg: Leg, receivedAtMs?: number): RideEstimator {
  const estimator = new ImuShadowEstimator(leg, receivedAtMs);
  const compare = imuComparison();
  return compare
    ? compareEstimator(estimator, compare, receivedAtMs)
    : estimator;
}
export function rideTrial(trial: ImuStopTrial): RideTrial {
  const compare = imuComparison();
  return compare ? compareTrial(trial, compare) : trial;
}

if (__DEV__ && totals) {
  Object.assign(globalThis, { trainLCDImuStatus: () => ({ ...totals }) });
}
