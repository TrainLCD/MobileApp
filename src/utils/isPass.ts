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
    const etaVisits = physicalVisitIndices(stops, samePhysicalStop);
    const routeVisits = physicalVisitIndices(
      stations,
      (a, b) =>
        (a.id != null && a.id === b.id) ||
        (a.groupId != null && a.groupId === b.groupId)
    );
    const alignVisits = (
      etaId: (s: RouteStop) => number | null | undefined,
      routeId: (s: Station) => number | null | undefined
    ) => {
      const timetable = indexVisits(stops, etaVisits, etaId);
      const route = indexVisits(stations, routeVisits, routeId);
      return (stop: RouteStop, index: number) => {
        const id = etaId(stop);
        if (id == null) return undefined;
        const visits = route.byId.get(id);
        if (!visits || visits.length !== timetable.byId.get(id)?.length)
          return undefined;
        const ordinal = timetable.ordinal[index];
        return visits[
          travelsInStoredOrder ? ordinal : visits.length - 1 - ordinal
        ];
      };
    };
    const byGroup = alignVisits(
      (s) => s.stationGroupId,
      (s) => s.groupId
    );
    const byId = alignVisits(
      (s) => s.stationId,
      (s) => s.id
    );
    const platforms = stops.map((stop, i) => byGroup(stop, i) ?? byId(stop, i));
    const candidates = platforms.map((visit, i) => {
      // An ID can belong to a different visit to this group. First locate the
      // physical visit in travel order, then choose its line-specific row.
      if (!visit) return undefined;
      const exact = visit.filter(
        (row) => stations[row].id === stops[i].stationId
      );
      return exact.length ? exact : visit;
    });
    const stationAt = (index: number, includePassing = false) => {
      const rows = candidates[index];
      const row =
        rows?.find((i) => !getIsPass(stations[i])) ??
        (includePassing ? rows?.[0] : undefined);
      return row == null ? undefined : stations[row];
    };
    // Route order, including passing platforms, is independent of today's stops.
    const platformIds = platforms.map((visit) =>
      visit?.flatMap((i) => stations[i].id ?? [])
    );
    const indexOfStation = (station: Station, start = 0) => {
      const id = station.id;
      if (id != null) {
        const matches = (i: number) =>
          platformIds[i]?.includes(id) ?? stops[i].stationId === id;
        if (stops.some((_, i) => matches(i)))
          return stops.findIndex((_, i) => i >= start && matches(i));
      }
      return stops.findIndex(
        (stop, i) =>
          i >= start &&
          station.groupId != null &&
          stop.stationGroupId === station.groupId
      );
    };
    return {
      stationAt,
      indexOfStation,
      platformIds,
      servesStop: (_stop: RouteStop, index: number) =>
        candidates[index] == null || stationAt(index) != null,
    };
  }
);

export default getIsPass;
