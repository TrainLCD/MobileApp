import type { Report } from './imuHandoff';
import {
  type CompareImu,
  compareEstimator,
  compareTrial,
  eventTimeMs,
  type ImuState,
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
  source: Leg | ImuShadowEstimator,
  receivedAtMs?: number,
  report?: Report,
  state?: ImuState
): RideEstimator {
  const estimator =
    source instanceof ImuShadowEstimator
      ? source
      : new ImuShadowEstimator(source, receivedAtMs);
  const compare = imuComparison(report);
  return compare
    ? compareEstimator(estimator, compare, receivedAtMs, state)
    : estimator;
}
export function rideTrial(
  trial: ImuStopTrial,
  report?: Report,
  state?: ImuState
): RideTrial {
  const compare = imuComparison(report);
  return compare ? compareTrial(trial, compare, state) : trial;
}

if (__DEV__ && totals) {
  Object.assign(globalThis, { trainLCDImuStatus: () => ({ ...totals }) });
}
