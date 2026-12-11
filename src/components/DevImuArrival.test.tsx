import { act, render } from '@testing-library/react-native';
import type { LocationObject } from 'expo-location';
import type { DeviceMotionMeasurement } from 'expo-sensors';
import { createStore, Provider } from 'jotai';
import { AppState, DeviceEventEmitter } from 'react-native';
import {
  LineType,
  type Station,
  StopCondition,
  TransportType,
} from '~/@types/graphql';
import { useNextStation } from '~/hooks/useNextStation';
import * as androidRideMotion from '~/lib/androidRideMotion';
import { ImuShadowEstimator, type RouteStop } from '~/lib/imuShadow';
import * as recordingStore from '~/lib/imuShadowRecording';

import { ImuStopTrial, type StopTrialPhase } from '~/lib/imuStopTrial';
import * as trackDistances from '~/lib/trackDistances';
import { etaAnchorAtom } from '~/store/atoms/etaFallback';
import {
  holdingImuArrivalAtom,
  holdingImuProgressAtom,
} from '~/store/atoms/imuArrival';
import {
  backgroundTrialHandoffAtom,
  barometerObservationAtom,
  imuMagneticGuidanceAtom,
  imuRecordingActiveAtom,
  imuShadowEnabledAtom,
  recordedGuidanceLegAtom,
  recordedRidePhaseAtom,
} from '~/store/atoms/imuShadow';
import {
  backgroundLocationTrackingAtom,
  locationAtom,
} from '~/store/atoms/location';
import { manualStationCorrectionAtom } from '~/store/atoms/manualStationCorrection';
import { stationForHeaderAtom } from '~/store/atoms/navigation';
import stationState, {
  activeImuDepartureAtom,
  ambiguousImuStopAtom,
  arrivedAtom,
  displayApproachingAtom,
  displayArrivedAtom,
  imuEtaTargetAtom,
  observeStationVisitAtom,
  selectedBoundAtom,
  selectedDirectionAtom,
  stationAtom,
  stationsAtom,
} from '~/store/atoms/station';
import tuningState from '~/store/atoms/tuning';
import { getImuDecisionDiagnostics } from '~/utils/imuDecisionDiagnostics';
import * as imuTelemetry from '~/utils/imuDecisionTelemetry';
import * as appVariant from '~/utils/isDevApp';
import * as monotonicNowModule from '~/utils/monotonicNow';
import * as telemetryConfig from '~/utils/telemetryConfig';
import { createStation, createStationNumber } from '~/utils/test/factories';
import { EnabledImuArrival } from './DevImuArrival';

let mockTarget = { id: 2, line: { lineType: LineType.Subway } } as Station;
let mockNextByOrigin: Map<number, Station> | null = null;
let mockHasRoute = true;
let mockTravelsInStoredOrder = true;
let mockRoute: { stops: RouteStop[] } = {
  stops: [
    { stationId: 1, stopsHere: true },
    { stationId: 2, stopsHere: true },
  ],
};
let mockListener: ((data: DeviceMotionMeasurement) => void) | undefined;
let mockPressureListener:
  | ((v: { timestamp: number; pressure: number }) => void)
  | undefined;
const mockPressureRemove = jest.fn();
const mockPressureAvailable = jest.fn(async () => true);
jest.mock('expo-sensors', () => ({
  Barometer: {
    isAvailableAsync: () => mockPressureAvailable(),
    setUpdateInterval: jest.fn(),
    addListener: (cb: typeof mockPressureListener) => {
      mockPressureListener = cb;
      return { remove: mockPressureRemove };
    },
  },
}));
const mockRemove = jest.fn();
const mockAddListener = jest.fn(
  (listener: typeof mockListener): { remove: () => void } => {
    mockListener = listener;
    return { remove: mockRemove };
  }
);
const mockGetMotionPermission = jest.fn(async () => ({ granted: true }));
const mockRequestMotionPermission = jest.fn(async () => ({ granted: true }));
jest.mock('@react-navigation/native', () => ({ useIsFocused: () => true }));
jest.mock('~/hooks/useNextStation', () => ({ useNextStation: jest.fn() }));
jest.mock('~/hooks/useEstimateArrivalTimesRoute', () => ({
  useEstimateArrivalTimesRoute: () => ({
    route: mockHasRoute ? mockRoute : null,
    travelsInStoredOrder: mockTravelsInStoredOrder,
  }),
}));
jest.mock('~/lib/imuShadowSensor', () => ({
  ...jest.requireActual('~/lib/imuShadowSensor'),
  loadImuShadowSensor: async () => ({
    getPermissionsAsync: mockGetMotionPermission,
    isAvailableAsync: async () => true,
    requestPermissionsAsync: mockRequestMotionPermission,
    setUpdateInterval: jest.fn(),
    addListener: mockAddListener,
  }),
}));

beforeEach(() => {
  mockPressureListener = undefined;
  mockPressureRemove.mockClear();
  mockAddListener.mockClear();
  jest
    .mocked(useNextStation)
    .mockImplementation((_ignorePass, origin) =>
      mockNextByOrigin ? mockNextByOrigin.get(origin?.id ?? -1) : mockTarget
    );
  mockNextByOrigin = null;
  mockHasRoute = true;
  mockTravelsInStoredOrder = true;
  jest
    .spyOn(AppState, 'addEventListener')
    .mockImplementation((event, listener) =>
      DeviceEventEmitter.addListener(event, listener)
    );
});

it.each([false, true])(
  'mounts ride motion effects only after opt-in (canary: %s)',
  (canary) => {
    jest.replaceProperty(appVariant, 'isCanaryApp', canary);
    const store = createStore();
    store.set(imuShadowEnabledAtom, false);
    store.set(imuMagneticGuidanceAtom, true);
    jest.mocked(useNextStation).mockClear();
    render(
      <Provider store={store}>
        <EnabledImuArrival />
      </Provider>
    );
    expect(useNextStation).not.toHaveBeenCalled();
    act(() => store.set(imuShadowEnabledAtom, true));
    expect(useNextStation).toHaveBeenCalled();
  }
);

it.each([
  { recording: false, hasRoute: true, pressureMode: 'variable' as const },
  { recording: false, hasRoute: true, pressureMode: 'steady' },
  { recording: false, hasRoute: true, pressureMode: 'unavailable' },
  { recording: false, hasRoute: true, pressureMode: 'disable' },
  { recording: false, hasRoute: true, pressureMode: 'stale' },
  { recording: false, hasRoute: true },
  { recording: true, hasRoute: true },
  { recording: false, hasRoute: false },
  { recording: true, hasRoute: false },
  { recording: false, hasRoute: true, gap: true },
  { recording: false, hasRoute: true, viaPass: true },
  { recording: true, hasRoute: true, outgoingOnly: true },
  { recording: false, hasRoute: true, toyama: true },
  { recording: false, hasRoute: true, refreshFollowing: true },
  { recording: false, hasRoute: true, repeatedTarget: true },
  { recording: false, hasRoute: true, earlyFix: true },
  { recording: true, hasRoute: true, earlyFix: true },
  { recording: false, hasRoute: true, anchorSpeed: 8 },
  { recording: false, hasRoute: true, anchorSpeed: 8, slowPermission: true },
  {
    recording: false,
    hasRoute: true,
    anchorSpeed: 8,
    stoppedBeforeSample: true,
  },
  {
    recording: false,
    hasRoute: true,
    anchorSpeed: 8,
    refreshBeforeSample: true,
  },
  { recording: false, hasRoute: true, anchorSpeed: 8, wrongAnchor: true },
  { recording: false, hasRoute: true, anchorSpeed: 8, staleAnchor: true },
  { recording: false, hasRoute: true, anchorSpeed: -1 },
  { recording: false, hasRoute: true, anchorSpeed: 0 },
  { recording: false, hasRoute: true, heldStop: true },
  { recording: true, hasRoute: true, heldStop: true },
])(
  'uses guarded motion in station guidance (recording=$recording, ETA route=$hasRoute, pressure=$pressureMode)',
  async ({
    recording,
    pressureMode,
    hasRoute,
    gap,
    heldStop,
    earlyFix,
    anchorSpeed,
    slowPermission,
    stoppedBeforeSample,
    refreshBeforeSample,
    wrongAnchor,
    staleAnchor,
    viaPass,
    repeatedTarget,
    outgoingOnly,
    toyama,
    refreshFollowing,
  }) => {
    if (toyama)
      jest
        .mocked(useNextStation)
        .mockImplementation(
          jest.requireActual('~/hooks/useNextStation').useNextStation
        );
    const stops = toyama
      ? [9942211, 9942214, 9942212].map((id, i) =>
          createStation(id, {
            name: ['電鉄富山駅・エスタ前', '富山駅', '新富町'][i],
            groupId: i < 2 ? 100916 : 9941314,
            line: { id: 99422, transportType: TransportType.Rail },
            stationNumbers: [createStationNumber('C', String(14 + i))],
          })
        )
      : [101, 102, 103].map(
          (id) =>
            ({ id, line: { transportType: TransportType.Rail } }) as Station
        );
    mockNextByOrigin = new Map([
      [101, stops[1]],
      [102, stops[2]],
    ]);
    mockHasRoute = hasRoute;
    mockTravelsInStoredOrder = !repeatedTarget;
    const previousStops = mockRoute.stops;
    mockRoute.stops = stops.map((s, i) => ({
      stationId: s.id,
      stationGroupId: s.groupId,
      stopsHere: true,
      cumulativeMinutes: i,
      departureCumulativeMinutes: i,
    }));
    let storeStations = stops;
    if (outgoingOnly) {
      const incoming = { ...stops[1], id: 105, groupId: 102 };
      stops[1].groupId = 102;
      mockRoute.stops[1].stationGroupId = 102;
      mockRoute.stops.splice(1, 0, {
        stationId: 105,
        stationGroupId: 102,
        stopsHere: false,
        cumulativeMinutes: 1,
      });
      mockNextByOrigin.set(101, incoming);
      // Keep the fixture's three served stops while adding the app's incoming alias.
      storeStations = [stops[0], incoming, ...stops.slice(1)];
    }
    const laterTarget = {
      ...stops[1],
      stopCondition: StopCondition.PartialStop,
    };
    if (repeatedTarget)
      mockRoute.stops.push({
        stationId: laterTarget.id,
        stopsHere: true,
        cumulativeMinutes: 3,
      });
    const pass = { ...stops[0], id: 104, stopCondition: StopCondition.Not };
    if (viaPass) {
      mockRoute.stops.splice(1, 0, {
        stationId: pass.id,
        stopsHere: true,
        cumulativeMinutes: 0.5,
        departureCumulativeMinutes: 0.5,
      });
    }
    mockListener = undefined;
    const store = createStore();
    store.set(imuShadowEnabledAtom, true);
    if (pressureMode === 'unavailable')
      mockPressureAvailable.mockResolvedValueOnce(false);
    store.set(barometerObservationAtom, !!pressureMode);
    store.set(imuRecordingActiveAtom, recording);
    store.set(
      stationsAtom,
      repeatedTarget
        ? [laterTarget, ...stops.slice().reverse()]
        : viaPass
          ? [stops[0], pass, ...stops.slice(1)]
          : storeStations
    );
    store.set(stationAtom, stops[0]);
    store.set(selectedBoundAtom, stops[2]);
    store.set(selectedDirectionAtom, repeatedTarget ? 'OUTBOUND' : 'INBOUND');
    if (recording)
      store.set(recordedRidePhaseAtom, { phase: 'running', timeMs: 1000 });
    const departureWallMs = Date.now();
    if (anchorSpeed != null) {
      jest.spyOn(Date, 'now').mockReturnValue(departureWallMs);
      store.set(
        observeStationVisitAtom,
        stops[0],
        departureWallMs - 15000,
        'gps'
      );
      store.set(arrivedAtom, false);
      const timestamp = departureWallMs - (staleAnchor ? 10001 : 9900);
      store.set(etaAnchorAtom, {
        stationId: wrongAnchor ? 102 : 101,
        kind: 'DEPARTED',
        observedAtMs: timestamp,
      });
      store.set(locationAtom, {
        timestamp,
        coords: {
          accuracy: 2000,
          speed: anchorSpeed,
          latitude: 35,
          longitude: 139,
        },
      } as LocationObject);
    }
    if (slowPermission)
      mockGetMotionPermission.mockImplementationOnce(async () => {
        jest.spyOn(Date, 'now').mockReturnValue(departureWallMs + 200);
        return { granted: true };
      });
    const previous = AppState.currentState;
    AppState.currentState = 'active';
    let phase: StopTrialPhase = 'waiting';
    const step = jest
      .spyOn(ImuStopTrial.prototype, 'step')
      .mockImplementation((sample) => ({
        timeMs: sample.timeMs,
        guardedRestart: phase,
        baseline: 'waiting',
        magnetic: 'waiting',
        stopProbability: null,
        magneticSd: null,
        vetoEvidence: false,
      }));
    const seed = jest.spyOn(ImuStopTrial.prototype, 'startFromMovingFix');
    let lastTimeMs = 800;
    const send = async (next: StopTrialPhase, timeMs: number) => {
      await act(async () => {
        if (recording) {
          store.set(recordedRidePhaseAtom, { phase: next, timeMs });
        } else {
          for (let t = lastTimeMs + 100; t <= timeMs; t += 100) {
            if (t === timeMs) phase = next;
            const timestamp = t / 1000;
            mockListener?.({
              acceleration: { x: 0, y: 0, z: 0, timestamp },
              accelerationIncludingGravity: { x: 0, y: 0, z: 9.81, timestamp },
              rotationRate: { alpha: 0, beta: 0, gamma: 0, timestamp },
            } as DeviceMotionMeasurement);
          }
        }
        lastTimeMs = timeMs;
      });
    };
    if (heldStop && !recording) {
      jest.spyOn(trackDistances, 'getTrackDistance').mockReturnValue(300);
      const stepDistance = ImuShadowEstimator.prototype.step;
      jest
        .spyOn(ImuShadowEstimator.prototype, 'step')
        .mockImplementation(function (
          this: ImuShadowEstimator,
          sample,
          receivedAt
        ) {
          return {
            ...stepDistance.call(this, sample, receivedAt),
            arrivalCandidate: sample.timeMs === 59900,
          };
        });
    }
    const view = render(
      <Provider store={store}>
        <EnabledImuArrival />
      </Provider>
    );
    try {
      await act(async () => {});
      if (
        anchorSpeed != null &&
        (anchorSpeed <= 0 || wrongAnchor || staleAnchor)
      ) {
        expect(mockListener).toBeUndefined();
        expect(store.get(displayArrivedAtom)).toBe(false);
        return;
      }
      if (recording) expect(mockListener).toBeUndefined();
      else expect(mockListener).toBeDefined();
      if (!recording) {
        if (anchorSpeed != null)
          jest.spyOn(Date, 'now').mockReturnValue(departureWallMs + 200);
        if (stoppedBeforeSample) {
          const fix = store.get(locationAtom);
          if (!fix) throw new Error('Missing departure fix');
          act(() =>
            store.set(locationAtom, {
              ...fix,
              timestamp: Date.now(),
              coords: { ...fix.coords, speed: 0 },
            })
          );
        }
        if (refreshBeforeSample) {
          await act(async () => {
            store.set(stationsAtom, [...store.get(stationsAtom)]);
            // The old subscription delivers before React commits the route refresh.
            await send('waiting', 900);
          });
          expect(step).not.toHaveBeenCalled();
          await send('running', 1000);
        } else {
          await send(anchorSpeed != null ? 'running' : 'stop', 900);
        }
        if (anchorSpeed != null)
          expect(seed).toHaveBeenCalledWith(refreshBeforeSample ? 1000 : 900);
        expect(store.get(stationAtom)).toBe(stops[0]);
        if (stoppedBeforeSample) {
          expect(store.get(activeImuDepartureAtom)).toBeNull();
          const stopped = store.get(locationAtom);
          if (!stopped) throw new Error('Missing stationary fix');
          jest.spyOn(Date, 'now').mockReturnValue(departureWallMs + 201);
          act(() =>
            store.set(locationAtom, {
              ...stopped,
              timestamp: Date.now(),
              coords: { ...stopped.coords, speed: 8 },
            })
          );
        }
        await send('running', 1000);
        if (stoppedBeforeSample)
          expect(
            store.get(activeImuDepartureAtom)?.etaDeparture?.observedAtMs
          ).toBe(departureWallMs - 9900);
      }
      expect(store.get(displayArrivedAtom)).toBe(false);
      if (anchorSpeed != null) {
        jest.spyOn(Date, 'now').mockReturnValue(departureWallMs + 31000);
        await send('stop', 32000);
        const accepted = anchorSpeed > 0;
        expect(store.get(displayArrivedAtom)).toBe(accepted);
        expect(store.get(stationAtom)).toBe(stops[accepted ? 1 : 0]);
        if (accepted) expect(store.get(stationForHeaderAtom)).toBe(stops[1]);
        return;
      }
      if (refreshFollowing) {
        const previousDeparture = store.get(activeImuDepartureAtom);
        expect(previousDeparture?.etaDeparture).toBeDefined();
        mockRoute = {
          stops: mockRoute.stops.map((row, i) =>
            i === 2
              ? { ...row, cumulativeMinutes: 6, departureCumulativeMinutes: 6 }
              : row
          ),
        };
        view.rerender(
          <Provider store={store}>
            <EnabledImuArrival />
          </Provider>
        );
        const refreshed = store.get(activeImuDepartureAtom);
        expect(refreshed?.etaRoute?.stops).toBe(mockRoute.stops);
        expect(refreshed?.etaDeparture).toBe(previousDeparture?.etaDeparture);
        return;
      }
      if (outgoingOnly)
        expect(store.get(activeImuDepartureAtom)?.target).toBe(stops[1]);
      if (repeatedTarget) {
        expect(store.get(activeImuDepartureAtom)?.target).toBe(stops[1]);
        return;
      }
      const telemetry = jest.spyOn(imuTelemetry, 'scheduleImuDecision');
      await send('stop', 5000);
      expect(store.get(stationAtom)).toBe(stops[0]);
      expect(view.toJSON()).toBeNull();
      if (earlyFix) {
        stops.forEach((station, i) => {
          Object.assign(station, { latitude: 35 + i / 100, longitude: 139 });
        });
        const now = Date.now() + 10;
        jest.spyOn(Date, 'now').mockReturnValue(now);
        const precise = {
          timestamp: now,
          coords: { latitude: 35.01, longitude: 139, accuracy: 12, speed: 0 },
        } as LocationObject;
        store.set(locationAtom, {
          ...precise,
          coords: { ...precise.coords, accuracy: 2000 },
        });
        await send('stop', 6000);
        expect(store.get(displayArrivedAtom)).toBe(false);
        expect(store.get(stationAtom)).toBe(stops[0]);
        store.set(locationAtom, precise);
        await send('stop', 7000);
        expect(store.get(displayArrivedAtom)).toBe(true);
        expect(store.get(stationForHeaderAtom)).toBe(stops[1]);
        await send('stop', 8000);
        expect(store.get(stationAtom)).toBe(stops[1]);
        return;
      }
      if (heldStop) {
        // An early signal stop cannot become a station arrival by lasting longer.
        await send('stop', 37000);
        expect(store.get(stationAtom)).toBe(stops[0]);
        await send('running', 38000);
        const fixTime = Date.now() + 1;
        const clock = jest.spyOn(Date, 'now').mockReturnValue(fixTime);
        store.set(locationAtom, {
          timestamp: fixTime,
          coords: { accuracy: 15, latitude: 35, longitude: 139 },
        } as LocationObject);
        await send('stop', 60000);
        expect(store.get(stationAtom)).toBe(stops[0]);
        clock.mockReturnValue(fixTime + 10001);
        await act(async () => store.set(stationsAtom, [...stops]));
        expect(store.get(stationAtom)).toBe(stops[0]);
        if (recording) {
          await send('stop', 60000);
          await send('stop', 59900);
          expect(store.get(stationAtom)).toBe(stops[0]);
        }
        await send('stop', 70500);
        if (!recording) {
          const events = telemetry.mock.calls.filter(
            ([decision]) => decision.phase === 'stop'
          );
          const contextFor = (outcome: string, time: number) =>
            events.find(
              ([d]) => d.outcome === outcome && d.sensorMs === time
            )?.[1];
          const early = contextFor('phase', 5000);
          const later = contextFor('phase', 60000);
          expect(early).toBeDefined();
          expect(later).toBeDefined();
          expect(later).not.toBe(early);
          const distanceHeld = telemetry.mock.calls.find(
            ([d]) =>
              d.outcome === 'distance-arrival-held' &&
              d.phase === 'running' &&
              d.sensorMs === 59900
          );
          expect(distanceHeld?.[0].holdReason).toBe('fresh-location');
          expect(distanceHeld?.[1]).toBe(later);
          expect(contextFor('before-arrival-window', 5000)).toBe(early);
          expect(contextFor('arrival-held', 60000)).toBe(later);
          expect(contextFor('arrival-applied', 60100)).toBe(later);
        }
        expect(getImuDecisionDiagnostics().recent).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              outcome: 'arrival-held',
              holdReason: 'fresh-location',
              sensorMs: 60000,
              originId: 101,
              targetId: 102,
            }),
            expect.objectContaining({
              outcome: 'arrival-applied',
              sensorMs: recording ? 70500 : 60100,
              originId: 101,
              targetId: 102,
              source: recording ? 'recording' : 'sensor',
            }),
          ])
        );
        expect(store.get(stationForHeaderAtom)).toBe(stops[1]);
        expect(store.get(displayArrivedAtom)).toBe(true);
        await send('stop', 75000);
        expect(store.get(stationAtom)).toBe(stops[1]);
        return;
      }
      await send('running', 6000);
      if (gap) {
        act(() => store.set(arrivedAtom, false));
        lastTimeMs = 37000;
        await send('stop', 37100);
        expect(step.mock.lastCall?.[0].timeMs).toBe(37100);
        expect(store.get(stationAtom)).toBe(stops[0]);
        expect(view.toJSON()).toBeNull();
        const listenerBeforeRefresh = mockListener;
        await act(async () => store.set(stationsAtom, [...stops]));
        expect(mockListener).not.toBe(listenerBeforeRefresh);
        await send('running', 37200);
        await send('stop', 73500);
        expect(store.get(stationAtom)).toBe(stops[1]);
        expect(new Set(step.mock.instances).size).toBe(2);
        return;
      }
      if (pressureMode === 'unavailable')
        expect(mockPressureListener).toBeUndefined();
      if (pressureMode && pressureMode !== 'unavailable') {
        await send('running', 37000);
        const last = pressureMode === 'stale' ? 34 : 37;
        for (let t = last - 15; t <= last; t++)
          mockPressureListener?.({
            timestamp: t,
            pressure: pressureMode === 'steady' ? 1000 : 1000 + t / 20,
          });
        if (pressureMode === 'disable') {
          act(() => store.set(barometerObservationAtom, false));
          expect(mockPressureRemove).toHaveBeenCalled();
          mockPressureListener?.({ timestamp: 37.4, pressure: 1004 });
        }
      }
      await send('stop', 37500);
      if (pressureMode) {
        expect(store.get(stationAtom)).toBe(stops[1]);
        const applied = telemetry.mock.calls.find(
          ([d]) => d.outcome === 'arrival-applied'
        );
        expect(applied?.[0].sensorMs).toBe(37500);
        const stop = telemetry.mock.calls.find(
          ([d]) => d.outcome === 'phase' && d.sensorMs === 37500
        );
        expect(applied?.[1]).toBe(stop?.[1]);
        const evidence = applied?.[0].barometer;
        if (pressureMode === 'disable') expect(evidence).toBeUndefined();
        else {
          expect(evidence?.status).toBe(
            new Map([
              ['steady', 'STABLE'],
              ['variable', 'VARIABLE'],
              ['stale', 'STALE'],
              ['unavailable', 'MISSING'],
            ]).get(pressureMode)
          );
          if (pressureMode === 'variable')
            expect(evidence).toMatchObject({
              sampleSensorMs: 37000,
              pressureHpa: 1001.85,
              rangeHpa: 0.75,
            });
        }
      }
      if (!hasRoute) {
        expect(store.get(stationAtom)).toBe(stops[0]);
        expect(view.toJSON()).toBeNull();
        act(() =>
          store.set(locationAtom, { timestamp: Date.now() } as LocationObject)
        );
        expect(store.get(stationAtom)).toBe(stops[0]);
        return;
      }
      expect(store.get(stationAtom)).toBe(stops[1]);
      expect(store.get(stationForHeaderAtom)).toBe(stops[1]);
      await send('stop', 37600);
      expect(store.get(displayArrivedAtom)).toBe(true);
      await send('running', 38000);
      expect(store.get(displayArrivedAtom)).toBe(false);
      await send('stop', 75000);
      expect(store.get(stationAtom)).toBe(stops[2]);
      expect(store.get(stationForHeaderAtom)).toBe(stops[2]);
      // The normal ride keeps the same 24-second model history across the arrival.
      if (!recording) expect(new Set(step.mock.instances).size).toBe(1);
    } finally {
      view.unmount();
      mockRoute.stops = previousStops;
      AppState.currentState = previous;
    }
  }
);
it.each([
  { atTarget: true, accuracy: 2417 },
  { atTarget: true, accuracy: 30 },
  { atTarget: false, accuracy: 30 },
])(
  'tracks consecutive stops after a screen-lock sensor gap (atTarget=$atTarget, accuracy=$accuracy)',
  async ({ atTarget, accuracy }) => {
    const stops = [
      [2801010, 35.72, 139.715],
      [2801011, 35.708, 139.71],
      [2801012, 35.698, 139.707],
    ].map(
      ([id, latitude, longitude]) =>
        ({
          id,
          latitude,
          longitude,
          line: { transportType: TransportType.Rail },
        }) as Station
    );
    const [origin, intermediate, destination] = stops;
    mockNextByOrigin = new Map([
      [2801010, intermediate],
      [2801011, destination],
    ]);
    const previousStops = mockRoute.stops;
    mockRoute.stops = stops.map((s, i) => ({
      stationId: s.id,
      stopsHere: true,
      cumulativeMinutes: i * 2,
      departureCumulativeMinutes: i * 2,
    }));
    const store = createStore();
    store.set(stationsAtom, stops);
    store.set(stationAtom, origin);
    store.set(selectedBoundAtom, destination);
    store.set(selectedDirectionAtom, 'INBOUND');
    store.set(imuShadowEnabledAtom, true);
    store.set(imuRecordingActiveAtom, true);
    store.set(backgroundLocationTrackingAtom, true);
    const trial = new ImuStopTrial();
    jest.spyOn(trial, 'lastMotionTimeMs', 'get').mockReturnValue(21000);
    let phase: StopTrialPhase = 'running';
    const step = jest.spyOn(trial, 'step').mockImplementation((sample) => ({
      timeMs: sample.timeMs,
      guardedRestart: phase,
      baseline: phase,
      magnetic: phase,
      stopProbability: null,
      magneticSd: null,
      vetoEvidence: false,
    }));
    const previousState = AppState.currentState;
    AppState.currentState = 'active';
    const view = render(
      <Provider store={store}>
        <EnabledImuArrival />
      </Provider>
    );
    const captured: recordingStore.Recording = {
      schemaVersion: 1,
      mode: 'imu',
      appVersion: null,
      buildNumber: null,
      platform: 'ios',
      osVersion: '',
      startedAtMs: 0,
      endedAtMs: 21000,
      endReason: 'foreground-ended',
      stops: [],
      legs: [],
      motion: [],
      observations: [],
      events: [],
      battery: [],
    };
    jest
      .spyOn(recordingStore, 'getLastImuShadowRecording')
      .mockReturnValue(captured);
    // The foreground listener ends at 21 s. Background delivery resumes after a gap.
    let lastMs = 22000;
    const send = async (next: StopTrialPhase, until: number) => {
      await act(async () => {
        for (let t = lastMs + 100; t <= until; t += 100) {
          if (t === until) phase = next;
          const timestamp = t / 1000;
          mockListener?.({
            acceleration: { x: 0, y: 0, z: 0, timestamp },
            accelerationIncludingGravity: { x: 0, y: 0, z: 9.81, timestamp },
            rotationRate: { alpha: 0, beta: 0, gamma: 0, timestamp },
          } as DeviceMotionMeasurement);
        }
        lastMs = until;
      });
    };
    try {
      await act(async () =>
        store.set(recordedRidePhaseAtom, { phase: 'running', timeMs: 6000 })
      );
      await act(async () => {
        AppState.currentState = 'background';
        DeviceEventEmitter.emit('change', 'background');
        store.set(backgroundTrialHandoffAtom, trial);
        store.set(recordedRidePhaseAtom, null);
        store.set(imuRecordingActiveAtom, false);
        store.set(backgroundTrialHandoffAtom, null);
      });
      expect(store.get(displayArrivedAtom)).toBe(false);
      // The fix is observed after departure, even on a fast test runner.
      const fixTime = Date.now() + 1;
      jest.spyOn(Date, 'now').mockReturnValue(fixTime);
      const fix = {
        timestamp: fixTime,
        coords: {
          latitude: atTarget ? intermediate.latitude : origin.latitude,
          longitude: atTarget ? intermediate.longitude : origin.longitude,
          accuracy,
        },
      } as LocationObject;
      store.set(locationAtom, fix);
      await send('stop', 100000);
      expect(
        JSON.parse(recordingStore.serializeImuShadowRecording(captured))
          .handoffDecisions
      ).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            source: 'sensor',
            phase: 'stop',
            atMs: expect.any(Number),
          }),
        ])
      );
      expect(step).toHaveBeenCalled();
      expect(store.get(stationAtom)).toBe(
        accuracy === 2417 ? intermediate : origin
      );
      // The next decision is a restart, even if the previous fix held the stop.
      store.set(locationAtom, {
        ...fix,
        coords: { ...fix.coords, accuracy: 2417 },
      });
      phase = 'running';
      await send('running', 100100);
      expect(store.get(stationAtom)).toBe(atTarget ? intermediate : origin);
      if (atTarget) {
        expect(store.get(displayArrivedAtom)).toBe(false);
        await send('stop', 190000);
        expect(store.get(stationAtom)).toBe(destination);
        expect(store.get(stationForHeaderAtom)).toBe(destination);
      }
    } finally {
      view.unmount();
      mockRoute.stops = previousStops;
      AppState.currentState = previousState;
    }
  }
);
afterEach(() => jest.restoreAllMocks());

it.each([
  { lineType: LineType.Subway, locked: false, tracking: false, advances: true },
  { lineType: LineType.Normal, locked: false, tracking: false, advances: true },
  { lineType: null, locked: true, tracking: true, advances: true },
  {
    lineType: LineType.Normal,
    locked: true,
    tracking: true,
    advances: true,
    targetType: LineType.Subway,
  },
  { lineType: LineType.Subway, locked: true, tracking: true, advances: true },
  { lineType: LineType.Subway, locked: true, tracking: false, advances: false },
  {
    lineType: LineType.Normal,
    locked: false,
    tracking: false,
    freshFix: true,
    advances: false,
  },
  {
    lineType: null,
    locked: false,
    tracking: false,
    sampleGap: true,
    advances: false,
  },
])(
  'replays a rail leg (type=$lineType, locked=$locked, tracking=$tracking, advances=$advances)',
  async ({
    locked,
    tracking,
    advances,
    lineType,
    targetType = lineType,
    freshFix,
    sampleGap,
  }) => {
    mockTarget = {
      id: 2,
      line: { lineType: targetType, transportType: TransportType.Rail },
    } as Station;
    mockListener = undefined;
    mockRemove.mockClear();
    const store = createStore();
    const origin = {
      id: 1,
      line: { lineType, transportType: TransportType.Rail },
    } as Station;
    store.set(imuShadowEnabledAtom, true);
    store.set(backgroundLocationTrackingAtom, tracking);
    store.set(stationAtom, origin);
    store.set(stationsAtom, [origin, mockTarget]);
    store.set(selectedDirectionAtom, 'INBOUND');
    store.set(selectedBoundAtom, mockTarget);
    trackDistances.rememberTrackDistances([
      { id: 1 },
      { id: 2, trackDistanceFromPrevious: 300 },
    ]);
    const previous = AppState.currentState;
    AppState.currentState = 'active';
    try {
      const view = render(
        <Provider store={store}>
          <EnabledImuArrival />
        </Provider>
      );
      await act(async () => {});
      expect(mockListener).toBeDefined();
      const sendSamples = (first: number, last: number) => {
        for (let n = first; n <= last; n++) {
          const x = n <= 100 ? 1 : n > 300 && n <= 400 ? -1 : 0;
          mockListener?.({
            acceleration: { x, y: 0, z: 0, timestamp: n / 10 },
            accelerationIncludingGravity: {
              x,
              y: 0,
              z: 9.81,
              timestamp: n / 10,
            },
            rotationRate: { alpha: 0, beta: 0, gamma: 0, timestamp: n / 10 },
          } as DeviceMotionMeasurement);
        }
      };
      act(() => {
        mockListener?.({ acceleration: null } as DeviceMotionMeasurement);
        expect(mockRemove).not.toHaveBeenCalled();
        sendSamples(0, 149);
      });
      expect(mockRemove).not.toHaveBeenCalled();
      expect(store.get(displayArrivedAtom)).toBe(false);
      expect(store.get(arrivedAtom)).toBe(true);
      if (locked) {
        act(() => {
          AppState.currentState = 'background';
          DeviceEventEmitter.emit('change', 'background');
        });
        if (tracking) expect(mockRemove).not.toHaveBeenCalled();
      }
      if (freshFix)
        store.set(locationAtom, { timestamp: Date.now() } as LocationObject);
      act(() => sendSamples(sampleGap ? 170 : 150, 450));
      if (sampleGap) {
        expect(mockRemove).not.toHaveBeenCalled();
        expect(store.get(displayArrivedAtom)).toBe(false);
      }
      if (locked && !tracking) {
        expect(mockRemove).toHaveBeenCalled();
        expect(store.get(displayArrivedAtom)).toBe(false);
        await act(async () => {
          AppState.currentState = 'active';
          DeviceEventEmitter.emit('change', 'active');
        });
        expect(store.get(displayArrivedAtom)).toBe(false);
        expect(store.get(arrivedAtom)).toBe(true);
      }
      expect(store.get(stationAtom)).toBe(advances ? mockTarget : origin);
      if (advances) expect(store.get(stationForHeaderAtom)).toBe(mockTarget);
      view.unmount();
      if (!advances) expect(store.get(displayArrivedAtom)).toBe(true);
      expect(mockRemove).toHaveBeenCalled();
    } finally {
      AppState.currentState = previous;
    }
  }
);

it.each([
  [null, TransportType.Rail],
  [TransportType.Rail, null],
  [TransportType.Bus, TransportType.Rail],
  [TransportType.Rail, TransportType.RailAndBus],
])(
  'skips motion for a leg with transport types %s and %s',
  async (from, to) => {
    const store = createStore();
    store.set(imuShadowEnabledAtom, true);
    const origin = { id: 1, line: { transportType: from } } as Station;
    mockTarget = { id: 2, line: { transportType: to } } as Station;
    mockListener = undefined;
    store.set(stationAtom, origin);
    store.set(stationsAtom, [origin, mockTarget]);
    store.set(selectedDirectionAtom, 'INBOUND');
    store.set(selectedBoundAtom, mockTarget);
    trackDistances.rememberTrackDistances([
      { id: 1 },
      { id: 2, trackDistanceFromPrevious: 300 },
    ]);
    const previous = AppState.currentState;
    AppState.currentState = 'active';
    try {
      const view = render(
        <Provider store={store}>
          <EnabledImuArrival />
        </Provider>
      );
      await act(async () => {});
      expect(mockListener).toBeUndefined();
      expect(store.get(displayArrivedAtom)).toBe(true);
      view.unmount();
    } finally {
      AppState.currentState = previous;
    }
  }
);

describe('Canary ETA for a single rail leg', () => {
  const stops = [11, 22, 33].map(
    (id, index) =>
      ({
        id,
        latitude: 35 + index * 0.015,
        longitude: 139,
        line: { transportType: TransportType.Rail },
      }) as Station
  );
  const [origin, target, terminus] = stops;
  let previousState: typeof AppState.currentState;
  let previousStops: RouteStop[];
  let view: ReturnType<typeof render>;
  beforeEach(() => {
    jest.useFakeTimers();
    jest.replaceProperty(appVariant, 'isCanaryApp', true);
    previousState = AppState.currentState;
    AppState.currentState = 'active';
    previousStops = mockRoute.stops;
    mockNextByOrigin = new Map([
      [11, target],
      [22, terminus],
    ]);
    mockRoute.stops = stops.map((s, i) => ({
      stationId: s.id,
      stopsHere: true,
      cumulativeMinutes: i * 2,
      departureCumulativeMinutes: i * 2,
    }));
  });
  afterEach(() => {
    view?.unmount();
    mockRoute.stops = previousStops;
    AppState.currentState = previousState;
    jest.restoreAllMocks();
    jest.useRealTimers();
  });
  const advance = (ms: number) => act(() => jest.advanceTimersByTime(ms));
  const start = (experimentEnabled = true, route = stops) => {
    const store = createStore();
    store.set(imuShadowEnabledAtom, experimentEnabled);
    store.set(stationsAtom, route);
    store.set(stationAtom, route[0]);
    store.set(selectedBoundAtom, route[route.length - 1]);
    store.set(selectedDirectionAtom, 'INBOUND');
    store.set(imuRecordingActiveAtom, true);
    view = render(
      <Provider store={store}>
        <EnabledImuArrival />
      </Provider>
    );
    const send = (phase: StopTrialPhase, timeMs: number) =>
      act(() => store.set(recordedRidePhaseAtom, { phase, timeMs }));
    const fix = (accuracy: number, near = origin) =>
      act(() =>
        store.set(locationAtom, {
          timestamp: Date.now(),
          coords: {
            latitude: near.latitude,
            longitude: near.longitude,
            accuracy,
          },
        } as LocationObject)
      );
    return { store, send, fix };
  };

  it('withdraws the elapsed-time approach when a rejected stop spans the arrival window', () => {
    const { store, send } = start();
    send('running', 1000);
    advance(59000);
    send('stop', 60000);
    advance(30000);
    expect(store.get(displayApproachingAtom)).toBe(true);
    send('running', 90000);
    advance(120000);
    expect(store.get(displayApproachingAtom)).toBe(false);
    expect(store.get(stationAtom)).toBe(origin);
    expect(store.get(activeImuDepartureAtom)?.target).toBe(target);
  });

  it.each([
    { nextStop: 150000, ambiguous: false },
    { nextStop: 162000, ambiguous: true },
  ])(
    'compares a new stop with the run from an unresolved restart ($nextStop)',
    ({ nextStop, ambiguous }) => {
      const { store, send } = start();
      send('running', 1000);
      send('stop', 60000);
      send('running', 90000);
      send('stop', nextStop);
      expect(store.get(ambiguousImuStopAtom)).toBe(ambiguous);
      expect(store.get(stationAtom)).toBe(ambiguous ? origin : target);
    }
  );

  const startLastFourStops = () => {
    const route = ['練馬', '豊島園', '練馬春日町', '光が丘'].map((name, i) =>
      createStation(i + 1, {
        name,
        line: { transportType: TransportType.Rail },
      })
    );
    const arrivalSeconds = [0, 78.314, 243.67, 403.714];
    const departureSeconds = [0, 114.314, 279.67, 403.714];
    mockRoute.stops = route.map((station, i) => ({
      stationId: station.id,
      stopsHere: true,
      cumulativeMinutes: arrivalSeconds[i] / 60,
      departureCumulativeMinutes: departureSeconds[i] / 60,
    }));
    mockNextByOrigin = new Map(
      route.slice(0, -1).map((_, i) => [i + 1, route[i + 1]])
    );
    return start(true, route);
  };

  it('GPSなしで途中駅の停車見逃し・遅延・駅間停止を区別できない間は駅を確定しない', () => {
    const { store, send } = startLastFourStops();
    expect(store.get(locationAtom)).toBeNull();
    send('running', 1000);
    advance(47000);
    expect(store.get(displayApproachingAtom)).toBe(true);
    expect(store.get(imuEtaTargetAtom)?.name).toBe('豊島園');
    advance(175243);
    send('stop', 223243);
    expect(store.get(displayArrivedAtom)).toBe(false);
    expect(store.get(displayApproachingAtom)).toBe(false);
    expect(store.get(stationAtom)?.name).toBe('練馬');
    expect(getImuDecisionDiagnostics().recent.at(-1)?.holdReason).toBe(
      'ambiguous-stop'
    );
    advance(27616);
    send('running', 250859);
    advance(5411);
    send('stop', 256270);
    expect(store.get(displayArrivedAtom)).toBe(false);
    expect(store.get(stationAtom)?.name).toBe('練馬');
    act(() => store.set(imuRecordingActiveAtom, false));
    expect(store.get(ambiguousImuStopAtom)).toBe(true);
    act(() => store.set(imuRecordingActiveAtom, true));
    expect(store.get(ambiguousImuStopAtom)).toBe(true);
    const route = store.get(stationsAtom);
    act(() =>
      store.set(manualStationCorrectionAtom, {
        station: route[2],
        stations: route,
        location: null,
      })
    );
    expect(store.get(ambiguousImuStopAtom)).toBe(false);
  });

  it('GPSがなくても隣の停車駅より豊島園の予測に近い遅延到着を案内する', () => {
    const { store, send } = startLastFourStops();
    send('running', 1000);
    advance(130000);
    send('stop', 131000);
    expect(store.get(stationAtom)?.name).toBe('豊島園');
    expect(store.get(displayArrivedAtom)).toBe(true);
    advance(36000);
    send('running', 167000);
    expect(store.get(imuEtaTargetAtom)?.name).toBe('練馬春日町');
  });

  it.each(['none', 'coarse', 'intermittent'])(
    '地下で速度を取得できない間も終点まで一駅ずつ案内する（測位 %s）',
    (mode) => {
      const { store, send, fix } = start();
      let sensorMs = 1000;
      for (const [from, to] of [
        [origin, target],
        [target, terminus],
      ]) {
        expect(store.get(recordedGuidanceLegAtom)).toMatchObject({
          fromId: from.id,
          toId: to.id,
          etaSeconds: 120,
        });
        if (mode === 'none') expect(store.get(locationAtom)).toBeNull();
        send('running', sensorMs);
        expect(store.get(imuEtaTargetAtom)).toBe(to);
        advance(60_000);
        if (mode === 'intermittent') fix(24, from);
        advance(60_000);
        sensorMs += 120_000;
        expect(store.get(displayApproachingAtom)).toBe(true);
        expect(store.get(stationAtom)).toBe(from);
        if (mode !== 'none')
          fix(234, { ...from, latitude: Number(from.latitude) + 0.0075 });
        send('stop', sensorMs);
        expect(store.get(stationAtom)).toBe(to);
        expect(store.get(displayArrivedAtom)).toBe(true);
        advance(20_000);
        sensorMs += 20_000;
      }
      expect(store.get(imuEtaTargetAtom)).toBeNull();
      expect(store.get(recordedGuidanceLegAtom)).toBeUndefined();
    }
  );

  it('announces only the next stop and requires new evidence to arrive and depart again', () => {
    const { store, send, fix } = start();
    advance(240_000);
    expect(store.get(displayApproachingAtom)).toBe(false);
    send('running', 1000);
    expect(store.get(displayArrivedAtom)).toBe(false);
    advance(71_999);
    expect(store.get(displayApproachingAtom)).toBe(false);
    advance(1);
    expect(store.get(imuEtaTargetAtom)).toBe(target);
    expect(store.get(displayApproachingAtom)).toBe(true);
    advance(240_000);
    expect(store.get(stationAtom)).toBe(origin);
    // A recent precise fix near the origin defers the stop.
    fix(30);
    send('stop', 313001);
    expect(store.get(holdingImuProgressAtom)).toBe(false);
    expect(store.get(stationAtom)).toBe(origin);
    advance(1);
    fix(366);
    expect(store.get(holdingImuProgressAtom)).toBe(true);
    send('stop', 314001);
    expect(store.get(stationAtom)).toBe(target);
    expect(store.get(displayArrivedAtom)).toBe(true);
    expect(store.get(displayApproachingAtom)).toBe(false);
    advance(360_000);
    expect(store.get(stationAtom)).toBe(target);
    expect(store.get(imuEtaTargetAtom)).toBeNull();
    send('running', 675001);
    expect(store.get(imuEtaTargetAtom)).toBe(terminus);
    expect(store.get(displayApproachingAtom)).toBe(false);
    advance(72_000);
    expect(store.get(displayApproachingAtom)).toBe(true);
  });

  it('releases an IMU-confirmed arrival when detection is disabled', () => {
    const { store, send, fix } = start();
    send('running', 1000);
    advance(100_000);
    fix(366);
    send('stop', 101000);
    expect(store.get(stationAtom)).toBe(target);
    expect(store.get(holdingImuArrivalAtom)).toBe(true);
    act(() => store.set(imuShadowEnabledAtom, false));
    expect(store.get(holdingImuArrivalAtom)).toBe(false);
    act(() => store.set(imuShadowEnabledAtom, true));
    expect(store.get(holdingImuArrivalAtom)).toBe(false);
  });

  it('reconsiders a coarse platform fix when only the target lies within its accuracy radius', () => {
    const { store, send, fix } = start();
    send('running', 1000);
    advance(72_000);
    fix(3000, target);
    expect(store.get(holdingImuProgressAtom)).toBe(true);
    fix(366, target);
    expect(store.get(holdingImuProgressAtom)).toBe(false);
    send('stop', 74000);
    expect(store.get(stationAtom)).toBe(origin); // GPS owns the arrival decision.
  });

  it('uses the observed departure when station timings arrive later', () => {
    mockHasRoute = false;
    const { store, send } = start();
    send('running', 1000);
    advance(45_000);
    mockHasRoute = true;
    act(() => store.set(stationsAtom, [...stops]));
    expect(store.get(imuEtaTargetAtom)).toBe(target);
    advance(26_999);
    expect(store.get(displayApproachingAtom)).toBe(false);
    advance(1);
    expect(store.get(displayApproachingAtom)).toBe(true);
  });

  it.each(['manual correction', 'GPS arrival'] as const)(
    'retires the ETA on %s',
    (change) => {
      const { store, send } = start();
      // A GPS departure may precede the motion classifier.
      act(() =>
        store.set(stationState, (prev) => ({ ...prev, arrived: false }))
      );
      send('running', 1000);
      expect(store.get(imuEtaTargetAtom)).toBe(target);
      advance(60_000);
      if (change === 'GPS arrival') {
        act(() =>
          store.set(stationState, (prev) => ({
            ...prev,
            station: target,
            arrived: true,
          }))
        );
      } else {
        act(() =>
          store.set(manualStationCorrectionAtom, {
            station: origin,
            stations: stops,
            location: null,
          })
        );
      }
      advance(240_000);
      expect(store.get(imuEtaTargetAtom)).toBeNull();
      expect(store.get(displayApproachingAtom)).toBe(false);
      expect(store.get(stationAtom)).toBe(
        change === 'GPS arrival' ? target : origin
      );
    }
  );

  it.each([false, true])(
    'uses the shadow setting for ETA when magnetic guidance is on: %s',
    (shadowEnabled) => {
      jest.replaceProperty(appVariant, 'isCanaryApp', false);
      const { store, send } = start(shadowEnabled);
      act(() => store.set(imuMagneticGuidanceAtom, true));
      send('running', 1000);
      advance(72_000);
      expect(store.get(imuEtaTargetAtom)).toBe(shadowEnabled ? target : null);
      expect(store.get(displayApproachingAtom)).toBe(shadowEnabled);
    }
  );

  it('cancels the pending ETA and stops recording decisions when the last experiment is disabled', () => {
    const { store, send } = start();
    send('running', 1000);
    expect(store.get(activeImuDepartureAtom)?.etaDeparture).toBeDefined();
    act(() => store.set(imuShadowEnabledAtom, false));
    expect(store.get(activeImuDepartureAtom)).toBeNull();
    const arrived = store.get(displayArrivedAtom);
    const history = getImuDecisionDiagnostics();
    send('stop', 2000);
    advance(72_000);
    expect(store.get(imuEtaTargetAtom)).toBeNull();
    expect(store.get(displayApproachingAtom)).toBe(false);
    expect(store.get(displayArrivedAtom)).toBe(arrived);
    expect(getImuDecisionDiagnostics()).toEqual(history);
  });

  it.each(['settings off', 'missing times'] as const)(
    'preserves ordinary departure guidance for %s',
    (scenario) => {
      mockHasRoute = scenario !== 'missing times';
      const { store, send } = start(scenario !== 'settings off');
      send('running', 1000);
      expect(store.get(displayArrivedAtom)).toBe(scenario === 'settings off');
      advance(240_000);
      expect(store.get(imuEtaTargetAtom)).toBeNull();
      expect(store.get(displayApproachingAtom)).toBe(false);
    }
  );
});

it.each([true, false])(
  'recovers motion permission on the same leg (pending request granted: %s)',
  async (granted) => {
    const pending = Promise.withResolvers<{ granted: boolean }>();
    const previous = AppState.currentState;
    AppState.currentState = 'active';
    mockListener = undefined;
    mockGetMotionPermission.mockResolvedValue({ granted: false });
    mockRequestMotionPermission
      .mockClear()
      .mockRejectedValueOnce(new Error('permission service unavailable'))
      .mockReturnValueOnce(pending.promise);
    const store = createStore();
    const origin = {
      id: 1,
      line: { lineType: LineType.Subway, transportType: TransportType.Rail },
    } as Station;
    mockTarget = { ...origin, id: 2 };
    store.set(imuShadowEnabledAtom, true);
    store.set(stationAtom, origin);
    store.set(stationsAtom, [origin, mockTarget]);
    store.set(selectedDirectionAtom, 'INBOUND');
    store.set(selectedBoundAtom, mockTarget);
    try {
      render(
        <Provider store={store}>
          <EnabledImuArrival />
        </Provider>
      );
      await act(async () => {});
      expect(mockRequestMotionPermission).toHaveBeenCalledTimes(1);
      await act(async () => DeviceEventEmitter.emit('change', 'active'));
      expect(mockRequestMotionPermission).toHaveBeenCalledTimes(2);
      await act(async () =>
        store.set(imuMagneticGuidanceAtom, !store.get(imuMagneticGuidanceAtom))
      );
      await act(async () => pending.resolve({ granted }));
      if (granted) expect(mockListener).toBeDefined();
      else expect(mockListener).toBeUndefined();
      mockGetMotionPermission.mockResolvedValue({ granted: true });
      await act(async () => DeviceEventEmitter.emit('change', 'active'));
      expect(mockListener).toBeDefined();
      expect(mockRequestMotionPermission).toHaveBeenCalledTimes(2);
    } finally {
      AppState.currentState = previous;
      mockGetMotionPermission.mockResolvedValue({ granted: true });
      mockRequestMotionPermission.mockResolvedValue({ granted: true });
    }
  }
);

it.each([
  { scenario: 'station', accuracy: null },
  { scenario: 'signal', accuracy: null },
  { scenario: 'gap', accuracy: null },
  { scenario: 'station', accuracy: 2000 },
  { scenario: 'signal', accuracy: 2000 },
  { scenario: 'gap', accuracy: 2000 },
])(
  'replays a ride across a route refresh ($scenario, fix accuracy $accuracy)',
  async ({ scenario, accuracy }) => {
    const stops = [1, 2].map((id, i) =>
      createStation(id, {
        latitude: 35,
        longitude: 139 + i * 0.003,
        line: { transportType: TransportType.Rail },
      })
    );
    const oldRoute = mockRoute;
    mockRoute = {
      stops: stops.map((s, i) => ({
        stationId: s.id,
        stopsHere: true,
        cumulativeMinutes: (i * 40) / 60,
        departureCumulativeMinutes: (i * 40) / 60,
      })),
    };
    mockNextByOrigin = new Map([[1, stops[1]]]);
    jest.spyOn(trackDistances, 'getTrackDistance').mockReturnValue(300);
    const store = createStore();
    store.set(imuShadowEnabledAtom, true);
    store.set(stationsAtom, stops);
    store.set(stationAtom, stops[0]);
    store.set(selectedBoundAtom, stops[1]);
    store.set(selectedDirectionAtom, 'INBOUND');
    if (accuracy !== null)
      store.set(locationAtom, {
        timestamp: Date.now(),
        coords: { latitude: 35, longitude: 139, accuracy, speed: null },
      } as LocationObject);
    const state = AppState.currentState;
    AppState.currentState = 'active';
    const view = render(
      <Provider store={store}>
        <EnabledImuArrival />
      </Provider>
    );
    let now = 0;
    jest.spyOn(performance, 'now').mockImplementation(() => now);
    try {
      await act(async () => {});
      expect(mockListener).toBeDefined();
      const coastEnd = scenario === 'signal' ? 15000 : 30000;
      const send = (t: number, x: number) => {
        now = t;
        const timestamp = t / 1000;
        mockListener?.({
          acceleration: { x, y: 0, z: 0, timestamp },
          accelerationIncludingGravity: { x, y: 0, z: 9.81, timestamp },
          rotationRate: { alpha: 0, beta: 0, gamma: 0, timestamp },
        } as DeviceMotionMeasurement);
      };
      await act(async () => {
        send(0, 0);
        for (let t = 100; t <= 10000; t += 100) send(t, 1);
        for (let t = 10100; t <= 12000; t += 100) send(t, 0);
      });
      expect(store.get(stationAtom)).toBe(stops[0]);
      await act(async () => store.set(stationsAtom, [...stops]));
      expect(getImuDecisionDiagnostics().scores.at(-1)).toMatchObject({
        kind: 'subscription',
        previousSensorMs: 12000,
        stationListChanged: true,
        distanceEstimator: 'retained',
      });
      await act(async () => {
        for (
          let t = scenario === 'gap' ? 13000 : 12100;
          t <= coastEnd;
          t += 100
        )
          send(t, 0);
        for (let t = coastEnd + 100; t <= coastEnd + 10000; t += 100)
          send(t, -1);
        expect(store.get(stationAtom)).toBe(stops[0]);
        for (let t = coastEnd + 10100; t <= coastEnd + 15000; t += 100)
          send(t, 0);
      });
      expect(store.get(stationAtom)).toBe(
        stops[scenario === 'station' ? 1 : 0]
      );
      if (scenario === 'station')
        expect(getImuDecisionDiagnostics().recent).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              outcome: 'distance-arrival-applied',
              targetId: 2,
            }),
          ])
        );
    } finally {
      view.unmount();
      AppState.currentState = state;
      mockRoute = oldRoute;
    }
  }
);

it('advances on magnetic-guided motion after a signal stop and restart without any location fixes or track distance', async () => {
  const stops = [91, 92].map((id) =>
    createStation(id, { line: { transportType: TransportType.Rail } })
  );
  // Control the forest output to test the station assignment for a given stop
  // probability. The adjacent distance replay uses the shipped forest.
  const forest = jest.requireActual<
    typeof import('../../assets/imu/stop-forest.json')
  >('../../assets/imu/stop-forest.json');
  const trees = jest.replaceProperty(forest, 'trees', [[[0.2]]]);
  const oldRoute = mockRoute;
  mockNextByOrigin = new Map([[91, stops[1]]]);
  mockRoute = {
    stops: stops.map((s, i) => ({
      stationId: s.id,
      stopsHere: true,
      cumulativeMinutes: (i * 91.29) / 60,
      departureCumulativeMinutes: (i * 91.29) / 60,
    })),
  };
  jest.spyOn(trackDistances, 'getTrackDistance').mockReturnValue(null);
  let field: ((t: number, magnitude: number) => void) | undefined;
  jest
    .spyOn(
      jest.requireMock<typeof import('~/lib/imuShadowSensor')>(
        '~/lib/imuShadowSensor'
      ),
      'subscribeImuTrialField'
    )
    .mockImplementation(async (receive) => {
      field = receive;
      return { remove: jest.fn() };
    });
  const store = createStore();
  store.set(stationsAtom, stops);
  store.set(stationAtom, stops[0]);
  store.set(selectedBoundAtom, stops[1]);
  store.set(selectedDirectionAtom, 'INBOUND');
  store.set(imuShadowEnabledAtom, true);
  store.set(imuMagneticGuidanceAtom, true);
  const state = AppState.currentState;
  AppState.currentState = 'active';
  const view = render(
    <Provider store={store}>
      <EnabledImuArrival />
    </Provider>
  );
  try {
    await act(async () => {});
    expect(field).toBeDefined();
    expect(mockListener).toBeDefined();
    let t = 0;
    const feed = (
      until: number,
      acceleration: (i: number) => number,
      moving: boolean
    ) => {
      for (; t <= until; t += 100) {
        const i = t / 100;
        const x = acceleration(i);
        const timestamp = t / 1000;
        field?.(t, 50 + (moving ? (i % 2) * 8 : 0));
        const z = moving && i > 40 ? 0.3 * Math.cos(i * 1.3) : 0;
        const rotation = moving && i > 40 ? 8 * Math.sin(i * 0.9) : 0;
        mockListener?.({
          acceleration: { x, y: 0, z, timestamp },
          accelerationIncludingGravity: { x, y: 0, z: 9.81 + z, timestamp },
          rotationRate: { alpha: rotation, beta: 0, gamma: 0, timestamp },
        } as DeviceMotionMeasurement);
      }
    };
    const cruise = (i: number) => Math.sin(i * 1.1) * 0.7;
    await act(async () => {
      feed(900, () => 0, false);
      feed(3900, () => 0.6, true);
      feed(32900, cruise, true);
      trees.replaceValue([[[0.8]]]);
      feed(43900, () => 0, false);
    });
    const decisions = () =>
      getImuDecisionDiagnostics().recent.filter(
        (d) => d.originId === 91 && d.targetId === 92
      );
    const earlyStop = decisions().find(
      (d) => d.outcome === 'before-arrival-window'
    );
    // Sustained acceleration starts in the sample interval after 900 ms.
    expect(earlyStop?.elapsedSeconds).toBe(
      ((earlyStop?.sensorMs ?? 0) - 900) / 1000
    );
    expect(decisions().map((d) => d.outcome)).toContain(
      'before-arrival-window'
    );
    expect(store.get(stationAtom)).toBe(stops[0]);
    await act(async () => {
      trees.replaceValue([[[0.2]]]);
      feed(46900, () => 0.6, true);
      feed(89200, cruise, true);
      trees.replaceValue([[[0.8]]]);
      feed(91200, cruise, true);
    });
    expect(decisions().at(-1)).toMatchObject({ phase: 'running' });
    expect(store.get(stationAtom)).toBe(stops[0]);
    expect(getImuDecisionDiagnostics().scores.at(-1)).toMatchObject({
      magneticVeto: true,
      phase: 'running',
    });
    await act(async () => feed(101200, () => 0, false));
    expect(store.get(locationAtom)).toBeNull();
    expect(store.get(stationAtom)).toBe(stops[1]);
    expect(decisions().at(-1)).toMatchObject({
      outcome: 'arrival-applied',
      magneticGuidance: true,
      observation: { magneticSd: expect.any(Number) },
    });
  } finally {
    view.unmount();
    AppState.currentState = state;
    mockRoute = oldRoute;
  }
});

it.each([
  'enabled',
  'disabled',
  'stale',
  'variable',
  'no-brake',
  'disable-held',
  'disable-applied',
  'reenable-applied',
])(
  'compares pressure-assisted and unassisted decisions through the normal ride (%s)',
  async (scenario) => {
    const stops = [801, 802, 803].map((id) =>
      createStation(id, {
        groupId: id,
        line: { id: 73, transportType: TransportType.Rail },
      })
    );
    const priorRoute = mockRoute;
    mockRoute = {
      stops: stops.map((s, i) => ({
        stationId: s.id,
        stationGroupId: s.groupId,
        stopsHere: true,
        cumulativeMinutes: i,
        departureCumulativeMinutes: i,
      })),
    };
    mockNextByOrigin = new Map([
      [801, stops[1]],
      [802, stops[2]],
    ]);
    const store = createStore();
    store.set(imuShadowEnabledAtom, true);
    store.set(barometerObservationAtom, scenario !== 'disabled');
    // Consent to upload pressure can keep the native window open with assistance off.
    jest.replaceProperty(telemetryConfig, 'isTelemetryEnabledByBuild', true);
    store.set(tuningState, (prev) => ({
      ...prev,
      telemetryEnabled: scenario === 'disabled',
    }));
    store.set(stationsAtom, stops);
    store.set(stationAtom, stops[0]);
    store.set(selectedDirectionAtom, 'INBOUND');
    store.set(selectedBoundAtom, stops[2]);
    const model = jest.requireActual<{ trees: number[][][] }>(
      '../../assets/imu/stop-forest.json'
    );
    const score = jest.replaceProperty(model, 'trees', [[[0.56]]]);
    const previous = AppState.currentState;
    AppState.currentState = 'active';
    const emitted = jest.spyOn(imuTelemetry, 'scheduleImuDecision');
    const view = render(
      <Provider store={store}>
        <EnabledImuArrival />
      </Provider>
    );
    const feed = async (first: number, last: number) => {
      await act(async () => {
        for (let i = first; i <= last; i++) {
          const timestamp = i / 10;
          if (i % 10 === 0 && (scenario !== 'stale' || i <= 390))
            mockPressureListener?.({
              timestamp,
              pressure: scenario === 'variable' ? 1000 + i / 100 : 1000,
            });
          let x = 0;
          if ((i >= 10 && i < 35) || (i >= 550 && i < 580)) x = 0.6;
          if (i >= 290 && i < 340 && scenario !== 'no-brake') x = -0.6;
          if (i >= 400 && i < 425) x = 0.45;
          if (i >= 425 && i < 475) x = 0.25;
          mockListener?.({
            acceleration: { x, y: 0, z: 0, timestamp },
            accelerationIncludingGravity: { x, y: 0, z: 9.81, timestamp },
            rotationRate: { alpha: 0, beta: 0, gamma: 0, timestamp },
          } as DeviceMotionMeasurement);
        }
      });
    };
    try {
      await act(async () => {});
      if (scenario === 'disabled') expect(mockPressureListener).toBeDefined();
      await feed(0, 399);
      expect(store.get(stationAtom)).toBe(stops[0]);
      if (scenario === 'disable-held') {
        act(() =>
          store.set(locationAtom, {
            timestamp: Date.now(),
            coords: {
              latitude: stops[1].latitude ?? 35,
              longitude: stops[1].longitude ?? 139,
              altitude: null,
              altitudeAccuracy: null,
              heading: null,
              accuracy: 30,
              speed: 0,
            },
          } as LocationObject)
        );
      }
      // Allow the station update to install the following leg before the next native sample.
      for (let tick = 400; tick <= 500; tick += 5)
        await feed(tick, Math.min(tick + 4, 500));
      if (scenario === 'disable-held') {
        expect(
          emitted.mock.calls.some(([d]) => d.outcome === 'arrival-held')
        ).toBe(true);
        act(() => {
          store.set(barometerObservationAtom, false);
          store.set(locationAtom, null);
        });
        await feed(501, 545);
        expect(store.get(stationAtom)).toBe(stops[0]);
        expect(
          emitted.mock.calls.some(([d]) => d.outcome === 'arrival-applied')
        ).toBe(false);
        return;
      }
      if (
        !['enabled', 'disable-applied', 'reenable-applied'].includes(scenario)
      ) {
        expect(store.get(stationAtom)).toBe(stops[0]);
        return;
      }
      expect(store.get(stationAtom)).toBe(stops[1]);
      const events = emitted.mock.calls.map(([d]) => d);
      expect(
        events.filter((d) => d.outcome === 'arrival-applied')
      ).toHaveLength(1);
      const assisted = events.find(
        (d) =>
          d.outcome === 'classifier-comparison' &&
          d.observation?.pressureReleaseConfirmed
      );
      expect(assisted).toMatchObject({
        targetId: 802,
        observation: {
          guardedRestart: 'running',
          assistedPhase: 'stop',
          pressureReleaseConfirmed: true,
          stopProbability: 0.56,
        },
        barometer: { status: 'STABLE', rangeHpa: 0 },
      });
      if (assisted?.barometer?.sampleSensorMs == null)
        throw Error('missing pressure time');
      expect(
        assisted.sensorMs - assisted.barometer.sampleSensorMs
      ).toBeLessThan(1000);
      if (scenario === 'disable-applied' || scenario === 'reenable-applied') {
        act(() => store.set(barometerObservationAtom, false));
        await feed(501, 510);
        expect(store.get(displayArrivedAtom)).toBe(true);
        expect(store.get(activeImuDepartureAtom)).toBeNull();
      }
      if (scenario === 'reenable-applied')
        act(() => store.set(barometerObservationAtom, true));
      if (scenario !== 'disable-applied') {
        score.replaceValue([[[1]]]);
        await feed(scenario === 'reenable-applied' ? 511 : 501, 535);
        const caughtUp = emitted.mock.calls.find(
          ([d]) =>
            d.outcome === 'classifier-comparison' &&
            d.sensorMs > 50000 &&
            d.observation?.guardedRestart === 'stop'
        );
        expect(caughtUp?.[0]).toMatchObject({ originId: 801, targetId: 802 });
        expect(caughtUp?.[1]).toBe(
          emitted.mock.calls.find(([d]) => d === assisted)?.[1]
        );
        score.replaceValue([[[0.56]]]);
      }
      await feed(scenario === 'disable-applied' ? 511 : 536, 650);
      expect(store.get(stationAtom)).toBe(stops[1]);
      expect(store.get(displayArrivedAtom)).toBe(false);
      await feed(651, 950);
      score.replaceValue([[[1]]]);
      await feed(951, 975);
      expect(store.get(stationAtom)).toBe(stops[2]);
    } finally {
      view.unmount();
      mockRoute = priorRoute;
      AppState.currentState = previous;
      score.restore();
    }
  }
);

it('triggers ETA approaching from background motion samples even when JS timers do not fire', async () => {
  const priorRoute = mockRoute;
  const previous = AppState.currentState;
  const origin = createStation(901, {
    line: { lineType: LineType.Subway, transportType: TransportType.Rail },
  });
  const target = createStation(902, {
    line: { lineType: LineType.Subway, transportType: TransportType.Rail },
  });
  mockTarget = target;
  mockRoute = {
    stops: [
      {
        stationId: 901,
        stopsHere: true,
        cumulativeMinutes: 0,
        departureCumulativeMinutes: 0,
      },
      {
        stationId: 902,
        stopsHere: true,
        cumulativeMinutes: 2,
        departureCumulativeMinutes: 2,
      },
    ],
  };
  let clockMs = 10_000;
  const clockSpy = jest
    .spyOn(monotonicNowModule, 'monotonicNow')
    .mockImplementation(() => clockMs);
  const timerSpy = jest
    .spyOn(global, 'setTimeout')
    .mockImplementation((() => 0) as unknown as typeof setTimeout);
  const store = createStore();
  store.set(stationsAtom, [origin, target]);
  store.set(stationAtom, origin);
  store.set(selectedBoundAtom, target);
  store.set(selectedDirectionAtom, 'INBOUND');
  store.set(imuShadowEnabledAtom, true);
  store.set(backgroundLocationTrackingAtom, true);
  AppState.currentState = 'active';
  const view = render(
    <Provider store={store}>
      <EnabledImuArrival />
    </Provider>
  );
  try {
    await act(async () => {});
    const sendSample = (tMs: number, x: number) => {
      const timestamp = tMs / 1000;
      mockListener?.({
        acceleration: { x, y: 0, z: 0, timestamp },
        accelerationIncludingGravity: { x, y: 0, z: 9.81, timestamp },
        rotationRate: { alpha: 0, beta: 0, gamma: 0, timestamp },
      } as DeviceMotionMeasurement);
    };
    act(() => {
      for (let t = 0; t <= 10_000; t += 100) sendSample(t, 1);
    });
    expect(store.get(displayArrivedAtom)).toBe(false);
    expect(store.get(displayApproachingAtom)).toBe(false);
    act(() => {
      AppState.currentState = 'background';
      DeviceEventEmitter.emit('change', 'background');
    });
    // 2-minute leg has a 48 s approach lead (72 s after departure).
    clockMs = 10_000 + 71_000;
    act(() => sendSample(10_100, 0));
    expect(store.get(displayApproachingAtom)).toBe(false);
    clockMs = 10_000 + 72_000;
    act(() => sendSample(10_200, 0));
    expect(store.get(displayApproachingAtom)).toBe(true);
  } finally {
    view.unmount();
    mockRoute = priorRoute;
    AppState.currentState = previous;
    timerSpy.mockRestore();
    clockSpy.mockRestore();
  }
});

it('acquires and releases Android background magnetometer mode alongside motion when magnetic guidance is toggled', async () => {
  const motionModule = { setRideBackgroundEnabled: jest.fn() };
  const magnetometerModule = { setRideBackgroundEnabled: jest.fn() };
  const motionSpy = jest
    .spyOn(androidRideMotion, 'getAndroidRideMotion')
    .mockReturnValue(motionModule);
  const magSpy = jest
    .spyOn(androidRideMotion, 'getAndroidRideMagnetometer')
    .mockReturnValue(magnetometerModule);
  const origin = createStation(911, {
    line: { lineType: LineType.Subway, transportType: TransportType.Rail },
  });
  const target = createStation(912, {
    line: { lineType: LineType.Subway, transportType: TransportType.Rail },
  });
  mockTarget = target;
  const store = createStore();
  store.set(stationsAtom, [origin, target]);
  store.set(stationAtom, origin);
  store.set(selectedBoundAtom, target);
  store.set(selectedDirectionAtom, 'INBOUND');
  store.set(imuShadowEnabledAtom, true);
  store.set(imuMagneticGuidanceAtom, true);
  store.set(backgroundLocationTrackingAtom, true);
  const view = render(
    <Provider store={store}>
      <EnabledImuArrival />
    </Provider>
  );
  let unmounted = false;
  try {
    await act(async () => {});
    expect(motionModule.setRideBackgroundEnabled.mock.calls).toEqual([[true]]);
    expect(magnetometerModule.setRideBackgroundEnabled.mock.calls).toEqual([
      [true],
    ]);
    await act(async () => store.set(imuMagneticGuidanceAtom, false));
    expect(motionModule.setRideBackgroundEnabled.mock.calls).toEqual([[true]]);
    expect(magnetometerModule.setRideBackgroundEnabled.mock.calls).toEqual([
      [true],
      [false],
    ]);
    view.unmount();
    unmounted = true;
    expect(motionModule.setRideBackgroundEnabled.mock.calls).toEqual([
      [true],
      [false],
    ]);
  } finally {
    if (!unmounted) view.unmount();
    motionSpy.mockRestore();
    magSpy.mockRestore();
  }
});

it('keeps native motion and magnetometer subscriptions continuous across background station advances and route refreshes', async () => {
  const priorRoute = mockRoute;
  const previous = AppState.currentState;
  const stops = [921, 922, 923].map((id) =>
    createStation(id, {
      line: { lineType: LineType.Subway, transportType: TransportType.Rail },
    })
  );
  mockNextByOrigin = new Map([
    [921, stops[1]],
    [922, stops[2]],
  ]);
  mockRoute = {
    stops: [
      {
        stationId: 921,
        stopsHere: true,
        cumulativeMinutes: 0,
        departureCumulativeMinutes: 0,
      },
      {
        stationId: 922,
        stopsHere: true,
        cumulativeMinutes: 2,
        departureCumulativeMinutes: 2,
      },
      {
        stationId: 923,
        stopsHere: true,
        cumulativeMinutes: 4,
        departureCumulativeMinutes: 4,
      },
    ],
  };
  const fieldRemove = jest.fn();
  const fieldSpy = jest
    .spyOn(
      jest.requireMock<typeof import('~/lib/imuShadowSensor')>(
        '~/lib/imuShadowSensor'
      ),
      'subscribeImuTrialField'
    )
    .mockImplementation(async () => ({ remove: fieldRemove }));
  const activeListeners = new Set<typeof mockListener>();
  let droppedToZero = false;
  mockAddListener.mockImplementation((listener) => {
    mockListener = listener;
    activeListeners.add(listener);
    return {
      remove: () => {
        mockRemove();
        activeListeners.delete(listener);
        if (activeListeners.size === 0) droppedToZero = true;
      },
    };
  });
  mockRemove.mockClear();
  const store = createStore();
  store.set(stationsAtom, stops);
  store.set(stationAtom, stops[0]);
  store.set(selectedBoundAtom, stops[2]);
  store.set(selectedDirectionAtom, 'INBOUND');
  store.set(imuShadowEnabledAtom, true);
  store.set(imuMagneticGuidanceAtom, true);
  store.set(backgroundLocationTrackingAtom, true);
  AppState.currentState = 'active';
  const view = render(
    <Provider store={store}>
      <EnabledImuArrival />
    </Provider>
  );
  try {
    await act(async () => {});
    expect(activeListeners.size).toBe(1);
    expect(fieldSpy).toHaveBeenCalledTimes(1);
    expect(droppedToZero).toBe(false);
    expect(fieldRemove).not.toHaveBeenCalled();

    // Enter background, refresh station list, and advance from station 921 to 922.
    await act(async () => {
      AppState.currentState = 'background';
      DeviceEventEmitter.emit('change', 'background');
      store.set(stationsAtom, [...stops]);
    });
    await act(async () => {
      store.set(stationAtom, stops[1]);
    });

    // Overlapping handoff keeps the native EventEmitter count >= 1 throughout the ride,
    // preventing native stopObserving/startObserving hardware restarts.
    expect(activeListeners.size).toBe(1);
    expect(droppedToZero).toBe(false);
    expect(fieldSpy).toHaveBeenCalledTimes(1);
    expect(fieldRemove).not.toHaveBeenCalled();

    // Deliver motion samples only to the surviving active callback and verify
    // the new leg (922 -> 923) processes them.
    const emitToActive = (tMs: number, x: number) => {
      const timestamp = tMs / 1000;
      for (const listener of [...activeListeners]) {
        listener?.({
          acceleration: { x, y: 0, z: 0, timestamp },
          accelerationIncludingGravity: { x, y: 0, z: 9.81, timestamp },
          rotationRate: { alpha: 0, beta: 0, gamma: 0, timestamp },
        } as DeviceMotionMeasurement);
      }
    };
    await act(async () => {
      for (let t = 0; t <= 10_000; t += 100) {
        emitToActive(t, 1);
      }
    });
    expect(store.get(activeImuDepartureAtom)?.leg.fromId).toBe(922);
    expect(store.get(activeImuDepartureAtom)?.leg.toId).toBe(923);

    // Reaching the terminus has no next target, so both native sensors stop cleanly.
    await act(async () => {
      store.set(stationAtom, stops[2]);
    });
    expect(activeListeners.size).toBe(0);
    expect(droppedToZero).toBe(true);
    expect(fieldRemove).toHaveBeenCalledTimes(1);
  } finally {
    view.unmount();
    fieldSpy.mockRestore();
    mockAddListener.mockImplementation((listener) => {
      mockListener = listener;
      return { remove: mockRemove };
    });
    mockNextByOrigin = null;
    mockRoute = priorRoute;
    AppState.currentState = previous;
  }
});

it('measures elapsed leg time from vibrationStartMs when vibration confirms departure', async () => {
  const previousAppState = AppState.currentState;
  AppState.currentState = 'active';
  const store = createStore();
  const origin = createStation(931, {
    line: { transportType: TransportType.Rail },
  });
  const target = createStation(932, {
    line: { transportType: TransportType.Rail },
  });
  const priorRoute = mockRoute;
  mockRoute = {
    stops: [
      {
        stationId: 931,
        stopsHere: true,
        cumulativeMinutes: 0,
        departureCumulativeMinutes: 0,
      },
      {
        stationId: 932,
        stopsHere: true,
        cumulativeMinutes: 1,
        departureCumulativeMinutes: 1.5,
      },
    ],
  };
  mockNextByOrigin = new Map([[931, target]]);
  store.set(imuShadowEnabledAtom, true);
  store.set(stationsAtom, [origin, target]);
  store.set(stationAtom, origin);
  store.set(selectedBoundAtom, target);
  store.set(selectedDirectionAtom, 'INBOUND');
  store.set(arrivedAtom, true);
  let phase: StopTrialPhase = 'waiting';
  const stepSpy = jest
    .spyOn(ImuStopTrial.prototype, 'step')
    .mockImplementation((sample) => {
      const previous = phase;
      if (sample.timeMs === 38_000) phase = 'running';
      if (sample.timeMs === 65_000) phase = 'stop';
      if (previous === phase && sample.timeMs !== 65_000) return null;
      return {
        timeMs: sample.timeMs,
        ...(previous !== 'running' &&
          phase === 'running' && { vibrationStartMs: 26_000 }),
        baseline: 'waiting',
        magnetic: 'waiting',
        guardedRestart: phase,
        stopProbability: 0.8,
        magneticSd: null,
        vetoEvidence: false,
      };
    });
  const view = render(
    <Provider store={store}>
      <EnabledImuArrival />
    </Provider>
  );
  try {
    await act(async () => {});
    const send = (tMs: number) => {
      const timestamp = tMs / 1000;
      mockListener?.({
        acceleration: { x: 0, y: 0, z: 0, timestamp },
        accelerationIncludingGravity: { x: 0, y: 0, z: 9.81, timestamp },
        rotationRate: { alpha: 0, beta: 0, gamma: 0, timestamp },
      } as DeviceMotionMeasurement);
    };
    await act(async () => {
      // Confirmed running at 38 s (vibration started at 26 s), stopped at 65 s.
      // Elapsed from confirmation is only 27 s (< 36 s = 60% of 60 s ETA),
      // while elapsed from vibrationStartMs is 39 s (>= 36 s).
      for (let t = 0; t <= 65_000; t += 100) send(t);
    });
    expect(store.get(stationAtom)).toBe(target);
    expect(store.get(displayArrivedAtom)).toBe(true);
    expect(store.get(stationForHeaderAtom)).toBe(target);
  } finally {
    view.unmount();
    stepSpy.mockRestore();
    mockNextByOrigin = null;
    mockRoute = priorRoute;
    AppState.currentState = previousAppState;
  }
});

it('preserves a background-running leg across a >500 ms gap on the first sample after returning to foreground', async () => {
  const priorRoute = mockRoute;
  const previous = AppState.currentState;
  const origin = createStation(941, {
    line: { lineType: LineType.Subway, transportType: TransportType.Rail },
  });
  const target = createStation(942, {
    line: { lineType: LineType.Subway, transportType: TransportType.Rail },
  });
  mockRoute = {
    stops: [
      {
        stationId: 941,
        stopsHere: true,
        cumulativeMinutes: 0,
        departureCumulativeMinutes: 0,
      },
      {
        stationId: 942,
        stopsHere: true,
        cumulativeMinutes: 1,
        departureCumulativeMinutes: 1.5,
      },
    ],
  };
  mockNextByOrigin = new Map([[941, target]]);
  const store = createStore();
  store.set(imuShadowEnabledAtom, true);
  store.set(backgroundLocationTrackingAtom, true);
  store.set(stationsAtom, [origin, target]);
  store.set(stationAtom, origin);
  store.set(selectedBoundAtom, target);
  store.set(selectedDirectionAtom, 'INBOUND');
  store.set(arrivedAtom, true);
  AppState.currentState = 'active';
  let phase: StopTrialPhase = 'waiting';
  const stepSpy = jest
    .spyOn(ImuStopTrial.prototype, 'step')
    .mockImplementation((sample) => {
      const prev = phase;
      if (sample.timeMs === 1_000) phase = 'running';
      if (sample.timeMs === 40_000) phase = 'stop';
      if (prev === phase && sample.timeMs !== 40_000) return null;
      return {
        timeMs: sample.timeMs,
        baseline: 'waiting',
        magnetic: 'waiting',
        guardedRestart: phase,
        stopProbability: 0.8,
        magneticSd: null,
        vetoEvidence: false,
      };
    });
  const view = render(
    <Provider store={store}>
      <EnabledImuArrival />
    </Provider>
  );
  try {
    await act(async () => {});
    const send = (tMs: number) => {
      const timestamp = tMs / 1000;
      mockListener?.({
        acceleration: { x: 0, y: 0, z: 0, timestamp },
        accelerationIncludingGravity: { x: 0, y: 0, z: 9.81, timestamp },
        rotationRate: { alpha: 0, beta: 0, gamma: 0, timestamp },
      } as DeviceMotionMeasurement);
    };
    await act(async () => {
      for (let t = 0; t <= 10_000; t += 100) send(t);
    });
    expect(store.get(displayArrivedAtom)).toBe(false);
    // Lock screen while running, then unlock and receive the first sample after a 1.5 s gap.
    await act(async () => {
      AppState.currentState = 'background';
      DeviceEventEmitter.emit('change', 'background');
    });
    await act(async () => {
      AppState.currentState = 'active';
      DeviceEventEmitter.emit('change', 'active');
    });
    await act(async () => {
      for (let t = 11_500; t <= 40_000; t += 100) send(t);
    });
    expect(new Set(stepSpy.mock.instances).size).toBe(1);
    expect(store.get(stationAtom)).toBe(target);
    expect(store.get(displayArrivedAtom)).toBe(true);
  } finally {
    view.unmount();
    stepSpy.mockRestore();
    mockNextByOrigin = null;
    mockRoute = priorRoute;
    AppState.currentState = previous;
  }
});

it('preserves the ImuStopTrial buffer across a GPS arrival on the same route while retiring the old ETA', async () => {
  const priorRoute = mockRoute;
  const previous = AppState.currentState;
  const s1 = createStation(951, {
    line: { lineType: LineType.Subway, transportType: TransportType.Rail },
  });
  const s2 = createStation(952, {
    line: { lineType: LineType.Subway, transportType: TransportType.Rail },
  });
  const s3 = createStation(953, {
    line: { lineType: LineType.Subway, transportType: TransportType.Rail },
  });
  mockRoute = {
    stops: [s1, s2, s3].map((s, i) => ({
      stationId: s.id,
      stopsHere: true,
      cumulativeMinutes: i,
      departureCumulativeMinutes: i + 0.5,
    })),
  };
  mockNextByOrigin = new Map([
    [951, s2],
    [952, s3],
  ]);
  const store = createStore();
  store.set(imuShadowEnabledAtom, true);
  store.set(stationsAtom, [s1, s2, s3]);
  store.set(stationAtom, s1);
  store.set(selectedBoundAtom, s3);
  store.set(selectedDirectionAtom, 'INBOUND');
  store.set(arrivedAtom, true);
  AppState.currentState = 'active';
  let phase: StopTrialPhase = 'waiting';
  const stepSpy = jest
    .spyOn(ImuStopTrial.prototype, 'step')
    .mockImplementation((sample) => {
      const prev = phase;
      if (sample.timeMs === 1_000) phase = 'running';
      if (sample.timeMs === 25_000) phase = 'running';
      if (prev === phase && sample.timeMs !== 25_000) return null;
      return {
        timeMs: sample.timeMs,
        baseline: 'waiting',
        magnetic: 'waiting',
        guardedRestart: phase,
        stopProbability: 0.2,
        magneticSd: null,
        vetoEvidence: false,
      };
    });
  const syncSpy = jest.spyOn(ImuStopTrial.prototype, 'syncStopped');
  const view = render(
    <Provider store={store}>
      <EnabledImuArrival />
    </Provider>
  );
  try {
    await act(async () => {});
    const send = (tMs: number) => {
      const timestamp = tMs / 1000;
      mockListener?.({
        acceleration: { x: 0, y: 0, z: 0, timestamp },
        accelerationIncludingGravity: { x: 0, y: 0, z: 9.81, timestamp },
        rotationRate: { alpha: 0, beta: 0, gamma: 0, timestamp },
      } as DeviceMotionMeasurement);
    };
    await act(async () => {
      for (let t = 0; t <= 10_000; t += 100) send(t);
    });
    expect(store.get(imuEtaTargetAtom)).toBe(s2);
    // GPS arrives at s2 before IMU stops.
    await act(async () => {
      store.set(stationState, (prev) => ({
        ...prev,
        station: s2,
        arrived: true,
      }));
    });
    expect(store.get(imuEtaTargetAtom)).toBeNull();
    expect(syncSpy).toHaveBeenCalledWith(10_000);
    await act(async () => {
      phase = 'stop';
      for (let t = 10_500; t <= 25_000; t += 500) send(t);
    });
    // The exact same ImuStopTrial instance continues without a 24 s reset.
    expect(new Set(stepSpy.mock.instances).size).toBe(1);
    expect(store.get(imuEtaTargetAtom)).toBe(s3);
  } finally {
    view.unmount();
    stepSpy.mockRestore();
    syncSpy.mockRestore();
    mockNextByOrigin = null;
    mockRoute = priorRoute;
    AppState.currentState = previous;
  }
});

it('completes foreground-ended trial handoff even before any recorded phase transition', async () => {
  const previous = AppState.currentState;
  const priorRoute = mockRoute;
  const origin = createStation(961, {
    line: { lineType: LineType.Subway, transportType: TransportType.Rail },
  });
  const target = createStation(962, {
    line: { lineType: LineType.Subway, transportType: TransportType.Rail },
  });
  mockRoute = {
    stops: [origin, target].map((s, i) => ({
      stationId: s.id,
      stopsHere: true,
      cumulativeMinutes: i,
      departureCumulativeMinutes: i,
    })),
  };
  mockNextByOrigin = new Map([[961, target]]);
  const store = createStore();
  store.set(imuShadowEnabledAtom, true);
  store.set(imuRecordingActiveAtom, true);
  store.set(backgroundLocationTrackingAtom, true);
  store.set(stationsAtom, [origin, target]);
  store.set(stationAtom, origin);
  store.set(selectedBoundAtom, target);
  store.set(selectedDirectionAtom, 'INBOUND');
  store.set(arrivedAtom, true);
  AppState.currentState = 'active';
  const trial = new ImuStopTrial();
  let phase: StopTrialPhase = 'waiting';
  jest.spyOn(trial, 'lastMotionTimeMs', 'get').mockReturnValue(1_200);
  const stepSpy = jest.spyOn(trial, 'step').mockImplementation((sample) => {
    if (sample.timeMs === 5_000) phase = 'running';
    return {
      timeMs: sample.timeMs,
      baseline: 'waiting',
      magnetic: 'waiting',
      guardedRestart: phase,
      stopProbability: 0.2,
      magneticSd: null,
      vetoEvidence: false,
    };
  });
  const captured: recordingStore.Recording = {
    schemaVersion: 1,
    mode: 'imu',
    appVersion: null,
    buildNumber: null,
    platform: 'ios',
    osVersion: '',
    startedAtMs: 0,
    endedAtMs: 1_200,
    endReason: 'foreground-ended',
    stops: [],
    legs: [],
    motion: [],
    observations: [],
    events: [],
    battery: [],
  };
  const captureSpy = jest
    .spyOn(recordingStore, 'getLastImuShadowRecording')
    .mockReturnValue(captured);
  const view = render(
    <Provider store={store}>
      <EnabledImuArrival />
    </Provider>
  );
  try {
    await act(async () => {});
    // Foreground recording ends before recordedRidePhaseAtom ever became non-null.
    await act(async () => {
      AppState.currentState = 'background';
      DeviceEventEmitter.emit('change', 'background');
      store.set(backgroundTrialHandoffAtom, trial);
      store.set(recordedRidePhaseAtom, null);
      store.set(imuRecordingActiveAtom, false);
      store.set(backgroundTrialHandoffAtom, null);
    });
    await act(async () => {
      mockListener?.({
        acceleration: { x: 0, y: 0, z: 0, timestamp: 5 },
        accelerationIncludingGravity: { x: 0, y: 0, z: 9.81, timestamp: 5 },
        rotationRate: { alpha: 0, beta: 0, gamma: 0, timestamp: 5 },
      } as DeviceMotionMeasurement);
    });
    expect(stepSpy).toHaveBeenCalled();
    expect(captured.handoffDecisions).toEqual(
      expect.arrayContaining([expect.objectContaining({ phase: 'running' })])
    );
  } finally {
    view.unmount();
    captureSpy.mockRestore();
    stepSpy.mockRestore();
    mockNextByOrigin = null;
    mockRoute = priorRoute;
    AppState.currentState = previous;
  }
});

it('uses vibrationStartMs when checking whether a post-stop restart crossed the arrival window', async () => {
  const previous = AppState.currentState;
  const priorRoute = mockRoute;
  const origin = createStation(971, {
    line: { lineType: LineType.Subway, transportType: TransportType.Rail },
  });
  const target = createStation(972, {
    line: { lineType: LineType.Subway, transportType: TransportType.Rail },
  });
  const following = createStation(973, {
    line: { lineType: LineType.Subway, transportType: TransportType.Rail },
  });
  mockRoute = {
    stops: [
      {
        stationId: 971,
        stopsHere: true,
        cumulativeMinutes: 0,
        departureCumulativeMinutes: 0,
      },
      {
        stationId: 972,
        stopsHere: true,
        cumulativeMinutes: 2,
        departureCumulativeMinutes: 2.5,
      },
      {
        stationId: 973,
        stopsHere: true,
        cumulativeMinutes: 3.5,
        departureCumulativeMinutes: 4,
      },
    ],
  };
  mockNextByOrigin = new Map([
    [971, target],
    [972, following],
  ]);
  const store = createStore();
  store.set(imuShadowEnabledAtom, true);
  store.set(stationsAtom, [origin, target, following]);
  store.set(stationAtom, origin);
  store.set(selectedBoundAtom, following);
  store.set(selectedDirectionAtom, 'INBOUND');
  store.set(arrivedAtom, true);
  AppState.currentState = 'active';
  let phase: StopTrialPhase = 'waiting';
  const stepSpy = jest
    .spyOn(ImuStopTrial.prototype, 'step')
    .mockImplementation((sample) => {
      const prev = phase;
      if (sample.timeMs === 1_000) phase = 'running';
      // False mid-tunnel stop at 62 s (< 72 s = 60% of 120 s ETA).
      if (sample.timeMs === 62_000) phase = 'stop';
      // Vibration resumed at 66 s (< 72 s), confirmed 12 s later at 78 s (>= 72 s).
      if (sample.timeMs === 78_000) phase = 'running';
      // Real station stop at 125 s.
      if (sample.timeMs === 125_000) phase = 'stop';
      if (prev === phase && sample.timeMs !== 125_000) return null;
      return {
        timeMs: sample.timeMs,
        ...(sample.timeMs === 78_000 && { vibrationStartMs: 66_000 }),
        baseline: 'waiting',
        magnetic: 'waiting',
        guardedRestart: phase,
        stopProbability: 0.8,
        magneticSd: null,
        vetoEvidence: false,
      };
    });
  const view = render(
    <Provider store={store}>
      <EnabledImuArrival />
    </Provider>
  );
  try {
    await act(async () => {});
    const send = (tMs: number) => {
      const timestamp = tMs / 1000;
      mockListener?.({
        acceleration: { x: 0, y: 0, z: 0, timestamp },
        accelerationIncludingGravity: { x: 0, y: 0, z: 9.81, timestamp },
        rotationRate: { alpha: 0, beta: 0, gamma: 0, timestamp },
      } as DeviceMotionMeasurement);
    };
    await act(async () => {
      for (let t = 0; t <= 78_000; t += 500) send(t);
    });
    const active = store.get(activeImuDepartureAtom);
    expect(active).not.toBeNull();
    expect(active?.unresolvedRestart).toBeUndefined();
    await act(async () => {
      for (let t = 78_500; t <= 125_000; t += 500) send(t);
    });
    expect(store.get(stationAtom)).toBe(target);
    expect(store.get(displayArrivedAtom)).toBe(true);
  } finally {
    view.unmount();
    stepSpy.mockRestore();
    mockNextByOrigin = null;
    mockRoute = priorRoute;
    AppState.currentState = previous;
  }
});
