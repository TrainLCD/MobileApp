import type { createStore } from 'jotai';
import { imuComparisonResult } from './imuMetrics';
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
type Store = ReturnType<typeof createStore>;
function imuComparison(store?: Store): CompareImu | null {
  const compare: CompareImu | null = nativeComparison(
    'IMU',
    totals,
    eventTimeMs,
    undefined,
    (event, result, field) => imuComparisonResult(store, event, result, field)
  );
  if (!compare) imuComparisonResult(store, null, 'error');
  return compare;
}

export function rideEstimator(
  leg: Leg,
  receivedAtMs?: number,
  store?: Store
): RideEstimator {
  const estimator = new ImuShadowEstimator(leg, receivedAtMs);
  const compare = imuComparison(store);
  return compare
    ? compareEstimator(estimator, compare, receivedAtMs)
    : estimator;
}
export function rideTrial(trial: ImuStopTrial, store?: Store): RideTrial {
  const compare = imuComparison(store);
  return compare ? compareTrial(trial, compare) : trial;
}

if (__DEV__ && totals) {
  Object.assign(globalThis, { trainLCDImuStatus: () => ({ ...totals }) });
}
