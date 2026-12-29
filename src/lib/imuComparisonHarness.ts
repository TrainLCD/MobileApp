import type { Report } from './imuHandoff';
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
function imuComparison(report?: Report): CompareImu | null {
  const compare: CompareImu | null = nativeComparison(
    'IMU',
    totals,
    eventTimeMs,
    undefined,
    report
  );
  if (!compare) report?.(null, 'error');
  return compare;
}

export function rideEstimator(
  leg: Leg,
  receivedAtMs?: number,
  report?: Report
): RideEstimator {
  const estimator = new ImuShadowEstimator(leg, receivedAtMs);
  const compare = imuComparison(report);
  return compare
    ? compareEstimator(estimator, compare, receivedAtMs)
    : estimator;
}
export function rideTrial(trial: ImuStopTrial, report?: Report): RideTrial {
  const compare = imuComparison(report);
  return compare ? compareTrial(trial, compare) : trial;
}

if (__DEV__ && totals) {
  Object.assign(globalThis, { trainLCDImuStatus: () => ({ ...totals }) });
}
