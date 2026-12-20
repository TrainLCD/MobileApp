import type { LocationObject } from 'expo-location';
import type { Station } from '~/@types/graphql';
import type { LocationProcessingOutcome } from '~/utils/locationDeliveryDiagnostics';
import { memoizeLastCalls } from '~/utils/memoizeLastCalls';
import { comparisonTotals, nativeComparison } from './rustComparison';

type Point = { latitude: number; longitude: number };
type Stop = { id: number | null; point: Point | null };
type Preferred = { station: Stop; routeIndex: number | null };
type Radii = { arrivedThreshold: number; approachingThreshold: number };
type Clock = { timestamp: number | null; nowMs: number };
export type GpsEvent = { kind: 'gps' } & (
  | { op: 'resetClock' | 'resetFilter' }
  | ({ op: 'probe' } & Clock)
  | ({
      op: 'fix';
      ios: boolean;
      point: Point;
      accuracy: number | null;
      positiveInfinity: boolean;
      maxAccuracy: number | null;
      etaRejected: boolean;
    } & Clock)
  | { op: 'route'; stations: Stop[] }
  | {
      op: 'nearest';
      position: 'filtered' | { external: Point | null };
      current: Preferred | null;
      next: Preferred | null;
    }
  | { op: 'threshold'; current: Point | null; next: Point | null }
  | {
      op: 'effective';
      base: Radii;
      accuracy: number | null;
      targetSpeed: number | null;
    }
);

export type GpsResult =
  | null
  | boolean
  | Radii
  | { id: number | null; routeIndex: number | null }
  | {
      outcome: LocationProcessingOutcome;
      point: Point | null;
      history: number[];
      skipSmoothing: boolean;
      outlier: boolean;
    };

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
