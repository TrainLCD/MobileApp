// Test-only TypeScript reference for Jest and the CLI parity replay.

import type { LocationObject } from 'expo-location';
import findNearest from 'geolib/es/findNearest';
import getDistance from 'geolib/es/getPreciseDistance';
import type { Station } from '~/@types/graphql';
import {
  APPROACHING_MAX_THRESHOLD,
  APPROACHING_MIN_THRESHOLD,
  ARRIVED_MAX_THRESHOLD,
  ARRIVED_MIN_THRESHOLD,
} from '~/constants/threshold';
import {
  getAccuracyBonus,
  getEffectiveArrivalThreshold,
} from '~/utils/accuracyBonus';
import type { LocationProcessingOutcome } from '~/utils/locationDeliveryDiagnostics';
import { memoizeLastCalls, memoizeWeak } from '~/utils/memoizeLastCalls';
import type { GpsEvent, GpsResult } from './gpsRust';
import { comparisonTotals, nativeComparison } from './rustComparison';

type Point = { latitude: number; longitude: number };
type Stop = { id: number | null; point: Point | null };
type Radii = { arrivedThreshold: number; approachingThreshold: number };
const finite = (n: number | null | undefined) =>
  n != null && Number.isFinite(n) ? n : null;
const point = (
  coords?: Pick<Station, 'latitude' | 'longitude'> | null
): Point | null =>
  coords?.latitude != null && coords.longitude != null
    ? { latitude: coords.latitude, longitude: coords.longitude }
    : null;
const stop = (s: Station): Stop => ({ id: s.id ?? null, point: point(s) });

const totals = comparisonTotals();
if (__DEV__ && totals) {
  Object.assign(globalThis, { trainLCDGpsStatus: () => ({ ...totals }) });
}

// Use the same lifetime as the TS delivery clock and filter. Route changes
// must never clear a pending recovery or reopen processed timestamps.
function createComparison() {
  const send = nativeComparison<GpsEvent, GpsResult>(
    'GPS',
    totals,
    (event) =>
      'timestamp' in event ? (event.timestamp ?? undefined) : undefined,
    () => {
      comparison = null;
    }
  );
  if (!send) return null;
  let lastAccepted: LocationObject | null = null;
  let route: Station[] | undefined;
  const indices = new Map<Station, number>();
  const index = (station: Station) => indices.get(station) ?? null;
  const preferred = (station?: Station) =>
    station ? { station: stop(station), routeIndex: index(station) } : null;

  return {
    resetClock: () => send({ kind: 'gps', op: 'resetClock' }, null),
    resetFilter: () => {
      lastAccepted = null;
      send({ kind: 'gps', op: 'resetFilter' }, null);
    },
    probe(timestamp: number, nowMs: number, fresh: boolean) {
      send(
        { kind: 'gps', op: 'probe', timestamp: finite(timestamp), nowMs },
        fresh
      );
    },
    fix(
      location: LocationObject,
      nowMs: number,
      maxAccuracy: number | null,
      ios: boolean,
      result: {
        outcome: LocationProcessingOutcome;
        displayed: LocationObject | null;
        history: number[];
        skipSmoothing: boolean;
        outlier: boolean;
      }
    ) {
      const { outcome, displayed, history, skipSmoothing, outlier } = result;
      if (outcome === 'accepted') lastAccepted = displayed;
      const { latitude, longitude, accuracy } = location.coords;
      send(
        {
          kind: 'gps',
          op: 'fix',
          nowMs,
          timestamp: finite(location.timestamp),
          point: { latitude, longitude },
          accuracy: finite(accuracy),
          positiveInfinity: accuracy === Number.POSITIVE_INFINITY,
          maxAccuracy,
          ios,
          etaRejected: outcome === 'rejectedByEta',
        },
        {
          outcome,
          point: outcome === 'accepted' ? point(displayed?.coords) : null,
          history,
          skipSmoothing,
          outlier,
        }
      );
    },
    // Multiple hooks observe the same committed render. Only transmit the
    // route on replacement, preserving gaps and duplicate station IDs.
    nearest: memoizeLastCalls(
      (
        stations: Station[],
        location: LocationObject | null,
        current: Station | undefined,
        next: Station | undefined,
        result: Station | undefined
      ) => {
        if (route !== stations) {
          route = stations;
          indices.clear();
          const stops = stations.map((station, i) => {
            // The same ID can occur twice. Match the first reference, like indexOf.
            if (!indices.has(station)) indices.set(station, i);
            return stop(station);
          });
          send({ kind: 'gps', op: 'route', stations: stops }, null);
        }
        send(
          {
            kind: 'gps',
            op: 'nearest',
            // Only use the Rust fix for its corresponding committed render.
            // Simulation, manual writes and older renders have their own point.
            position:
              location && location === lastAccepted
                ? 'filtered'
                : { external: point(location?.coords) },
            current: preferred(current),
            next: preferred(next),
          },
          result ? { id: result.id ?? null, routeIndex: index(result) } : null
        );
      },
      1
    ),
    threshold: memoizeLastCalls(
      (
        current: Station | undefined,
        next: Station | undefined,
        arrivedThreshold: number,
        approachingThreshold: number
      ) => {
        send(
          {
            kind: 'gps',
            op: 'threshold',
            current: point(current),
            next: point(next),
          },
          { arrivedThreshold, approachingThreshold }
        );
      },
      1
    ),
    effective(
      base: Radii,
      accuracy: number | null | undefined,
      targetSpeed: number | null | undefined,
      result: Radii
    ) {
      send(
        {
          kind: 'gps',
          op: 'effective',
          base,
          accuracy: finite(accuracy),
          targetSpeed: finite(targetSpeed),
        },
        result
      );
    },
  };
}

let comparison: ReturnType<typeof createComparison> | undefined;
export const gpsComparison = () => {
  if (comparison === undefined) comparison = createComparison();
  return comparison;
};

// GPS更新(Androidは約10秒間隔、iOSは移動距離基準)ごとに走る計算のため、
// 複数のフックインスタンス間で結果を共有できるようモジュールレベルでメモ化する。

// 座標が有効な駅リスト(駅リスト変更時にだけ作り直す)
const getValidStations = memoizeWeak((stations: Station[]): Station[] =>
  stations.filter((s) => s.latitude != null && s.longitude != null)
);

// findNearestへ毎回渡す座標タプルも駅リスト変更時にだけ作り直す
const getStationCoordinates = memoizeWeak((validStations: Station[]) =>
  validStations.map((sta) => ({
    latitude: sta.latitude as number,
    longitude: sta.longitude as number,
  }))
);

const computeNearestStation = memoizeLastCalls(
  (
    validStations: Station[],
    stationCoordinates: { latitude: number; longitude: number }[],
    latitude: number | undefined,
    longitude: number | undefined,
    currentStation: Station | undefined,
    nextStation: Station | undefined
  ): Station | undefined => {
    if (
      latitude == null ||
      longitude == null ||
      stationCoordinates.length === 0
    ) {
      return undefined;
    }

    const nearestCoordinates = findNearest(
      { latitude, longitude },
      stationCoordinates
    ) as { latitude: number; longitude: number } | undefined;

    if (!nearestCoordinates) {
      return undefined;
    }

    // currentStation / nextStation は到着判定で頻繁に最寄りになるため
    // validStations全体の走査前にショートサーキットして O(1) で返す
    if (
      currentStation?.latitude === nearestCoordinates.latitude &&
      currentStation?.longitude === nearestCoordinates.longitude
    ) {
      return currentStation;
    }
    if (
      nextStation?.latitude === nearestCoordinates.latitude &&
      nextStation?.longitude === nearestCoordinates.longitude
    ) {
      return nextStation;
    }

    // 同座標の駅が複数あるケースに備えて先頭一致を返す
    return validStations.find(
      (sta) =>
        sta.latitude === nearestCoordinates.latitude &&
        sta.longitude === nearestCoordinates.longitude
    );
  },
  4
);

const clamp = (value: number, min: number, max: number): number =>
  Math.max(min, Math.min(max, value));

export const gpsGeometry: typeof import('./gpsRust').gpsGeometry = {
  nearest(stations, location, current, next) {
    const valid = getValidStations(stations);
    const nearest = computeNearestStation(
      valid,
      getStationCoordinates(valid),
      location?.coords.latitude,
      location?.coords.longitude,
      current,
      next
    );
    gpsComparison()?.nearest(stations, location, current, next, nearest);
    return nearest;
  },
  threshold(current, next) {
    const a = point(current);
    const b = point(next);
    const distance = a && b ? getDistance(a, b) : null;
    const arrivedThreshold = distance
      ? clamp(distance / 4, ARRIVED_MIN_THRESHOLD, ARRIVED_MAX_THRESHOLD)
      : ARRIVED_MAX_THRESHOLD;
    const approachingThreshold = distance
      ? clamp(
          distance / 2,
          APPROACHING_MIN_THRESHOLD,
          APPROACHING_MAX_THRESHOLD
        )
      : APPROACHING_MAX_THRESHOLD;
    gpsComparison()?.threshold(
      current,
      next,
      arrivedThreshold,
      approachingThreshold
    );
    return { arrivedThreshold, approachingThreshold };
  },
  effective(arrivedThreshold, approachingThreshold, accuracy, targetSpeed) {
    const result = {
      arrivedThreshold: getEffectiveArrivalThreshold(
        arrivedThreshold,
        accuracy,
        targetSpeed
      ),
      approachingThreshold: approachingThreshold + getAccuracyBonus(accuracy),
    };
    gpsComparison()?.effective(
      { arrivedThreshold, approachingThreshold },
      accuracy,
      targetSpeed,
      result
    );
    return result;
  },
};
