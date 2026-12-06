import { type Station, StopCondition } from '~/@types/graphql';
import getIsPass from './isPass';
import { memoizeWeak } from './memoizeLastCalls';

const asObservedStop = memoizeWeak(
  (station: Station): Station => ({
    ...station,
    stopCondition: StopCondition.All,
  })
);
const asObservedPass = memoizeWeak(
  (station: Station): Station => ({
    ...station,
    stopCondition: StopCondition.Not,
  })
);
export const stationOnObservationDay = (
  station: Station,
  timestamp?: number
) => {
  if (
    timestamp == null ||
    (station.stopCondition !== StopCondition.Holiday &&
      station.stopCondition !== StopCondition.Weekday)
  )
    return station;
  return getIsPass(station, timestamp)
    ? asObservedPass(station)
    : asObservedStop(station);
};
