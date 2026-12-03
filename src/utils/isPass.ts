import { type Station, StopCondition } from '~/@types/graphql';
import {
  findImuOriginIndex,
  getVisitTimings,
  physicalVisitIndices,
  type RouteStop,
  samePhysicalStop,
} from '~/lib/imuShadow';
import { getIsHoliday } from './isHoliday';
import { memoizeLastCalls } from './memoizeLastCalls';
import {
  distinctStopsOnLine,
  stationVisitIndices,
  uniqueVisitIndex,
} from './stationVisits';

// NOTE: 以前 lodash.memoize で Station オブジェクトを キャッシュキーにしていたが、
//   1) Station の参照が常に新しくなるため LRU 無しのキャッシュが無限に膨張する
//   2) 祝日/平日判定が初回呼び出し時点に固定され、日付跨ぎでステイル化する
// という致命的な問題があった。中身は単純な enum スイッチで memoize 自体のコストの方が
// 高いため、素直に毎回計算する。
const getIsPass = (
  station: Station | undefined,
  observedAt?: number
): boolean => {
  const condition = station?.stopCondition;
  const holiday =
    observedAt != null &&
    (condition === StopCondition.Weekday || condition === StopCondition.Holiday)
      ? getIsHoliday(new Date(observedAt))
      : undefined;
  return getIsPassFromStopCondition(condition, holiday);
};

export const getIsPassFromStopCondition = (
  stopCondition: StopCondition | undefined | null,
  holiday?: boolean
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
      return holiday ?? getIsHoliday(new Date());
    case StopCondition.Holiday:
      return !(holiday ?? getIsHoliday(new Date()));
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
    const appStations = new Map(stations.map((s) => [s.id, s]));
    const etaVisits = physicalVisitIndices(stops, (a, b) => {
      if (!samePhysicalStop(a, b)) return false;
      const first = appStations.get(a.stationId);
      const second = appStations.get(b.stationId);
      return !first || !second || !distinctStopsOnLine(first, second);
    });
    const routeVisits = stationVisitIndices(stations);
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
    const candidates = platforms.slice();
    for (const visit of etaVisits) {
      const ids = new Set(visit.map((i) => stops[i].stationId));
      for (const index of visit) {
        const rows = platforms[index];
        if (!rows) continue;
        const exact = rows.filter(
          (i) => stations[i].id === stops[index].stationId
        );
        // One ETA row can represent both an incoming stop and an outgoing pass.
        // A platform with its own ETA row keeps that row's stopping condition.
        const unlisted = rows.filter((i) => !ids.has(stations[i].id));
        candidates[index] =
          exact.length || unlisted.length ? [...exact, ...unlisted] : undefined;
      }
    }
    const platformRowAt = (index: number, holiday?: boolean) =>
      candidates[index]?.find(
        (i) => !getIsPassFromStopCondition(stations[i].stopCondition, holiday)
      );
    const stationAt = (index: number) => {
      const row = platformRowAt(index);
      return row == null ? undefined : stations[row];
    };
    // Route order, including passing platforms, is independent of today's stops.
    const platformIds = platforms.map((visit) =>
      visit?.flatMap((i) => stations[i].id ?? [])
    );
    const matchesAt = (station: Station, index: number) => {
      const ids = platformIds[index];
      if (station.id != null && ids?.length) return ids.includes(station.id);
      const stop = stops[index];
      return (
        (station.id != null && station.id === stop.stationId) ||
        (station.groupId != null && station.groupId === stop.stationGroupId)
      );
    };
    const observedOriginIndex = (station: Station, observedAt?: number) => {
      const holiday =
        observedAt == null ? undefined : getIsHoliday(new Date(observedAt));
      // When the timetable and the app both resolve the same unique platform ID,
      // a return call at identical coordinates can still be distinguished.
      const id = station.id;
      const exact =
        id == null
          ? -1
          : uniqueVisitIndex(etaVisits, (visit) =>
              visit.some((i) => stops[i].stationId === station.id)
            );
      const identified =
        exact >= 0 &&
        id != null &&
        etaVisits[exact].some((i) => platformIds[i]?.includes(id)) &&
        uniqueVisitIndex(etaVisits, (visit) =>
          visit.some((i) => matchesAt(station, i))
        ) === exact;
      return findImuOriginIndex(
        stops,
        station.id,
        station.groupId,
        {
          visits: etaVisits,
          servesStop: (stop, i) => servesStop(stop, i, holiday),
        },
        (i) => {
          if (identified) return etaVisits[exact].includes(i);
          if (matchesAt(station, i)) return true;
          if (
            station.groupId == null ||
            stops[i].stationGroupId !== station.groupId
          )
            return false;
          const rows = platforms[i];
          return (
            !rows?.length ||
            rows.some((row) => {
              const other = stations[row];
              return (
                station.latitude == null ||
                station.longitude == null ||
                other.latitude == null ||
                other.longitude == null ||
                (station.latitude === other.latitude &&
                  station.longitude === other.longitude)
              );
            })
          );
        }
      );
    };
    const servesPlatformAt = (
      station: Station,
      i: number,
      holiday: boolean
    ) => {
      if (
        !stops[i].stopsHere ||
        getIsPassFromStopCondition(station.stopCondition, holiday)
      )
        return false;
      if (candidates[i])
        return candidates[i].some(
          (row) =>
            stations[row] === station ||
            (station.id != null &&
              stations[row].id === station.id &&
              !getIsPassFromStopCondition(stations[row].stopCondition, holiday))
        );
      return station.id != null && station.id === stops[i].stationId;
    };
    // The selected line includes pass platforms that the timetable can omit.
    const orderedVisits = travelsInStoredOrder
      ? routeVisits
      : [...routeVisits].reverse();
    const indexOfStation = (station: Station, start = 0) => {
      const match = (rows: number[]) =>
        rows.some(
          (i) =>
            stations[i].id === station.id &&
            stations[i].latitude === station.latitude &&
            stations[i].longitude === station.longitude
        );
      return orderedVisits.findIndex((rows, i) => i >= start && match(rows));
    };
    const servesStop = (_stop: RouteStop, index: number, holiday?: boolean) =>
      candidates[index] == null || platformRowAt(index, holiday) != null;
    const timings = memoizeLastCalls(
      (holiday: boolean, retainedVisit?: readonly number[]) =>
        getVisitTimings(stops, etaVisits, (row, i) =>
          servesStop(row, i, retainedVisit?.includes(i) ? !holiday : holiday)
        )
    );
    const servedIdsAt = (index: number, holiday?: boolean) =>
      candidates[index]?.flatMap((row) =>
        getIsPassFromStopCondition(stations[row].stopCondition, holiday)
          ? []
          : (stations[row].id ?? [])
      ) ?? [];
    // A GPS anchor uses an app platform ID, or the timetable ID on an unmapped visit.
    const anchorIdsAt = (i: number, holiday: boolean) => {
      if (!stops[i].stopsHere || !servesStop(stops[i], i, holiday)) return [];
      if (platformIds[i]?.length) return servedIdsAt(i, holiday);
      const id = stops[i].stationId;
      return id == null ? [] : [id];
    };
    return {
      visits: etaVisits,
      stationAt,
      platformRowAt,
      servedIdsAt,
      anchorIdsAt,
      indexOfStation,
      matchesAt,
      platformIds,
      observedOriginIndex,
      servesPlatformAt,
      servesStop,
      timings,
    };
  }
);

export default getIsPass;
