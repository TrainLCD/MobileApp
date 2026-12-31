import type { LocationObject } from 'expo-location';
import getDistance from 'geolib/es/getDistance';
import { LOCATION_TIME_INTERVAL } from '~/constants/location';
import {
  ARRIVED_MAX_THRESHOLD,
  ARRIVED_MIN_THRESHOLD,
  BAD_ACCURACY_THRESHOLD,
} from '~/constants/threshold';
import type { ImuLegContext } from '~/store/atoms/station';
import { getAccuracyBonus } from '~/utils/accuracyBonus';
import { memoizeWeak } from '~/utils/memoizeLastCalls';
import { sameStop } from '~/utils/stationVisits';
import { observation, point, type RideGuidance } from './engine';
import type { StopFix } from './queries';
import { referenceEnabled } from './testMode';

// The timetable can list multiple line-specific aliases of the target.
// Missing coordinates on any other platform prevent a unique identification.
const otherPlatforms = memoizeWeak((ctx: ImuLegContext) =>
  ctx.stations.filter((s) => !sameStop(s, ctx.target)).map(point)
);

function evaluate({ early, fix, departure, now, target, others }: StopFix) {
  const { accuracy, timestamp, point: center } = fix;
  if (
    !center ||
    !target ||
    accuracy == null ||
    accuracy <= 0 ||
    timestamp == null ||
    timestamp <= departure ||
    now - timestamp > LOCATION_TIME_INTERVAL
  )
    return false;
  const distance = getDistance(center, target);
  // An early stop needs the whole error circle inside the smallest radius
  // (#7717). After the ETA gate, an underground fix may just overlap it (#7741).
  if (
    early
      ? timestamp > now || distance + accuracy >= ARRIVED_MIN_THRESHOLD
      : accuracy < ARRIVED_MIN_THRESHOLD ||
        accuracy >= BAD_ACCURACY_THRESHOLD ||
        distance <= ARRIVED_MIN_THRESHOLD ||
        distance > ARRIVED_MIN_THRESHOLD + accuracy
  )
    return false;
  const limit = ARRIVED_MAX_THRESHOLD + accuracy + getAccuracyBonus(accuracy);
  return others.every((p) => p && getDistance(center, p) > limit);
}

export function matchesStopFix(
  engine: RideGuidance | undefined,
  fix: LocationObject | null,
  context: ImuLegContext,
  departure: number,
  now: number,
  early: boolean
) {
  const sample = observation(fix);
  if (!sample || sameStop(context.origin, context.target)) return false;
  const input: StopFix = {
    op: 'stopFix',
    early,
    fix: sample,
    departure,
    now,
    target: point(context.target),
    others: otherPlatforms(context),
  };
  return engine
    ? engine.query(input, () => evaluate(input))
    : referenceEnabled && evaluate(input);
}
