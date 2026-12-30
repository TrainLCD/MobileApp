import type { LocationObject } from 'expo-location';
import type { Station } from '~/@types/graphql';
import { store } from '~/store';
import type { LocationProcessingOutcome } from '~/utils/locationDeliveryDiagnostics';
import { memoizeLastCalls } from '~/utils/memoizeLastCalls';
import { rideGuidanceAtom } from './rideGuidance/engine';
import {
  GpsDeliveryError,
  openRideSession,
  RideBridgeError,
} from './rideSession';

type Point = { latitude: number; longitude: number };
type Stop = { id: number | null; point: Point | null };
type Preferred = { station: Stop; routeIndex: number | null };
type Radii = { arrivedThreshold: number; approachingThreshold: number };
type Clock = { timestamp: number | null; nowMs: number };
export type GpsEvent = { kind: 'gps'; checkpoint?: boolean } & (
  | { op: 'restore'; state: string }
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
  | ({
      op: 'begin';
      accuracy: number | null;
      positiveInfinity: boolean;
      maxAccuracy: number | null;
    } & Clock)
  | {
      op: 'finish';
      timestamp: number | null;
      ios: boolean;
      point: Point;
      accuracy: number | null;
      positiveInfinity: boolean;
      etaRejected: boolean;
    }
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

// The CLI replay injects its reference observer in Jest. Neither mobile build
// runs a second filter or publishes a second decision.
export const gpsComparison = (): ReturnType<
  typeof import('./gpsComparisonHarness').gpsComparison
> => null;

let session: ReturnType<typeof openRideSession> | undefined;
let checkpoint: string | undefined;
let cachedRoute: Extract<GpsEvent, { op: 'route' }> | undefined;
let legacy = false;
// begin reserves a delivery time before the app evaluates ETA. Only finish
// commits an eligible fix. Accuracy rejections are final at begin.
let pending: { timestamp: number; before: string | undefined } | undefined;

function openGps() {
  const next = openRideSession();
  if (checkpoint) {
    // Re-encode only on recovery. JS accepts 0.0 as an integer, while
    // serde requires an integer token for the rejection counter.
    const state = JSON.stringify(JSON.parse(checkpoint));
    if (next({ kind: 'gps', op: 'restore', state }) !== null)
      throw new RideBridgeError('Invalid GPS restore');
  }
  if (cachedRoute && next(cachedRoute) !== null)
    throw new RideBridgeError('Invalid GPS route');
  return next;
}

function request<T>(event: GpsEvent): T {
  session ??= openGps();
  if (event.op === 'route') {
    const reply = session<T>(event);
    if (reply !== null) throw new RideBridgeError('Invalid GPS route');
    cachedRoute = event;
    return reply;
  }
  if (
    legacy ||
    event.op === 'probe' ||
    event.op === 'nearest' ||
    event.op === 'threshold' ||
    event.op === 'effective'
  )
    return session<T>(event);
  const reply = session<T | [T, string]>({ ...event, checkpoint: true });
  if (!Array.isArray(reply)) {
    // Older native binaries ignore the checkpoint request. Keep the original
    // session rather than silently resetting its filter on the next error.
    if (checkpoint !== undefined)
      throw new RideBridgeError('Missing GPS state');
    legacy = true;
    return reply;
  }
  checkpoint = reply[1];
  return reply[0];
}

function send<T = void>(event: GpsEvent): T {
  try {
    return request<T>(event);
  } catch (error) {
    if (legacy || !(error instanceof RideBridgeError)) throw error;
    // A lost reply may have advanced the native delivery clock. Retry only
    // the bridge event, never the ETA hold, location publication or notices.
    session = undefined;
    try {
      return store
        .get(rideGuidanceAtom)
        .measureRecovery('gps', () => request<T>(event));
    } catch (retryError) {
      session = undefined;
      throw retryError;
    }
  }
}
// Only a failed delivery is safe to defer. A subscriber can also throw a
// bridge error (e.g. a geometry query) after the location was published.
function deliver<T>(
  event: Extract<GpsEvent, { op: 'probe' | 'begin' | 'finish' }>
): T {
  try {
    return send<T>(event);
  } catch (error) {
    if (error instanceof RideBridgeError)
      throw new GpsDeliveryError(error.message);
    throw error;
  }
}

let route: Station[] | undefined;
let indices = new Map<Station, number>();
function preferred(station: Station | undefined, externalIndex: number) {
  return station
    ? {
        station: stop(station),
        routeIndex: indices.get(station) ?? externalIndex,
      }
    : null;
}
export const gpsEngine = {
  resetClock() {
    pending = undefined;
    send({ kind: 'gps', op: 'resetClock' });
  },
  resetFilter() {
    pending = undefined;
    send({ kind: 'gps', op: 'resetFilter' });
  },
  probe: (timestamp: number, nowMs: number) =>
    deliver<boolean>({
      kind: 'gps',
      op: 'probe',
      timestamp: finite(timestamp),
      nowMs,
    }),
  begin(location: LocationObject, nowMs: number, maxAccuracy: number | null) {
    const { accuracy } = location.coords;
    const before = checkpoint;
    const result = deliver<
      'accepted' | 'rejectedAsDuplicate' | 'rejectedByAccuracy'
    >({
      kind: 'gps',
      op: 'begin',
      timestamp: finite(location.timestamp),
      nowMs,
      accuracy: finite(accuracy),
      positiveInfinity: accuracy === Number.POSITIVE_INFINITY,
      maxAccuracy,
    });
    pending =
      result === 'accepted' && !legacy
        ? { timestamp: location.timestamp, before }
        : undefined;
    return result;
  },
  finish(location: LocationObject, ios: boolean, etaRejected: boolean) {
    const { latitude, longitude, accuracy } = location.coords;
    const delivery = pending;
    pending = undefined;
    try {
      return deliver<
        Extract<GpsResult, { outcome: LocationProcessingOutcome }>
      >({
        kind: 'gps',
        op: 'finish',
        timestamp: finite(location.timestamp),
        ios,
        point: { latitude, longitude },
        accuracy: finite(accuracy),
        positiveInfinity: accuracy === Number.POSITIVE_INFINITY,
        etaRejected,
      });
    } catch (error) {
      // The retry already retired its session. Reopen at the last committed
      // clock and filter so another OS source can deliver this same fix.
      if (
        error instanceof RideBridgeError &&
        delivery?.timestamp === location.timestamp
      )
        checkpoint = delivery.before;
      throw error;
    }
  },
};

// Render-time lookups cannot wait for the module to return. Catch outside
// the cache so the exact same arguments can succeed on the next render.
function geometry<A extends unknown[], T, M>(
  query: (...args: A) => T,
  missing: M
) {
  const cached = memoizeLastCalls(query, 4);
  return (...args: A): T | M => {
    try {
      return cached(...args);
    } catch (error) {
      if (error instanceof RideBridgeError) return missing;
      throw error;
    }
  };
}
const noRadii = { arrivedThreshold: null, approachingThreshold: null };

export const gpsGeometry = {
  nearest: geometry(
    (
      stations: Station[],
      location: LocationObject | null,
      current?: Station,
      next?: Station
    ) => {
      if (route !== stations) {
        const positions = new Map<Station, number>();
        const stops = stations.map((station, i) => {
          if (!positions.has(station)) positions.set(station, i);
          return stop(station);
        });
        send({ kind: 'gps', op: 'route', stations: stops });
        route = stations;
        indices = positions;
      }
      const choice = send<{
        id: number | null;
        routeIndex: number | null;
      } | null>({
        kind: 'gps',
        op: 'nearest',
        position: { external: point(location?.coords) },
        // Off-route candidates can share an ID. Give each a distinct slot.
        current: preferred(current, stations.length),
        next: preferred(next, stations.length + 1),
      });
      if (choice?.routeIndex == null) return undefined;
      if (choice.routeIndex === stations.length) return current;
      if (choice.routeIndex === stations.length + 1) return next;
      return stations[choice.routeIndex];
    },
    undefined
  ),
  threshold: geometry(
    (current?: Station, next?: Station) =>
      send<Radii>({
        kind: 'gps',
        op: 'threshold',
        current: point(current),
        next: point(next),
      }),
    noRadii
  ),
  effective: geometry(
    (
      arrivedThreshold: number,
      approachingThreshold: number,
      accuracy: number | null | undefined,
      targetSpeed: number | null | undefined
    ) =>
      send<Radii>({
        kind: 'gps',
        op: 'effective',
        base: { arrivedThreshold, approachingThreshold },
        accuracy: finite(accuracy),
        targetSpeed: finite(targetSpeed),
      }),
    noRadii
  ),
};
