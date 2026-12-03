import { type Station, StopCondition } from '~/@types/graphql';
import {
  physicalVisitIndices,
  type RouteStop,
  samePhysicalStop,
} from '~/lib/imuShadow';
import { getIsHoliday } from './isHoliday';
import { memoizeLastCalls } from './memoizeLastCalls';

// NOTE: 以前 lodash.memoize で Station オブジェクトを キャッシュキーにしていたが、
//   1) Station の参照が常に新しくなるため LRU 無しのキャッシュが無限に膨張する
//   2) 祝日/平日判定が初回呼び出し時点に固定され、日付跨ぎでステイル化する
// という致命的な問題があった。中身は単純な enum スイッチで memoize 自体のコストの方が
// 高いため、素直に毎回計算する。
const getIsPass = (station: Station | undefined): boolean =>
  getIsPassFromStopCondition(station?.stopCondition);

export const getIsPassFromStopCondition = (
  stopCondition: StopCondition | undefined | null
) => {
  switch (stopCondition) {
    case StopCondition.All:
    case StopCondition.PartialStop: // 一部停車は一旦停車扱い
    case StopCondition.Partial: // 一部通過は停車扱い
      return false;
    case StopCondition.Not:
      return true;
    case StopCondition.Weekday:
      // 若干分かりづらい感じはするけど休日に飛ばすという意味
      return getIsHoliday(new Date());
    case StopCondition.Holiday:
      return !getIsHoliday(new Date());
    default:
      return false;
  }
};

// For each line-specific ID, remember which physical visit each row belongs to.
const indexVisits = <T>(
  rows: readonly T[],
  visits: number[][],
  getId: (row: T) => number | null | undefined
) => {
  const byId = new Map<number, number[][]>();
  const ordinal: number[] = [];
  for (const visit of visits) {
    const ids = new Set(visit.map((i) => getId(rows[i])));
    for (const id of ids) {
      if (id == null) continue;
      const previous = byId.get(id) ?? [];
      const indices = visit.filter((i) => getId(rows[i]) === id);
      for (const i of indices) ordinal[i] = previous.length;
      previous.push(indices);
      byId.set(id, previous);
    }
  }
  return { byId, ordinal };
};

// Consecutive transfer rows can be collapsed in the app but retained by ETA.
// Compare visits in travel order, evaluating the stop condition on each use.
export const getTimetableService = memoizeLastCalls(
  (
    stops: readonly RouteStop[],
    stations: Station[],
    travelsInStoredOrder: boolean
  ) => {
    const timetable = indexVisits(
      stops,
      physicalVisitIndices(stops, samePhysicalStop),
      (stop) => stop.stationId
    );
    const route = indexVisits(
      stations,
      physicalVisitIndices(
        stations,
        (a, b) =>
          (a.id != null && a.id === b.id) ||
          (a.groupId != null && a.groupId === b.groupId)
      ),
      (station) => station.id
    );
    const candidates = stops.map((stop, index) => {
      if (stop.stationId == null) return undefined;
      const visits = route.byId.get(stop.stationId);
      if (!visits) return undefined;
      if (visits.length !== timetable.byId.get(stop.stationId)?.length)
        return visits.flat();
      const ordinal = timetable.ordinal[index];
      return visits[
        travelsInStoredOrder ? ordinal : visits.length - 1 - ordinal
      ];
    });
    const stationAt = (index: number) => {
      const row = candidates[index]?.find((i) => !getIsPass(stations[i]));
      return row == null ? undefined : stations[row];
    };
    return {
      stationAt,
      servesStop: (_stop: RouteStop, index: number) =>
        candidates[index] == null || stationAt(index) != null,
    };
  }
);

export default getIsPass;
