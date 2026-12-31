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
import {
  ImuStopTrial,
  type StopTrialObservation,
  type StopTrialPhase,
} from '~/lib/imuStopTrial';
import * as nativeRideMotion from '~/lib/nativeRideMotion';
import { rideGuidanceAtom } from '~/lib/rideGuidance/engine';
import * as trackDistances from '~/lib/trackDistances';
import * as appStore from '~/store';
import { etaAnchorAtom } from '~/store/atoms/etaFallback';
import {
  gpsRecoveryStationAtom,
  holdingImuArrivalAtom,
  holdingImuProgressAtom,
} from '~/store/atoms/imuArrival';
import {
  backgroundTrialHandoffAtom,
  imuRecordingActiveAtom,
  imuShadowEnabledAtom,
  recordedGuidanceLegAtom,
  recordedRidePhaseAtom,
} from '~/store/atoms/imuShadow';
import {
  backgroundLocationTrackingAtom,
  locationAtom,
  resetLocationState,
} from '~/store/atoms/location';
import { manualStationCorrectionAtom } from '~/store/atoms/manualStationCorrection';
import { stationForHeaderAtom } from '~/store/atoms/navigation';
import stationState, {
  activeImuDepartureAtom,
  ambiguousImuStopAtom,
  arrivedAtom,
  currentStationVisitAtom,
  displayApproachingAtom,
  displayArrivedAtom,
  imuEtaTargetAtom,
  lastImuArrivalAtom,
  markImuEtaApproachAtom,
  observeStationVisitAtom,
  rideKeyAtom,
  selectedBoundAtom,
  selectedDirectionAtom,
  stationAtom,
  stationsAtom,
} from '~/store/atoms/station';
import tuningState from '~/store/atoms/tuning';
import { handleLocationTaskBatch } from '~/utils/handleLocationTaskBatch';
import {
  handleTrackingLocation,
  resetTrackingLocationDedup,
  setOneShotLocation,
} from '~/utils/handleTrackingLocation';
import { getImuDecisionDiagnostics } from '~/utils/imuDecisionDiagnostics';
import * as imuTelemetry from '~/utils/imuDecisionTelemetry';
import * as appVariant from '~/utils/isDevApp';
import * as monotonicNowModule from '~/utils/monotonicNow';
import * as observations from '~/utils/rideObservation';
import * as telemetryConfig from '~/utils/telemetryConfig';
import { createStation, createStationNumber } from '~/utils/test/factories';
import { feedHandlingStop, handlingStopCases } from '~/utils/test/handlingStop';
import { walkingMotion } from '~/utils/test/walkingMotion';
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

it('can start after a rejected mid-leg sensor recovery before the first sample', async () => {
  const store = createStore();
  const stops = [1, 2].map((id) =>
    createStation(id, {
      line: { lineType: LineType.Subway, transportType: TransportType.Rail },
    })
  );
  mockNextByOrigin = new Map([[1, stops[1]]]);
  mockHasRoute = false;
  const previous = AppState.currentState;
  AppState.currentState = 'active';
  store.set(imuShadowEnabledAtom, true);
  store.set(stationsAtom, stops);
  store.set(stationAtom, stops[0]);
  store.set(selectedBoundAtom, stops[1]);
  store.set(selectedDirectionAtom, 'INBOUND');
  store.set(arrivedAtom, false);
  const remove = jest.fn();
  const start = jest
    .spyOn(nativeRideMotion, 'startNativeRide')
    .mockReturnValue({ remove });
  const view = render(
    <Provider store={store}>
      <EnabledImuArrival />
    </Provider>
  );
  try {
    await act(async () => {});
    expect(start).toHaveBeenCalledTimes(1);
    const { resume } = start.mock.calls[0][0];
    act(() => {
      store.set(etaAnchorAtom, {
        stationId: 1,
        kind: 'DEPARTED',
        observedAtMs: Date.now(),
      });
      resume?.();
    });
    expect(remove).toHaveBeenCalledTimes(1);
    expect(start).toHaveBeenCalledTimes(1);
    await act(async () => {
      store.set(etaAnchorAtom, null);
    });
    expect(start).toHaveBeenCalledTimes(2);
  } finally {
    AppState.currentState = previous;
    view.unmount();
  }
});

it.each([false, true])(
  'mounts ride motion effects only after opt-in (canary: %s)',
  (canary) => {
    jest.replaceProperty(appVariant, 'isCanaryApp', canary);
    const store = createStore();
    store.set(imuShadowEnabledAtom, false);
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
  { recording: false, hasRoute: true, midRide: true },
  { recording: false, hasRoute: true, midLeg: 'rebound' },
  { recording: false, hasRoute: true, midLeg: 'at station' },
  { recording: false, hasRoute: true, midLeg: 'score' },
  { recording: false, hasRoute: true, midLeg: 'early' },
  { recording: false, hasRoute: true, midLeg: 'default arrived' },
  { recording: false, hasRoute: true, midLeg: 'observed visit' },
  { recording: false, hasRoute: true, midLeg: 'moving fix' },
  { recording: false, hasRoute: true, midLeg: 'precise fix' },
  { recording: false, hasRoute: true, midLeg: 'overlapping fix' },
  { recording: false, hasRoute: true, midLeg: 'expired fix' },
  { recording: false, hasRoute: true, midLeg: 'weak stop' },
  { recording: true, hasRoute: true, midLeg: 'early' },
  { recording: false, hasRoute: true, midLeg: 'gap' },
  { recording: false, hasRoute: true, midLeg: 'invalid' },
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
  'uses guarded motion in station guidance (recording=$recording, ETA route=$hasRoute, pressure=$pressureMode, mid-leg=$midLeg)',
  async ({
    recording,
    pressureMode,
    hasRoute,
    gap,
    heldStop,
    earlyFix,
    midRide,
    midLeg,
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
    if (recording && !midLeg)
      store.set(recordedRidePhaseAtom, { phase: 'running', timeMs: 1000 });
    const departureWallMs = Date.now();
    if (midRide || (midLeg && midLeg !== 'default arrived'))
      store.set(arrivedAtom, false);
    if (midLeg === 'at station') {
      store.set(etaAnchorAtom, {
        kind: 'AT_STATION',
        observedAtMs: departureWallMs - 15000,
        stationId: 101,
      });
    }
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
        midLegStopConfirmed:
          !!midLeg &&
          midLeg !== 'score' &&
          midLeg !== 'weak stop' &&
          phase === 'stop',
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
          store.set(recordedRidePhaseAtom, {
            phase: next,
            timeMs,
            ...(midLeg && {
              observation: {
                timeMs,
                guardedRestart: next,
                baseline: 'waiting',
                magnetic: 'waiting',
                stopProbability: null,
                magneticSd: null,
                vetoEvidence: false,
                midLegStopConfirmed: next === 'stop',
              },
            }),
          });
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
      if (midLeg) {
        if (!recording) await send('waiting', 900);
        const leg = recording
          ? store.get(recordedGuidanceLegAtom)
          : step.mock.contexts.at(-1)?.guidanceLeg;
        if (recording) leg?.onFirstMotion?.(900);
        expect(leg?.getMidLegStartMs?.()).toBe(900);
        expect(leg?.getDepartureSensorMs?.()).toBeNull();
        expect(seed).not.toHaveBeenCalled();
        // The station visit may be confirmed after subscription, before
        // the first recognizable acceleration.
        if (midLeg === 'observed visit') {
          act(() =>
            store.set(observeStationVisitAtom, stops[0], Date.now(), 'gps')
          );
        }
        await send('running', 13000);
        if (midLeg !== 'observed visit')
          expect(leg?.getDepartureSensorMs?.()).toBe(13000);
        if (midLeg === 'gap') {
          lastTimeMs += 1000;
          await send('running', lastTimeMs + 100);
          expect(leg?.getMidLegStartMs?.()).toBeNull();
          // A full model window after the gap cannot restore the exception.
          await send('running', lastTimeMs + 24000);
          expect(leg?.getMidLegStartMs?.()).toBeNull();
        }
        if (midLeg === 'invalid') leg?.onInvalidMotion?.();
        if (midLeg.endsWith(' fix')) {
          stops.forEach((station, i) => {
            Object.assign(station, { latitude: 35 + i / 100, longitude: 139 });
          });
          const now = Date.now() + 10010;
          jest.spyOn(Date, 'now').mockReturnValue(now);
          const overlaps = midLeg === 'overlapping fix';
          act(() =>
            store.set(locationAtom, {
              timestamp:
                now - (midLeg === 'expired fix' ? 10001 : overlaps ? 10000 : 0),
              coords: {
                speed: midLeg === 'moving fix' ? 8 : 0,
                accuracy: overlaps ? 90 : 15,
                latitude: overlaps ? 35.011 : 35.01,
                longitude: 139,
              },
            } as LocationObject)
          );
        }
        // All cases are below 60% of this one-minute leg when measured
        // from the first acceleration or the restart after the gap.
        const at = ['rebound', 'at station', 'score'].includes(midLeg)
          ? 36900
          : 25900;
        await send('stop', Math.max(at, lastTimeMs + 100));
        const arrived = [
          'rebound',
          'at station',
          'early',
          'default arrived',
          'precise fix',
          'expired fix',
        ].includes(midLeg);
        const expected = arrived ? stops[1] : stops[0];
        expect(store.get(stationAtom)).toBe(expected);
        expect(leg?.getMidLegStartMs?.()).toBeNull();
        // Waiting at the signal must never mature an ineligible stop.
        await send('stop', 51000);
        expect(store.get(stationAtom)).toBe(expected);
        if (midLeg === 'overlapping fix') {
          // Only a precise fix can lift this hold during the same stop.
          act(() =>
            store.set(locationAtom, {
              timestamp: Date.now(),
              coords: {
                speed: 0,
                accuracy: 12,
                latitude: 35.01,
                longitude: 139,
              },
            } as LocationObject)
          );
          await send('stop', 52000);
          expect(store.get(stationAtom)).toBe(stops[1]);
        }
        if (arrived) {
          expect(store.get(stationForHeaderAtom)).toBe(stops[1]);
          expect(store.get(displayArrivedAtom)).toBe(true);
          // The next leg must ignore even a stale first-leg signal.
          await send('running', 52000);
          await send('stop', 78000);
          expect(store.get(stationAtom)).toBe(stops[1]);
        }
        return;
      }
      if (midRide) {
        expect(mockListener).toBeDefined();
        await send('stop', 900);
        expect(seed).not.toHaveBeenCalled();
        expect(store.get(activeImuDepartureAtom)).toBeNull();
        expect(store.get(stationAtom)).toBe(stops[0]);
        await send('running', 13000);
        await send('stop', 50000);
        expect(store.get(stationAtom)).toBe(stops[1]);
        expect(store.get(stationForHeaderAtom)).toBe(stops[1]);
        expect(store.get(displayArrivedAtom)).toBe(true);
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
        if (anchorSpeed != null) {
          const firstSampleMs = refreshBeforeSample ? 1000 : 900;
          expect(seed).toHaveBeenCalledWith(firstSampleMs);
          expect(
            step.mock.contexts.at(-1)?.guidanceLeg?.getMidLegStartMs?.()
          ).toBeNull();
          expect(
            step.mock.contexts.at(-1)?.guidanceLeg?.getDepartureSensorMs?.()
          ).toBe(firstSampleMs - (Date.now() - (departureWallMs - 9900)));
        }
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
      await send('running', 22_100);
      expect(trial.guidanceLeg?.getDepartureSensorMs?.()).toBe(6000);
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
  const start = (experimentEnabled = true, route = stops, recording = true) => {
    const store = createStore();
    store.set(imuShadowEnabledAtom, experimentEnabled);
    store.set(stationsAtom, route);
    store.set(stationAtom, route[0]);
    store.set(selectedBoundAtom, route[route.length - 1]);
    store.set(selectedDirectionAtom, 'INBOUND');
    store.set(imuRecordingActiveAtom, recording);
    view = render(
      <Provider store={store}>
        <EnabledImuArrival />
      </Provider>
    );
    const send = (phase: StopTrialPhase, timeMs: number) =>
      act(() => store.set(recordedRidePhaseAtom, { phase, timeMs }));
    const fix = (accuracy: number, near = origin, speed?: number, offset = 0) =>
      act(() =>
        store.set(locationAtom, {
          timestamp: Date.now() + offset,
          coords: {
            latitude: near.latitude,
            longitude: near.longitude,
            accuracy,
            ...(speed != null && { speed }),
          },
        } as LocationObject)
      );
    return { store, send, fix };
  };

  it('discards a withheld departure when the train is still at the origin at the next stop', () => {
    const { store, send, fix } = start();
    fix(12, origin, 0);
    send('running', 1000);
    advance(30000);
    fix(12, origin, 0);
    send('stop', 31000);
    advance(5000);
    const observed = Date.now();
    send('running', 36000);
    advance(3000);
    fix(12, origin, 5);
    expect(store.get(activeImuDepartureAtom)?.etaDeparture?.observedAtMs).toBe(
      observed
    );
  });

  it.each([true, false])(
    'checks a withheld departure when the stationary fix follows the stop (at origin %s)',
    (atOrigin) => {
      const { store, send, fix } = start();
      const original = Date.now();
      fix(12, origin, 0);
      send('running', 1000);
      advance(30000);
      send('stop', 31000);
      advance(100);
      send('stop', 31100);
      fix(12, atOrigin ? origin : target, 0);
      advance(4900);
      const restarted = Date.now();
      send('running', 36000);
      expect(store.get(activeImuDepartureAtom)).toBeNull();
      advance(3000);
      fix(12, origin, 5);
      expect(
        store.get(activeImuDepartureAtom)?.etaDeparture?.observedAtMs
      ).toBe(atOrigin ? restarted : original);
    }
  );

  it.each(['stop', 'gap', 'expired', 'coarse', 'correction'] as const)(
    'does not retry a withheld departure after %s',
    (reason) => {
      const { store, send, fix } = start();
      fix(12, origin, 0);
      send('running', 1000);
      advance(reason === 'expired' ? 10001 : 2000);
      if (reason === 'stop') send('stop', 3000);
      if (reason === 'gap') act(() => store.set(recordedRidePhaseAtom, null));
      if (reason === 'correction')
        act(() =>
          store.set(manualStationCorrectionAtom, {
            station: target,
            stations: stops,
            location: null,
          })
        );
      fix(reason === 'coarse' ? 75 : 12, origin, 6);
      expect(store.get(activeImuDepartureAtom)).toBeNull();
    }
  );

  it('publishes a withheld departure when a newer fix confirms movement', () => {
    const { store, send, fix } = start();
    fix(12, origin, 0);
    const observed = Date.now();
    send('running', 1000);
    expect(store.get(activeImuDepartureAtom)).toBeNull();
    advance(2000);
    fix(12, origin, 6);
    expect(store.get(activeImuDepartureAtom)?.etaDeparture?.observedAtMs).toBe(
      observed
    );
  });

  it.each([
    [12, 17, 1000, 0, true],
    [75, 17, 1000, 0, false],
    [12, 8, 1000, 0, false],
    [12, 17, 1000, -1000, false],
    [12, 17, 10001, 0, false],
  ] as const)(
    'checks continuing motion across a stop (accuracy %s, speed %s, delay %s, offset %s)',
    (accuracy, speed, delay, offset, resume) => {
      const { store, send, fix } = start();
      const trial = new ImuStopTrial();
      const moving = jest.spyOn(trial, 'startFromMovingFix');
      trial.step(
        {
          timeMs: 73000,
          acceleration: { x: 0, y: 0, z: 0 },
          accelerationIncludingGravity: { x: 0, y: 0, z: 9.81 },
          rotationDegPerSecond: 0,
        },
        true
      );
      trial.syncStopped(73000);
      send('running', 1000);
      const departure = store.get(activeImuDepartureAtom)?.etaDeparture;
      expect(departure).toBeDefined();
      advance(71000);
      fix(12, origin, 18);
      act(() =>
        store.set(recordedRidePhaseAtom, {
          phase: 'stop',
          timeMs: 72000,
          trial,
        })
      );
      advance(delay);
      fix(accuracy, origin, speed, offset);
      expect(moving).toHaveBeenCalledTimes(resume ? 1 : 0);
      expect(store.get(activeImuDepartureAtom)?.etaDeparture).toBe(departure);
      if (resume) {
        expect(moving).toHaveBeenCalledWith(73000);
        advance(41000);
        send('stop', 114000);
        expect(store.get(stationAtom)).toBe(target);
      }
    }
  );

  it.each([
    ['delayed', 10000, true],
    ['same time', 10000, true],
    ['missing', 10000, true],
    ['delayed', 10001, false],
    ['slow', 2000, false],
    ['coarse', 2000, false],
  ] as const)(
    'checks the first fix measured after a stop (%s, next fix at %s ms)',
    (first, elapsed, resume) => {
      const { store, send, fix } = start();
      const trial = new ImuStopTrial();
      const moving = jest
        .spyOn(trial, 'startFromMovingFix')
        .mockReturnValue(true);
      jest
        .spyOn(trial, 'lastMotionTimeMs', 'get')
        .mockReturnValue(72000 + elapsed);
      send('running', 1000);
      advance(70000);
      fix(12, origin, 18);
      advance(1000);
      act(() =>
        store.set(recordedRidePhaseAtom, {
          phase: 'stop',
          timeMs: 72000,
          trial,
        })
      );
      advance(1000);
      if (first === 'missing') act(() => store.set(locationAtom, null));
      else if (first === 'delayed') fix(12, origin, 17, -1500);
      else if (first === 'same time') fix(12, origin, 17, -1000);
      else if (first === 'slow') fix(12, origin, 1);
      else fix(75, origin, 17);
      expect(moving).not.toHaveBeenCalled();
      advance(elapsed - 1000);
      fix(12, origin, 16);
      expect(moving).toHaveBeenCalledTimes(resume ? 1 : 0);
    }
  );

  it.each([10000, 10001])(
    'retries a rejected moving request within the original stop deadline (%s ms)',
    (elapsed) => {
      const { store, send, fix } = start();
      const trial = new ImuStopTrial();
      const moving = jest
        .spyOn(trial, 'startFromMovingFix')
        .mockReturnValueOnce(false)
        .mockReturnValue(true);
      const latest = jest
        .spyOn(trial, 'lastMotionTimeMs', 'get')
        .mockReturnValue(73000);
      send('running', 1000);
      const departure = store.get(activeImuDepartureAtom)?.etaDeparture;
      advance(71000);
      fix(12, origin, 18);
      act(() =>
        store.set(recordedRidePhaseAtom, {
          phase: 'stop',
          timeMs: 72000,
          trial,
        })
      );
      advance(1000);
      fix(12, origin, 17);
      expect(moving).toHaveBeenCalledWith(73000);
      advance(elapsed - 1000);
      latest.mockReturnValue(72000 + elapsed);
      fix(12, origin, 16);
      expect(moving).toHaveBeenCalledTimes(elapsed === 10000 ? 2 : 1);
      if (elapsed === 10000) expect(moving).toHaveBeenLastCalledWith(82000);
      advance(32000);
      send('stop', 114000);
      expect(store.get(stationAtom)).toBe(elapsed === 10000 ? target : origin);
      if (elapsed > 10000)
        expect(store.get(activeImuDepartureAtom)?.etaDeparture).toBe(departure);
    }
  );

  it.each(['recording', 'quiet', 'native', 'stop', 'correction'] as const)(
    'rechecks a held departure only on a later sample of the same run (%s)',
    async (scenario) => {
      const native = scenario === 'native';
      const subscribe = jest
        .spyOn(nativeRideMotion, 'startNativeRide')
        .mockReturnValue({ remove: jest.fn() });
      const { store, send } = start(true, stops, !native);
      await act(async () => {});
      const input = subscribe.mock.calls.at(-1)?.[0];
      const engine = store.get(rideGuidanceAtom);
      const publish = engine.send.bind(engine);
      let attempts = 0;
      jest.spyOn(engine, 'send').mockImplementation((action, at, epoch) => {
        if (action.op === 'departure' && ++attempts === 1)
          return publish(action, at, engine.status.epoch + 1);
        return publish(action, at, epoch);
      });
      const at = Date.now();
      if (native) {
        if (!input) throw new Error('missing subscription');
        act(() =>
          input.accept({
            timeMs: 1000,
            gap: false,
            reset: false,
            decision: {
              timeMs: 1000,
              baseline: 'running',
              magnetic: 'running',
              guardedRestart: 'running',
              magneticSd: null,
              stopProbability: null,
              vetoEvidence: false,
            },
          })
        );
      } else send('running', 1000);
      expect(attempts).toBe(1);
      expect(store.get(activeImuDepartureAtom)).toBeNull();
      advance(100);
      if (scenario === 'stop') {
        send('stop', 1100);
        expect(attempts).toBe(1);
        expect(store.get(activeImuDepartureAtom)).toBeNull();
        return;
      }
      if (scenario === 'correction') {
        const leg = store.get(recordedGuidanceLegAtom);
        act(() =>
          store.set(manualStationCorrectionAtom, {
            station: origin,
            stations: stops,
            location: null,
          })
        );
        act(() => leg?.retryDeparture?.(1100));
        expect(attempts).toBe(1);
        expect(store.get(activeImuDepartureAtom)).toBeNull();
        return;
      }
      if (input) {
        expect(input.wakeAfterMs()).toBe(0);
        act(() =>
          input.accept({
            timeMs: 1100,
            decision: null,
            gap: false,
            reset: false,
          })
        );
      } else if (scenario === 'quiet') {
        const leg = store.get(recordedGuidanceLegAtom);
        expect(leg).toBeDefined();
        expect(leg?.hasPendingDeparture?.()).toBe(true);
        act(() => leg?.retryDeparture?.(1000));
        expect(attempts).toBe(1);
        act(() => leg?.retryDeparture?.(1100));
        expect(leg?.hasPendingDeparture?.()).toBe(false);
      } else send('running', 1100);
      expect(attempts).toBe(2);
      expect(
        store.get(activeImuDepartureAtom)?.etaDeparture?.observedAtMs
      ).toBe(at);
      advance(71_899);
      expect(store.get(displayApproachingAtom)).toBe(false);
      advance(1);
      expect(store.get(displayApproachingAtom)).toBe(true);
      expect(attempts).toBe(2);
    }
  );

  it('uses the original ETA deadline when a pending departure resumes', async () => {
    const subscribe = jest
      .spyOn(nativeRideMotion, 'startNativeRide')
      .mockReturnValue({ remove: jest.fn() });
    const { store } = start(true, stops, false);
    await act(async () => {});
    const visit = Date.now() - 10000;
    act(() => store.set(observeStationVisitAtom, origin, visit, 'gps'));
    const initial = subscribe.mock.calls[0][0];
    const resumed = subscribe.mock.calls.at(-1)?.[0];
    if (!resumed) throw new Error('Missing sensor subscription');
    expect(resumed.owner).toBe(initial.owner);
    expect(resumed.originObservedAt).toBe(visit);
    const confirmedAt = {
      observedAtMs: Date.now(),
      clockMs: performance.now(),
    };
    advance(120000);
    act(() =>
      resumed.accept({
        timeMs: 5000,
        confirmedAt,
        gap: false,
        reset: false,
        decision: {
          timeMs: 5000,
          accelerationStartMs: 3900,
          baseline: 'running',
          magnetic: 'running',
          guardedRestart: 'running',
          magneticSd: null,
          stopProbability: null,
          vetoEvidence: false,
        },
      })
    );
    expect(resumed.leg.getDepartureSensorMs?.()).toBe(3900);
    expect(store.get(activeImuDepartureAtom)?.etaDeparture).toMatchObject(
      confirmedAt
    );
    expect(store.get(displayApproachingAtom)).toBe(true);
  });

  it.each(['native', 'recording'] as const)(
    'continues to successive stops without a new fix after a manual correction (%s)',
    async (source) => {
      const subscribe = jest
        .spyOn(nativeRideMotion, 'startNativeRide')
        .mockReturnValue({ remove: jest.fn() });
      const { store, send, fix } = start(true, stops, source === 'recording');
      if (source === 'native') fix(1200, origin, undefined, -120000);
      const correction = {
        station: origin,
        stations: stops,
        location: store.get(locationAtom),
        guidance: {
          timestamp: Date.now(),
          bound: terminus,
          direction: 'INBOUND' as const,
        },
      };
      act(() => store.set(manualStationCorrectionAtom, correction));
      await act(async () => {});
      const publish = (phase: StopTrialPhase, timeMs: number) => {
        if (source === 'recording') return send(phase, timeMs);
        const input = subscribe.mock.calls.at(-1)?.[0];
        if (!input) throw new Error('missing subscription');
        act(() =>
          input.accept({
            timeMs,
            gap: false,
            reset: false,
            decision: {
              timeMs,
              baseline: phase,
              magnetic: phase,
              guardedRestart: phase,
              magneticSd: null,
              stopProbability: null,
              vetoEvidence: false,
            },
          })
        );
      };
      advance(1000);
      publish('running', 1000);
      advance(5000);
      publish('stop', 6000);
      expect(store.get(stationAtom)).toBe(origin);
      advance(4000);
      publish('running', 10000);
      advance(63000);
      publish('stop', 73000);
      expect(store.get(stationAtom)).toBe(target);
      expect(store.get(stationForHeaderAtom)).toBe(target);
      expect(store.get(displayArrivedAtom)).toBe(true);
      await act(async () => {});
      advance(20000);
      publish('running', 93000);
      advance(120000);
      publish('stop', 213000);
      expect(store.get(stationAtom)).toBe(terminus);
      expect(store.get(locationAtom)).toBe(correction.location);
      expect(store.get(manualStationCorrectionAtom)).toBe(correction);
    }
  );

  it('still holds an ambiguous stop after departing from a manually selected station', () => {
    const { store, send } = start();
    act(() =>
      store.set(manualStationCorrectionAtom, {
        station: origin,
        stations: stops,
        location: null,
        guidance: {
          timestamp: Date.now(),
          bound: terminus,
          direction: 'INBOUND',
        },
      })
    );
    advance(1000);
    send('running', 1000);
    advance(180000);
    send('stop', 181000);
    expect(store.get(stationAtom)).toBe(origin);
    expect(store.get(ambiguousImuStopAtom)).toBe(true);
  });

  it('ignores late observations from a recording after a manual selection at the same origin', () => {
    const { store, send } = start();
    const rideKey = store.get(rideKeyAtom);
    act(() =>
      store.set(manualStationCorrectionAtom, {
        station: origin,
        stations: stops,
        location: null,
      })
    );
    act(() =>
      store.set(recordedRidePhaseAtom, {
        phase: 'running',
        timeMs: 1000,
        rideKey,
      })
    );
    expect(store.get(imuEtaTargetAtom)).toBeNull();
    send('running', 1100);
    expect(store.get(imuEtaTargetAtom)).toBe(target);
  });

  it.each(['recording gap', 'manual correction'])(
    'uses the republished departure for the recorded guidance leg after a %s',
    (change) => {
      const { store, send, fix } = start();
      const departure = () =>
        store.get(recordedGuidanceLegAtom)?.getDepartureSensorMs?.();
      expect(departure()).toBeNull();
      send('running', 2000);
      expect(departure()).toBe(2000);
      if (change === 'recording gap') {
        act(() => store.set(recordedRidePhaseAtom, null));
      } else {
        const previousLeg = store.get(recordedGuidanceLegAtom);
        act(() => {
          store.set(manualStationCorrectionAtom, {
            station: target,
            stations: stops,
            location: null,
          });
          store.set(stationAtom, target);
          expect(previousLeg?.getDepartureSensorMs?.()).toBeNull();
        });
        fix(30, target);
      }
      expect(departure()).toBeNull();
      send('running', 36_000);
      expect(departure()).toBe(36_000);
      advance(72_000);
      send('stop', 108_000);
      expect(store.get(stationForHeaderAtom)).toBe(
        change === 'recording gap' ? target : terminus
      );
      expect(store.get(displayArrivedAtom)).toBe(true);
    }
  );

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

  describe('recovering a stop after missed arrivals', () => {
    // A -> B is still on screen. C and D are within the first error circle.
    // Only after restarting does the centre move to D and the circle reach E.
    const begin = (
      reverse = false,
      configure?: (route: Station[], rows: RouteStop[]) => void,
      recording = true
    ) => {
      jest.setSystemTime(new Date('2026-12-08T03:00:00Z'));
      const route = Array.from({ length: 6 }, (_, i) =>
        createStation(i + 1, {
          latitude: 35 + i * 0.01,
          longitude: 139,
          line: { transportType: TransportType.Rail },
        })
      );
      const [a, b, c, d, e, f] = route;
      mockRoute.stops = route.map((s, i) => ({
        stationId: s.id,
        stopsHere: true,
        cumulativeMinutes: [0, 100, 230, 360, 490, 620][i] / 60,
        departureCumulativeMinutes: [0, 130, 260, 390, 520, 650][i] / 60,
      }));
      configure?.(route, mockRoute.stops);
      mockNextByOrigin = new Map(
        route.slice(0, -1).map((_, i) => [i + 1, route[i + 1]])
      );
      const { store, send, fix } = start(true, route, recording);
      if (reverse) {
        mockTravelsInStoredOrder = false;
        act(() => {
          store.set(stationsAtom, route.slice().reverse());
          store.set(selectedDirectionAtom, 'OUTBOUND');
        });
      }
      let timeMs = 1000;
      const trial = new ImuStopTrial();
      const stepBy = (
        seconds: number,
        phase?: StopTrialPhase,
        guardedRestart?: StopTrialPhase,
        observation?: Partial<StopTrialObservation>
      ) => {
        advance(seconds * 1000);
        timeMs += seconds * 1000;
        if (!phase) return;
        if (!guardedRestart) return send(phase, timeMs);
        act(() =>
          store.set(recordedRidePhaseAtom, {
            phase,
            timeMs,
            trial,
            observation: {
              timeMs,
              baseline: guardedRestart,
              magnetic: guardedRestart,
              guardedRestart,
              assistedPhase: phase,
              comparisonChanged: true,
              recoveryStopCandidate:
                phase === 'running' && guardedRestart === 'stop',
              stopProbability: 0.8,
              magneticSd: 1,
              vetoEvidence: false,
              ...observation,
            },
          })
        );
      };
      if (recording) send('running', timeMs);
      const stopFix = () => fix(800, { ...d, latitude: 35.025 });
      const restartFix = () => fix(1200, d);
      return {
        store,
        stepBy,
        fix,
        stopFix,
        restartFix,
        trial,
        a,
        b,
        c,
        d,
        e,
        f,
        route,
      };
    };

    it.each([
      'forward',
      'reverse',
      'first hold',
      'wrong restart',
      'tied restart',
      'outside radius',
      'arrival boundary',
      'no restart fix',
      'short dwell',
      'short run',
      'early',
      'before stop',
      'stale',
      'moving',
      'old target',
      'two platforms',
      'pass',
      'gap',
      'correction',
      'no new fix',
    ])('checks a new position after an unlocated dwell (%s)', (condition) => {
      const { store, stepBy, fix, route, a, c, d, e, f } = begin(
        condition === 'reverse',
        (stations) => {
          if (condition === 'two platforms')
            stations[5].latitude = stations[4].latitude;
          if (condition === 'pass')
            stations[4].stopCondition = StopCondition.Not;
        }
      );
      // The first hold is still unresolved. The next stop has no location
      // during the dwell. The first fix on the run spans several stations.
      if (condition !== 'first hold') {
        stepBy(condition === 'arrival boundary' ? 245 : 230, 'stop');
        stepBy(30, 'running');
        stepBy(100, 'stop');
      } else stepBy(360, 'stop');
      const dwell = condition === 'short dwell' ? 15 : 30;
      stepBy(dwell, 'running');
      stepBy(20);
      if (condition !== 'no restart fix') {
        const restart =
          condition === 'wrong restart'
            ? c
            : condition === 'tied restart'
              ? { ...d, latitude: 35.025 }
              : { ...d, longitude: 139.006 };
        fix(4000, restart);
      }
      // Motion alone briefly reports a stop. The live detector keeps running.
      stepBy(30, 'running', 'stop');
      stepBy(10, 'running', 'running');
      expect(store.get(stationAtom)).toBe(a);
      if (condition === 'gap')
        act(() => store.set(recordedRidePhaseAtom, null));
      if (condition === 'correction')
        act(() =>
          store.set(manualStationCorrectionAtom, {
            station: a,
            stations: route,
            location: store.get(locationAtom),
          })
        );
      const run =
        condition === 'short run' ? 80 : condition === 'early' ? 85 : 100;
      stepBy(run - 60);
      if (condition === 'before stop') fix(1500, e);
      stepBy(0, 'stop');
      expect(store.get(stationAtom)).toBe(a);
      stepBy(12);
      if (condition !== 'before stop' && condition !== 'no new fix')
        fix(
          condition === 'old target' ? 3600 : 1500,
          condition === 'outside radius' ? { ...e, latitude: 35.043 } : e,
          condition === 'moving' ? 8 : undefined,
          condition === 'stale' ? -10001 : 0
        );
      stepBy(0.5, 'stop');
      const accepted = condition === 'forward' || condition === 'reverse';
      expect(store.get(stationAtom)).toBe(accepted ? e : a);
      if (accepted) {
        expect(store.get(stationForHeaderAtom)).toBe(e);
        expect(store.get(currentStationVisitAtom)?.station).toBe(e);
        expect(store.get(lastImuArrivalAtom)?.etaRoute?.targetIndex).toBe(4);
        stepBy(17.5, 'running');
        expect(store.get(imuEtaTargetAtom)).toBe(f);
      }
    });

    it.each([
      { taken: 389_000, delivered: 389_000, recover: false },
      { taken: 389_000, delivered: 391_000, recover: false },
      { taken: 389_000, delivered: 491_000, recover: false },
      { taken: 360_000, delivered: 391_000, recover: false },
      { taken: 390_000, delivered: 391_000, recover: false },
      { taken: 359_999, delivered: 391_000, recover: true },
    ])(
      'checks the dwell by fix time ($taken ms), even when delivered at $delivered ms',
      ({ taken, delivered, recover }) => {
        const { store, stepBy, fix, a, c, d, e } = begin();
        stepBy(230, 'stop');
        stepBy(30, 'running');
        stepBy(100, 'stop');
        // The second stop spans 360–390 s. The fix points to C, not D.
        const deliver = () => fix(500, c, 0, taken - delivered);
        stepBy(29);
        if (delivered === 389_000) deliver();
        stepBy(1, 'running');
        stepBy(1);
        if (delivered === 391_000) deliver();
        stepBy(19);
        fix(1200, d);
        stepBy(80, 'stop');
        stepBy(1);
        if (delivered === 491_000) deliver();
        fix(1500, e);
        stepBy(0.5, 'stop');
        expect(store.get(stationAtom)).toBe(recover ? e : a);
      }
    );

    it.each([
      'watch',
      'batch',
      'one-shot',
      'accuracy',
      'before dwell',
      'boundary before stop',
      'boundary after stop',
      'boundary redelivery',
      'just before stop',
    ])(
      'checks discarded GPS timestamps without replacing the newer location (%s)',
      (source) => {
        const { store, stepBy, a, c, d, e } = begin();
        jest.replaceProperty(appStore, 'store', store);
        resetLocationState();
        resetTrackingLocationDedup();
        const startMs = Date.now();
        const sample = (seconds: number, station: Station, accuracy: number) =>
          ({
            timestamp: startMs + seconds * 1000,
            coords: {
              latitude: station.latitude,
              longitude: station.longitude,
              accuracy,
              speed: 0,
            },
          }) as LocationObject;
        stepBy(230, 'stop');
        stepBy(30, 'running');
        stepBy(100);
        const boundary = sample(360, c, 50_000);
        const reject = (fix: LocationObject) =>
          act(() => {
            expect(handleTrackingLocation(fix)).toBe('rejectedByAccuracy');
          });
        if (
          source === 'boundary before stop' ||
          source === 'boundary redelivery'
        )
          reject(boundary);
        if (source === 'just before stop') reject(sample(359.999, c, 50_000));
        stepBy(0, 'stop');
        if (source === 'boundary after stop') reject(boundary);
        stepBy(1);
        if (source === 'boundary redelivery')
          act(() => {
            expect(handleTrackingLocation(boundary)).toBe(
              'rejectedAsDuplicate'
            );
          });
        stepBy(28);
        if (source === 'accuracy') reject(sample(389, c, 50_000));
        stepBy(1, 'running');
        stepBy(20);
        const restart = sample(410, d, 1200);
        act(() => {
          expect(handleTrackingLocation(restart)).toBe('accepted');
        });
        const accepted = store.get(locationAtom);
        expect(accepted?.timestamp).toBe(restart.timestamp);
        stepBy(80, 'stop');
        stepBy(1);
        const late = sample(source === 'before dwell' ? 359 : 389, c, 500);
        act(() => {
          if (source === 'batch') handleLocationTaskBatch([late, restart]);
          else if (source === 'one-shot') setOneShotLocation(late);
          else if (source === 'watch' || source === 'before dwell')
            expect(handleTrackingLocation(late)).toBe('rejectedAsDuplicate');
        });
        expect(store.get(locationAtom)).toBe(accepted);
        act(() => {
          expect(handleTrackingLocation(sample(491, e, 1500))).toBe('accepted');
        });
        stepBy(0.5, 'stop');
        const recover =
          source === 'before dwell' || source === 'just before stop';
        expect(store.get(stationAtom)).toBe(recover ? e : a);
      }
    );

    const pressureOnly = {
      pressureReleaseConfirmed: true,
      tunnelStop: 'pressureOnly',
      stopProbability: null,
    } as const;
    const rebound = {
      pressureReleaseConfirmed: true,
      tunnelStop: 'scoredRebound',
    } as const;

    it.each([false, true])(
      'uses a missed motion stop and its restart on the next live stop (reverse: %s)',
      (reverse) => {
        const { store, stepBy, a, c, d } = begin(reverse);
        stepBy(90, 'running', 'stop');
        stepBy(30, 'running', 'running');
        expect(store.get(stationAtom)).toBe(a);
        expect(store.get(displayArrivedAtom)).toBe(false);
        stepBy(105, 'stop', 'running', pressureOnly);
        expect(store.get(locationAtom)).toBeNull();
        expect(store.get(stationAtom)).toBe(c);
        expect(store.get(stationForHeaderAtom)).toBe(c);
        expect(store.get(lastImuArrivalAtom)?.etaRoute?.targetIndex).toBe(2);
        expect(store.get(currentStationVisitAtom)).toMatchObject({
          station: c,
          source: 'imu',
        });
        expect(store.get(ambiguousImuStopAtom)).toBe(false);
        stepBy(30, 'running');
        expect(store.get(imuEtaTargetAtom)).toBe(d);
        stepBy(100, 'stop', 'stop');
        expect(store.get(stationAtom)).toBe(d);
      }
    );

    it.each([0.1, 4, 16])(
      'uses the live stop after motion leads by %s seconds',
      (lead) => {
        const { store, stepBy, a, c } = begin();
        stepBy(100, 'running', 'stop');
        stepBy(30, 'running', 'running');
        stepBy(100 - lead, 'running', 'stop');
        expect(store.get(stationAtom)).toBe(a);
        stepBy(lead, 'stop', 'stop', rebound);
        expect(store.get(stationAtom)).toBe(c);
        expect(store.get(stationForHeaderAtom)).toBe(c);
      }
    );

    it.each([
      'sustained',
      'braking',
      'fix',
      'restart',
      'motion restart',
      'correction',
      'gap',
    ])(
      'keeps a second missed visit only while confirming the same noisy dwell (%s)',
      (reason) => {
        const { store, stepBy, c, e, fix, route } = begin();
        stepBy(100, 'running', 'stop');
        stepBy(30, 'running', 'running');
        stepBy(100, 'stop', 'stop');
        expect(store.get(stationAtom)).toBe(c);
        stepBy(30, 'running', 'running');
        stepBy(100, 'running', 'stop');
        stepBy(30, 'running', 'running');
        const noisy = { magneticSd: 8 };
        // At +110 s the live stop fits. Using +118 s at confirmation would not.
        stepBy(110, 'stop', 'stop', noisy);
        expect(store.get(stationAtom)).toBe(c);
        if (reason === 'fix') fix(20, c);
        if (reason === 'restart') stepBy(1, 'running', 'running');
        if (reason === 'motion restart') stepBy(1, 'stop', 'running', noisy);
        if (reason === 'gap') act(() => store.set(recordedRidePhaseAtom, null));
        if (reason === 'correction')
          act(() =>
            store.set(manualStationCorrectionAtom, {
              station: c,
              stations: route,
              location: null,
            })
          );
        stepBy(reason === 'braking' ? 2 : 8, 'stop', 'stop', {
          ...noisy,
          brakeReleaseConfirmed: reason === 'braking',
        });
        if (reason === 'sustained' || reason === 'braking') {
          expect(store.get(stationAtom)).toBe(e);
          expect(store.get(lastImuArrivalAtom)?.etaRoute?.targetIndex).toBe(4);
        } else {
          stepBy(11, 'stop', 'stop');
          expect(store.get(stationAtom)).not.toBe(e);
        }
      }
    );

    it.each([
      [121000, 32, true],
      [108000, 20, false],
      [101000, 20, false],
      [121001, 20, false],
    ] as const)(
      'separates dwell and travel at the motion onset (%s ms) before delayed confirmation',
      (guardedRestartStartMs, confirmed, recover) => {
        const { store, stepBy, a, c } = begin(false, (_, rows) => {
          rows[1].departureCumulativeMinutes = 120 / 60;
          rows[2].cumulativeMinutes = 220 / 60;
        });
        stepBy(100, 'running', 'stop');
        stepBy(confirmed, 'running', 'running', { guardedRestartStartMs });
        stepBy(120 - confirmed, 'stop', 'stop');
        expect(store.get(stationAtom)).toBe(recover ? c : a);
      }
    );

    it.each([false, true])(
      'does not let an expired target fix bypass noise confirmation at restart (confirmed: %s)',
      (confirmed) => {
        const { store, stepBy, c, d, fix } = begin();
        stepBy(100, 'running', 'stop');
        stepBy(30, 'running', 'running');
        stepBy(100, 'stop', 'stop');
        expect(store.get(stationAtom)).toBe(c);
        stepBy(30, 'running', 'running');
        stepBy(100);
        fix(50, d, 0, -10_001);
        stepBy(0, 'stop', 'stop', { magneticSd: 8 });
        expect(store.get(stationAtom)).toBe(c);
        if (confirmed) stepBy(8, 'stop', 'stop', { magneticSd: 8 });
        stepBy(1, 'running', 'running');
        expect(store.get(stationAtom)).toBe(confirmed ? d : c);
        if (!confirmed) expect(store.get(imuEtaTargetAtom)).toBe(d);
      }
    );

    it.each([false, true])(
      'recognizes a held motion-first dwell on live confirmation (pressure only: %s)',
      (weak) => {
        const { store, stepBy, a, d } = begin(false, (_, rows) => {
          rows[3].cumulativeMinutes = 400 / 60;
          rows[3].departureCumulativeMinutes = 430 / 60;
        });
        stepBy(229, 'running', 'stop');
        stepBy(1, 'stop', 'stop', weak ? pressureOnly : rebound);
        expect(store.get(ambiguousImuStopAtom)).toBe(true);
        stepBy(31, 'running', 'running', { accelerationStartMs: 261000 });
        stepBy(139, 'stop', 'stop');
        expect(store.get(stationAtom)).toBe(weak ? a : d);
      }
    );

    it.each([
      'dwell',
      'run',
      'between stations',
      'passing the target',
      'next stop',
      'stale',
      'future',
    ])(
      'keeps the motion history when GPS cannot locate a station (%s)',
      (sample) => {
        const { store, stepBy, a, b, c, d, fix } = begin();
        stepBy(100, 'running', 'stop');
        if (sample === 'dwell') fix(1200, b);
        if (sample === 'stale') fix(20, b, 0, -10_001);
        if (sample === 'future') fix(20, b, 0, 1);
        stepBy(30, 'running', 'running');
        if (sample === 'run') fix(1200, b);
        if (sample === 'passing the target')
          fix(10, { ...b, latitude: 35.011 }, 11);
        if (sample === 'between stations') fix(15, { ...b, latitude: 35.015 });
        stepBy(100);
        if (sample === 'next stop') fix(1200, b);
        expect(store.get(stationAtom)).toBe(a);
        stepBy(0, 'stop', 'stop');
        expect(store.get(stationForHeaderAtom)).toBe(c);
        expect(store.get(currentStationVisitAtom)).toMatchObject({
          station: c,
          source: 'imu',
        });
        stepBy(30, 'running');
        expect(store.get(imuEtaTargetAtom)).toBe(d);
      }
    );

    it.each([20, 300])(
      'does not revive motion history after GPS identified B (accuracy %s m)',
      (accuracy) => {
        const { store, stepBy, a, b, fix } = begin();
        stepBy(100, 'running', 'stop');
        stepBy(30, 'running', 'running');
        fix(accuracy, b);
        stepBy(1);
        fix(1200, b);
        stepBy(99, 'stop', 'stop');
        expect(store.get(stationAtom)).toBe(a);
        expect(store.get(ambiguousImuStopAtom)).toBe(true);
      }
    );

    it.each([10_000, 10_001])(
      'checks a station fix present at the first stop (age %s ms)',
      (age) => {
        const { store, stepBy, a, b, c, fix } = begin();
        stepBy(100 - age / 1000);
        fix(15, b);
        stepBy(age / 1000, 'running', 'stop');
        stepBy(30, 'running', 'running');
        fix(1200, b);
        stepBy(100, 'stop', 'stop');
        expect(store.get(stationAtom)).toBe(age === 10_000 ? a : c);
      }
    );

    it('retires the motion run when the timetable resolves a two-stop fix', () => {
      const { store, stepBy, a, b, c, fix } = begin();
      stepBy(100, 'running', 'stop');
      stepBy(30, 'running', 'running');
      stepBy(100);
      fix(1200, { ...c, latitude: 35.019 });
      expect(store.get(gpsRecoveryStationAtom)).toBe(c);
      stepBy(1);
      fix(1200, b);
      stepBy(0, 'stop', 'stop');
      expect(store.get(stationAtom)).toBe(a);
    });

    it('keeps both the noise guard and the frozen run during a broad fix', () => {
      const { store, stepBy, c, d, e, fix } = begin();
      stepBy(100, 'running', 'stop');
      stepBy(30, 'running', 'running');
      stepBy(100, 'stop', 'stop');
      expect(store.get(stationAtom)).toBe(c);
      stepBy(30, 'running', 'running');
      stepBy(100, 'running', 'stop');
      stepBy(30, 'running', 'running');
      const noisy = { magneticSd: 8 };
      stepBy(110, 'stop', 'stop', noisy);
      fix(1200, d);
      stepBy(7, 'stop', 'stop', noisy);
      expect(store.get(stationAtom)).toBe(c);
      stepBy(1, 'stop', 'stop', noisy);
      expect(store.get(stationAtom)).toBe(e);
    });

    it.each([
      ['moving', 8, -3000, false],
      ['at speed limit', 1.5, -3000, true],
      ['stopped', 0, -3000, true],
      ['still fresh', 0, -1000, true],
      ['expired at stop', 8, -10_001, true],
      ['at age limit', 8, -10_000, false],
      ['same timestamp', 8, -3000, false],
      ['updated during wait', 8, -3000, true],
      ['moving during wait', 0, -3000, false],
    ] as const)(
      'remembers speed across noise confirmation without consuming the first arrival (%s)',
      (mode, speed, offset, recover) => {
        const { store, stepBy, c, d, e, fix } = begin();
        stepBy(100, 'running', 'stop');
        stepBy(30, 'running', 'running');
        stepBy(100, 'stop', 'stop');
        expect(store.get(stationAtom)).toBe(c);
        stepBy(30, 'running', 'running');
        stepBy(100, 'running', 'stop');
        stepBy(30, 'running', 'running');
        stepBy(110);
        fix(1200, d, speed, offset);
        const noisy = { magneticSd: 8 };
        stepBy(0, 'stop', 'stop', noisy);
        expect(store.get(stationAtom)).toBe(c);
        if (mode === 'same timestamp') fix(1200, d, 0, offset);
        if (mode === 'updated during wait') fix(1200, d, 0);
        if (mode === 'moving during wait') fix(1200, d, 8, -2500);
        stepBy(8, 'stop', 'stop', noisy);
        expect(store.get(stationAtom)).toBe(recover ? e : c);
        if (recover) return;
        stepBy(1, 'stop', 'stop', noisy);
        expect(store.get(stationAtom)).toBe(c);
        fix(1200, d, 0);
        stepBy(1, 'stop', 'stop', noisy);
        expect(store.get(stationForHeaderAtom)).toBe(e);
        expect(store.get(lastImuArrivalAtom)?.etaRoute?.targetIndex).toBe(4);
      }
    );

    it('keeps a confirmed held stop if its fixes cannot resolve the pair', () => {
      const { store, stepBy, b, d, fix } = begin(false, (_, rows) => {
        rows[3].cumulativeMinutes = 400 / 60;
        rows[3].departureCumulativeMinutes = 430 / 60;
      });
      stepBy(230, 'stop', 'stop');
      expect(store.get(ambiguousImuStopAtom)).toBe(true);
      stepBy(1);
      fix(1200, b);
      stepBy(30, 'running', 'running', { accelerationStartMs: 261000 });
      fix(1200, b);
      stepBy(139, 'stop', 'stop');
      expect(store.get(stationAtom)).toBe(d);
    });

    it.each(['updated', 'expired', 'identified', 'between stations'])(
      'honors a conflicting fix at the stop without extending travel (%s)',
      (mode) => {
        const { store, stepBy, a, b, c, fix } = begin();
        stepBy(100, 'running', 'stop');
        stepBy(30, 'running', 'running');
        stepBy(110);
        if (mode === 'between stations') fix(10, { ...b, latitude: 35.015 });
        else fix(1200, b, 8);
        stepBy(0, 'stop', 'stop');
        expect(store.get(stationAtom)).toBe(a);
        stepBy(11);
        if (mode === 'updated') fix(1200, b, 0);
        if (mode === 'identified') fix(10, c, 0);
        stepBy(0, 'stop', 'stop');
        expect(store.get(stationAtom)).toBe(
          mode === 'updated' || mode === 'between stations' ? c : a
        );
      }
    );

    it('keeps the motion history when a precise fix covers two stops', () => {
      const { store, stepBy, b, c, fix } = begin(false, (stations) => {
        stations[2].latitude = 35.011;
      });
      stepBy(100, 'running', 'stop');
      stepBy(30, 'running', 'running');
      fix(150, b);
      stepBy(100, 'stop', 'stop');
      expect(store.get(stationAtom)).toBe(c);
    });

    it.each(['expired', 'discarded', 'during dwell', 'after restart'])(
      'checks for accepted positions during the motion history (%s)',
      (sample) => {
        const { store, stepBy, a, c, fix } = begin();
        if (sample === 'expired') fix(10, a);
        stepBy(100, 'running', 'stop');
        if (sample === 'discarded') {
          jest.replaceProperty(appStore, 'store', store);
          resetLocationState();
          resetTrackingLocationDedup();
          act(() => {
            expect(
              handleTrackingLocation({
                timestamp: Date.now(),
                coords: {
                  latitude: a.latitude,
                  longitude: a.longitude,
                  accuracy: 50_000,
                  speed: 0,
                },
              } as LocationObject)
            ).toBe('rejectedByAccuracy');
          });
          expect(store.get(locationAtom)).toBeNull();
        }
        if (sample === 'during dwell') fix(50, a);
        stepBy(30, 'running', 'running');
        if (sample === 'after restart') fix(50, a);
        stepBy(100, 'stop', 'stop');
        expect(store.get(stationAtom)).toBe(
          sample === 'expired' || sample === 'discarded' ? c : a
        );
      }
    );

    it.each(['sustained', 'restart', 'quiet', 'braking', 'position'])(
      'checks a noisy stop after motion recovery (%s)',
      (source) => {
        const { store, stepBy, c, d, fix } = begin();
        stepBy(100, 'running', 'stop');
        stepBy(30, 'running', 'running');
        stepBy(100, 'stop', 'stop');
        expect(store.get(stationAtom)).toBe(c);
        stepBy(30, 'running');
        if (source === 'position') fix(10, d);
        const noisy = { magneticSd: 8 };
        stepBy(100, 'stop', 'stop', noisy);
        if (source === 'position') {
          expect(store.get(stationAtom)).toBe(d);
          return;
        }
        expect(store.get(stationAtom)).toBe(c);
        stepBy(7, 'stop', 'stop', { magneticSd: null });
        expect(store.get(stationAtom)).toBe(c);
        stepBy(0.999, 'stop', 'stop', noisy);
        expect(store.get(stationAtom)).toBe(c);
        if (source === 'restart') {
          stepBy(0.001, 'running', 'running');
          expect(store.get(stationAtom)).toBe(c);
          return;
        }
        stepBy(
          source === 'sustained' ? 0.001 : 0.0005,
          'stop',
          'stop',
          source === 'quiet'
            ? { magneticSd: 1 }
            : { ...noisy, brakeReleaseConfirmed: source === 'braking' }
        );
        expect(store.get(stationAtom)).toBe(d);
      }
    );

    it('matches the next served visit across a pass without changing the route', () => {
      const { store, stepBy, d } = begin(false, (stations, rows) => {
        stations[2].stopCondition = StopCondition.Not;
        rows[2].stopsHere = false;
      });
      stepBy(100, 'running', 'stop');
      stepBy(30, 'running', 'running');
      stepBy(230, 'stop', 'stop');
      expect(store.get(stationAtom)).toBe(d);
      expect(store.get(lastImuArrivalAtom)?.etaRoute?.targetIndex).toBe(3);
    });

    it.each([
      ['no candidate', 30, 100],
      ['no restart', 30, 100],
      ['short dwell', 15, 110],
      ['long dwell', 45, 90],
      ['short run', 40, 85],
      ['late', 40, 105],
      ['intervening stop', 30, 79],
      ['gap', 30, 100],
      ['correction', 30, 100],
      ['missing time', 30, 100],
      ['unknown service', 30, 100],
      ['duplicate visit', 30, 100],
    ] as const)(
      'does not infer a missed visit from incomplete history: %s',
      (reason, dwell, run) => {
        const { store, stepBy, a, b, route } = begin(
          false,
          (stations, rows) => {
            if (reason === 'missing time')
              rows[1].departureCumulativeMinutes = null;
            if (reason === 'unknown service') rows[2].stopsHere = null;
            if (reason === 'duplicate visit')
              rows[4].stationId = stations[2].id;
          }
        );
        stepBy(100, 'running', 'stop', {
          recoveryStopCandidate: reason !== 'no candidate',
        });
        if (reason === 'gap') act(() => store.set(recordedRidePhaseAtom, null));
        if (reason === 'correction')
          act(() =>
            store.set(manualStationCorrectionAtom, {
              station: a,
              stations: route,
              location: null,
            })
          );
        if (reason !== 'no restart') stepBy(dwell, 'running', 'running');
        else stepBy(dwell);
        if (reason === 'intervening stop') {
          stepBy(20, 'running', 'stop', { recoveryStopCandidate: false });
          stepBy(1, 'running', 'running');
        }
        stepBy(run, 'stop', 'stop');
        stepBy(15, 'stop', 'stop');
        // A reset starts a new leg. Its first ordinary arrival is B, never C.
        expect(store.get(stationAtom)).toBe(reason === 'gap' ? b : a);
      }
    );

    it.each([true, false])(
      'only recovers a held pair if the run distinguishes it from a delayed train (distinct: %s)',
      (distinct) => {
        const { store, stepBy, a, d } = begin(false, (_, rows) => {
          rows[3].cumulativeMinutes = (distinct ? 400 : 360) / 60;
          rows[3].departureCumulativeMinutes = (distinct ? 430 : 390) / 60;
        });
        stepBy(230, 'stop', 'stop');
        expect(store.get(ambiguousImuStopAtom)).toBe(true);
        stepBy(31, 'running', 'running', { accelerationStartMs: 261000 });
        stepBy(distinct ? 139 : 99, 'stop', 'stop');
        expect(store.get(stationAtom)).toBe(distinct ? d : a);
      }
    );

    it.each([false, true])(
      'rechecks only B after an unlocated pressure stop and a new braking event (reverse: %s)',
      (reverse) => {
        const { store, stepBy, a, b, c } = begin(reverse);
        // B is due at 100 s, C at 230 s. The first stop cannot locate us.
        stepBy(180, 'stop', 'running', pressureOnly);
        expect(store.get(ambiguousImuStopAtom)).toBe(true);
        expect(store.get(stationAtom)).toBe(a);
        stepBy(10, 'stop', 'running');
        // A delayed restart confirmation must not shorten the measured run.
        stepBy(36, 'running', 'running', { vibrationStartMs: 211000 });
        expect(store.get(displayArrivedAtom)).toBe(false);
        stepBy(84, 'stop', 'running', rebound);
        expect(store.get(locationAtom)).toBeNull();
        expect(store.get(stationForHeaderAtom)).toBe(b);
        expect(store.get(displayArrivedAtom)).toBe(true);
        expect(store.get(ambiguousImuStopAtom)).toBe(false);
        expect(store.get(currentStationVisitAtom)).toMatchObject({
          station: b,
          timestamp: Date.now(),
          source: 'imu',
        });
        expect(store.get(lastImuArrivalAtom)?.etaRoute?.targetIndex).toBe(1);
        stepBy(30, 'running');
        expect(store.get(imuEtaTargetAtom)).toBe(c);
        stepBy(100, 'stop');
        expect(store.get(stationForHeaderAtom)).toBe(c);
      }
    );

    it.each([
      'motion confirmed the first stop',
      'motion stopped during the hold',
      'following station already due',
      'missing restart onset',
      'missing dwell',
      'long dwell',
      'short run',
      'long run',
      'position before hold',
      'position after restart',
      'gap',
      'correction',
      'no rebound',
      'intervening stop',
    ])('keeps the original hold without independent evidence: %s', (reason) => {
      const { store, stepBy, a, fix, route } = begin(false, (_, rows) => {
        if (reason === 'missing dwell')
          rows[1].departureCumulativeMinutes = null;
      });
      if (reason === 'position before hold') fix(1000);
      const held = reason === 'following station already due' ? 230 : 180;
      stepBy(
        held,
        'stop',
        'running',
        reason === 'motion confirmed the first stop' ? rebound : pressureOnly
      );
      expect(store.get(ambiguousImuStopAtom)).toBe(true);
      const motionDelay = reason === 'motion stopped during the hold' ? 1 : 0;
      if (motionDelay) stepBy(motionDelay, 'stop', 'stop');
      // The tolerance is strictly less than half the shorter interval (15 s).
      const dwell = reason === 'long dwell' ? 45 : 30;
      stepBy(
        dwell + 2 - motionDelay,
        'running',
        'running',
        reason === 'missing restart onset'
          ? {}
          : {
              vibrationStartMs: (1 + held + dwell) * 1000,
            }
      );
      if (reason === 'position after restart') {
        fix(1000);
        act(() => store.set(locationAtom, null));
      }
      if (reason === 'gap') act(() => store.set(recordedRidePhaseAtom, null));
      if (reason === 'correction')
        act(() =>
          store.set(manualStationCorrectionAtom, {
            station: a,
            stations: route,
            location: null,
          })
        );
      if (reason === 'intervening stop') {
        stepBy(20, 'stop', 'running', pressureOnly);
        stepBy(32, 'running', 'running', { vibrationStartMs: 263000 });
      }
      const run =
        reason === 'short run' ? 85 : reason === 'long run' ? 115 : 100;
      stepBy(
        run - 2,
        'stop',
        'running',
        reason === 'no rebound' ? pressureOnly : rebound
      );
      stepBy(15, 'stop', 'running', rebound);
      expect(store.get(stationAtom)).toBe(a);
      expect(store.get(lastImuArrivalAtom)).toBeNull();
    });

    it('does not count a previous motion stop after a pressure-only restart', () => {
      const { store, stepBy, stopFix, restartFix, e } = begin();
      stepBy(5, 'stop', 'stop');
      stepBy(4, 'running', 'stop', { recoveryStopCandidate: false });
      stepBy(1, 'running', 'stop', {
        recoveryStopCandidate: false,
        comparisonChanged: false,
      });
      stepBy(350, 'stop', 'stop');
      stepBy(10);
      stopFix();
      stepBy(20, 'running');
      stepBy(10);
      restartFix();
      stepBy(90, 'stop');
      expect(store.get(stationAtom)).toBe(e);
    });

    it('keeps the new motion stop while waiting for pressure to confirm it', () => {
      const { store, stepBy, stopFix, restartFix, e } = begin();
      stepBy(360, 'running', 'stop', { recoveryStopCandidate: false });
      stepBy(10);
      stopFix();
      stepBy(10, 'stop', 'stop');
      stepBy(10, 'running', 'running');
      stepBy(10);
      restartFix();
      stepBy(90, 'stop');
      expect(store.get(stationAtom)).toBe(e);
    });

    it.each([
      'live',
      'comparison',
      'motion resumed',
      'early',
      'stale',
      'gap',
      'restart',
      'correction',
    ])(
      'retries the same stop with its original elapsed time (%s)',
      (condition) => {
        const { store, stepBy, stopFix, restartFix, fix, route, a, d, e } =
          begin();
        stepBy(360, 'stop');
        stepBy(10);
        stopFix();
        stepBy(20, 'running');
        stepBy(10);
        restartFix();
        stepBy(condition === 'early' ? 75 : 90);
        act(() =>
          store.set(locationAtom, {
            timestamp: Date.now(),
            coords: {
              latitude: d.latitude,
              longitude: d.longitude,
              accuracy: 1200,
              speed: 8,
            },
          } as LocationObject)
        );
        if (condition === 'comparison' || condition === 'motion resumed')
          stepBy(0, 'running', 'stop');
        else stepBy(0, 'stop');
        expect(store.get(stationAtom)).toBe(a);
        expect(getImuDecisionDiagnostics().recent.at(-1)?.holdReason).toBe(
          'moving'
        );
        if (condition === 'gap')
          act(() => store.set(recordedRidePhaseAtom, null));
        if (condition === 'restart') stepBy(1, 'running');
        if (condition === 'motion resumed') stepBy(1, 'running', 'running');
        if (condition === 'correction')
          act(() =>
            store.set(manualStationCorrectionAtom, {
              station: a,
              stations: route,
              location: store.get(locationAtom),
            })
          );
        // The original stop was either exactly on time or 15 s too early.
        // Waiting for a new fix cannot move it into or out of the window.
        stepBy(condition === 'early' ? 15 : 17);
        fix(1200, e);
        stepBy(condition === 'stale' ? 11 : 0, 'stop');
        const applied = condition === 'live' || condition === 'comparison';
        expect(store.get(stationAtom)).toBe(applied ? e : a);
        if (condition === 'correction') {
          expect(store.get(activeImuDepartureAtom)).toBeNull();
          expect(store.get(stationForHeaderAtom)).not.toBe(e);
        } else expect(store.get(displayArrivedAtom)).toBe(applied);
      }
    );

    it.each([
      'new fix',
      'second fix',
      'early stop',
      'motion resumed',
      'opposite transitions',
      'gap',
      'no recent motion',
      'sensor stopped',
      'correction',
      'direction',
      'stale fix',
      'future fix',
      'old fix',
      'not a candidate',
    ])('rechecks a held comparison on the fix alone (%s)', (condition) => {
      const { store, trial, stepBy, stopFix, restartFix, fix, route, a, d, e } =
        begin();
      const synced = jest.spyOn(trial, 'syncStopped');
      stepBy(360, 'stop');
      stepBy(10);
      stopFix();
      stepBy(20, 'running');
      stepBy(10);
      restartFix();
      const early = condition === 'early stop';
      stepBy(early ? 75 : 90);
      fix(1200, d, 8);
      stepBy(0, 'running', 'stop', {
        recoveryStopCandidate: condition !== 'not a candidate',
      });
      expect(store.get(stationAtom)).toBe(a);
      if (condition !== 'not a candidate')
        expect(getImuDecisionDiagnostics().recent.at(-1)?.holdReason).toBe(
          'moving'
        );
      // The recorder continues feeding motion but publishes no further
      // decision while pressure says running and motion says stopped.
      const clock = jest.spyOn(trial, 'lastMotionTimeMs', 'get');
      if (condition === 'gap')
        act(() => store.set(recordedRidePhaseAtom, null));
      if (condition === 'motion resumed') stepBy(1, 'running', 'running');
      if (condition === 'opposite transitions') stepBy(1, 'stop', 'running');
      if (condition === 'correction')
        act(() =>
          store.set(manualStationCorrectionAtom, {
            station: a,
            stations: route,
            location: store.get(locationAtom),
          })
        );
      if (condition === 'direction')
        act(() => store.set(selectedDirectionAtom, 'OUTBOUND'));
      if (condition === 'second fix') {
        stepBy(2);
        clock.mockReturnValue(493_000);
        fix(1200, d, 8);
        expect(store.get(stationAtom)).toBe(a);
      }
      const delay = condition === 'old fix' ? 5 : early ? 15 : 17;
      stepBy(delay - (condition === 'second fix' ? 2 : 0));
      const sensorMs = (early ? 476_000 : 491_000) + delay * 1000;
      if (condition === 'no recent motion')
        clock.mockReturnValue(sensorMs - 501);
      else if (condition === 'sensor stopped') clock.mockReturnValue(null);
      else clock.mockReturnValue(sensorMs);
      if (condition === 'stale fix') fix(1200, e, 0, -10_001);
      else if (condition === 'future fix') fix(1200, e, 0, 1);
      else if (condition === 'old fix') fix(1200, e, 0, -5000);
      else fix(1200, e, 0);
      if (condition === 'opposite transitions') stepBy(1, 'stop', 'running');
      const accepted = condition === 'new fix' || condition === 'second fix';
      expect(store.get(stationAtom)).toBe(accepted ? e : a);
      expect(synced).toHaveBeenCalledTimes(accepted ? 1 : 0);
      if (accepted) {
        expect(synced).toHaveBeenCalledWith(508_000);
        expect(store.get(stationForHeaderAtom)).toBe(e);
        expect(store.get(displayArrivedAtom)).toBe(true);
        expect(store.get(currentStationVisitAtom)).toMatchObject({
          station: e,
          timestamp: Date.now(),
          source: 'imu',
        });
        stepBy(1);
        fix(1200, e);
        expect(synced).toHaveBeenCalledTimes(1);
      }
    });

    it('rechecks the station after recovery with the same motion stop', () => {
      const { store, trial, stepBy, stopFix, restartFix, fix, e, f } = begin();
      stepBy(360, 'stop');
      stepBy(10);
      stopFix();
      stepBy(20, 'running');
      stepBy(10);
      restartFix();
      stepBy(90, 'running', 'stop');
      expect(store.get(stationAtom)).toBe(e);
      stepBy(30, 'running');
      stepBy(100);
      fix(800, { ...f, latitude: 35.045 }, 8);
      stepBy(0, 'running', 'stop');
      expect(store.get(stationAtom)).toBe(e);
      stepBy(17);
      jest.spyOn(trial, 'lastMotionTimeMs', 'get').mockReturnValue(638_000);
      fix(800, { ...f, latitude: 35.045 });
      expect(store.get(stationAtom)).toBe(f);
    });

    it.each([
      'before departure',
      'missing',
      'too old',
      'future timestamp',
      'unrelated',
      'another bad fix',
      'wrong final fix',
      'early',
      'already restarted',
      'new direction',
    ])('waits for a fix at the stop after recovery (%s)', (condition) => {
      const { store, trial, stepBy, stopFix, restartFix, fix, a, e, f } =
        begin();
      stepBy(360, 'stop');
      stepBy(10);
      stopFix();
      stepBy(20, 'running');
      stepBy(10);
      restartFix();
      stepBy(90, 'running', 'stop');
      expect(store.get(stationAtom)).toBe(e);
      stepBy(30, 'running');
      const pair = { ...f, latitude: 35.045 };
      const early = condition === 'early';
      stepBy(early ? 83 : 100);
      if (condition === 'missing') act(() => store.set(locationAtom, null));
      if (condition === 'too old') fix(800, pair, 0, -10_001);
      if (condition === 'future timestamp') fix(800, pair, 0, 60_000);
      if (condition === 'unrelated') fix(800, a, 0);
      stepBy(0, 'running', 'stop');
      expect(store.get(stationAtom)).toBe(e);
      const motion = jest.spyOn(trial, 'lastMotionTimeMs', 'get');
      if (condition === 'another bad fix') {
        stepBy(1);
        motion.mockReturnValue(622_000);
        fix(800, a, 0);
      }
      if (condition === 'already restarted') stepBy(1, 'running', 'running');
      if (condition === 'new direction')
        act(() => store.set(selectedDirectionAtom, 'OUTBOUND'));
      stepBy(
        condition === 'another bad fix' || condition === 'already restarted'
          ? 16
          : 17
      );
      motion.mockReturnValue(early ? 621_000 : 638_000);
      fix(800, condition === 'wrong final fix' ? a : pair, 0);
      const allowed = [
        'before departure',
        'missing',
        'too old',
        'future timestamp',
        'unrelated',
        'another bad fix',
      ].includes(condition);
      expect(store.get(stationAtom)).toBe(allowed ? f : e);
      if (allowed) expect(store.get(stationForHeaderAtom)).toBe(f);
    });

    it.each([
      { initial: null, offset: -300, accepted: true },
      { initial: null, offset: -200, accepted: true },
      { initial: null, offset: -10_000, accepted: true },
      { initial: null, offset: -10_001, accepted: false },
      { initial: null, offset: 1, accepted: false },
      { initial: -101, offset: -300, accepted: true },
      { initial: -100, offset: -300, accepted: false },
      { initial: -99, offset: -300, accepted: false },
    ])(
      'rechecks a delayed position at the following stop (first $initial, offset $offset ms)',
      ({ initial, offset, accepted }) => {
        const { store, trial, stepBy, stopFix, restartFix, fix, e, f } =
          begin();
        stepBy(360, 'stop');
        stepBy(10);
        stopFix();
        stepBy(20, 'running');
        stepBy(10);
        restartFix();
        stepBy(90, 'running', 'stop');
        expect(store.get(stationAtom)).toBe(e);
        stepBy(30, 'running');
        stepBy(100);
        const pair = { ...f, latitude: 35.045 };
        if (initial == null) act(() => store.set(locationAtom, null));
        else fix(800, pair, 8, initial);
        stepBy(0, 'running', 'stop');
        expect(store.get(stationAtom)).toBe(e);
        stepBy(0.2);
        jest.spyOn(trial, 'lastMotionTimeMs', 'get').mockReturnValue(621_200);
        fix(800, pair, 0, offset);
        expect(store.get(stationAtom)).toBe(accepted ? f : e);
        if (accepted)
          expect(store.get(currentStationVisitAtom)).toMatchObject({
            station: f,
            timestamp: Date.now(),
            source: 'imu',
          });
      }
    );

    it.each([false, true])(
      'uses the last fix actually tried for a delayed comparison (newer: %s)',
      (newer) => {
        const { store, trial, stepBy, stopFix, restartFix, fix, a, d, e } =
          begin();
        stepBy(360, 'stop');
        stepBy(10);
        stopFix();
        stepBy(20, 'running');
        stepBy(10);
        restartFix();
        stepBy(90);
        fix(1200, d, 8, -500);
        stepBy(0, 'running', 'stop');
        stepBy(0.1);
        const motion = jest.spyOn(trial, 'lastMotionTimeMs', 'get');
        motion.mockReturnValue(491_100);
        fix(1200, d, 8, -300);
        expect(store.get(stationAtom)).toBe(a);
        stepBy(0.1);
        motion.mockReturnValue(491_200);
        fix(1200, e, 0, newer ? -300 : -401);
        expect(store.get(stationAtom)).toBe(newer ? e : a);
      }
    );

    it.each([-300, -200, -199])(
      'keeps pre-stop positions out of restart history (offset %s ms)',
      (offset) => {
        const { store, stepBy, fix, restartFix, a, d, e } = begin();
        stepBy(360, 'stop');
        stepBy(0.2);
        fix(800, { ...d, latitude: 35.025 }, 0, offset);
        stepBy(29.8, 'running');
        stepBy(10);
        restartFix();
        stepBy(90, 'stop');
        expect(store.get(stationAtom)).toBe(offset > -200 ? e : a);
      }
    );

    const motionAt = (timeMs: number, x = 0, gravity = 9.81) => ({
      timeMs,
      acceleration: { x, y: 0, z: 0 },
      accelerationIncludingGravity: { x, y: 0, z: gravity },
      rotationDegPerSecond: 0,
    });

    it.each([0, 0.1, 17])(
      'guards the actual motion stop before a short restart (fix delay %s s)',
      (delay) => {
        const { store, trial, stepBy, stopFix, restartFix, fix, d, e } =
          begin();
        stepBy(360, 'stop');
        stepBy(10);
        stopFix();
        stepBy(20, 'running');
        stepBy(10);
        restartFix();
        stepBy(90);
        const observed = 491_000;
        trial.step(motionAt(observed));
        if (delay) fix(1200, d, 8);
        stepBy(0, 'running', 'stop');
        const accepted = observed + delay * 1000;
        if (delay) {
          stepBy(delay);
          for (let t = observed + 100; t <= accepted; t += 100)
            trial.step(motionAt(t));
          fix(1200, e, 0);
        }
        expect(store.get(stationAtom)).toBe(e);
        expect(store.get(currentStationVisitAtom)?.timestamp).toBe(Date.now());
        // Keep the actual classifier for a 1.5 second acceleration pulse.
        const departures = [];
        for (let t = accepted + 100; t <= accepted + 1500; t += 100) {
          const event = trial.step(motionAt(t, 0.8));
          if (event?.guardedRestart === 'running') departures.push(event);
        }
        expect(departures.length).toBe(delay === 17 ? 1 : 0);
      }
    );

    it.each([false, true])(
      'invalidates a held recording comparison when gravity is lost (%s)',
      (invalid) => {
        const { store, trial, stepBy, stopFix, restartFix, fix, a, d, e } =
          begin();
        stepBy(360, 'stop');
        stepBy(10);
        stopFix();
        stepBy(20, 'running');
        stepBy(10);
        restartFix();
        stepBy(90);
        trial.guidanceLeg = store.get(recordedGuidanceLegAtom);
        trial.step(motionAt(491_000));
        fix(1200, d, 8);
        stepBy(0, 'running', 'stop');
        for (let t = 491_100; t <= 491_300; t += 100)
          trial.step(motionAt(t, 0, invalid ? 0 : 9.81));
        trial.step(motionAt(491_400));
        stepBy(0.4);
        fix(1200, e, 0);
        expect(store.get(stationAtom)).toBe(invalid ? a : e);
      }
    );

    it.each([false, true])(
      'rechecks a comparison from live sensor guidance without another phase change (zero gravity %s)',
      async (invalid) => {
        const { store, stopFix, restartFix, fix, a, d, e } = begin(
          false,
          undefined,
          false
        );
        const step = ImuStopTrial.prototype.step;
        jest.spyOn(ImuStopTrial.prototype, 'step').mockImplementation(function (
          this: ImuStopTrial,
          sample
        ) {
          // Keep the real sensor clock even when the model emits no new phase.
          step.call(this, sample);
          const t = sample.timeMs;
          if (![1000, 361_000, 391_000, 491_000].includes(t)) return null;
          const stop = t === 361_000;
          const comparison = t === 491_000;
          return {
            timeMs: t,
            baseline: 'running',
            magnetic: 'running',
            assistedPhase: stop ? 'stop' : 'running',
            guardedRestart: stop || comparison ? 'stop' : 'running',
            recoveryStopCandidate: comparison,
            comparisonChanged: comparison,
            stopProbability: 0.8,
            magneticSd: 1,
            vetoEvidence: false,
          };
        });
        await act(async () => {});
        let t = 500;
        const until = (ms: number) =>
          act(() => {
            while (t < ms) {
              const interval =
                invalid && t >= 491_000 && t < 492_100 ? 100 : 500;
              t += interval;
              jest.advanceTimersByTime(interval);
              const timestamp = t / 1000;
              const gravity = invalid && t > 491_000 && t <= 492_000 ? 0 : 9.81;
              mockListener?.({
                acceleration: { x: 0, y: 0, z: 0, timestamp },
                accelerationIncludingGravity: {
                  x: 0,
                  y: 0,
                  z: gravity,
                  timestamp,
                },
                rotationRate: { alpha: 0, beta: 0, gamma: 0, timestamp },
              } as DeviceMotionMeasurement);
            }
          });
        until(371_000);
        stopFix();
        until(401_000);
        restartFix();
        until(490_500);
        fix(1200, d, 8);
        until(invalid ? 492_100 : 508_000);
        expect(store.get(stationAtom)).toBe(a);
        expect(getImuDecisionDiagnostics().recent.at(-1)).toMatchObject({
          source: 'sensor',
          holdReason: 'moving',
        });
        fix(1200, e, 0);
        expect(store.get(stationAtom)).toBe(invalid ? a : e);
        if (!invalid) expect(store.get(stationForHeaderAtom)).toBe(e);
      }
    );

    it('accepts a comparison stop after an approach update on the same departure', () => {
      const { store, stepBy, stopFix, restartFix, e } = begin();
      // Simulate a suspended ETA timer. GPS supplies the first approach.
      const departureTime = Date.now();
      jest.clearAllTimers();
      jest.setSystemTime(departureTime);
      stepBy(360, 'stop');
      stepBy(10);
      stopFix();
      stepBy(20, 'running');
      stepBy(10);
      restartFix();
      const active = store.get(activeImuDepartureAtom);
      if (!active) throw new Error('Missing departure');
      act(() => store.set(markImuEtaApproachAtom, active));
      expect(store.get(activeImuDepartureAtom)).not.toBe(active);
      stepBy(90, 'running', 'stop');
      expect(store.get(stationAtom)).toBe(e);
    });

    it.each([
      { source: 'accelerationStartMs', delay: 1.2 },
      { source: 'vibrationStartMs', delay: 12.5 },
    ] as const)(
      'separates the fixes received before confirmation of $source',
      ({ source, delay }) => {
        const { store, stepBy, stopFix, restartFix, fix, a, e } = begin();
        stepBy(360, 'stop', 'stop');
        stepBy(1);
        fix(500, a);
        stepBy(19);
        stopFix();
        stepBy(10.5);
        restartFix();
        stepBy(delay - 0.6);
        // The second fix after restart cannot replace the first at D.
        fix(1200, e);
        stepBy(0.1, 'running', 'running', { [source]: 391_000 });
        stepBy(100 - delay, 'stop');
        expect(store.get(stationAtom)).toBe(e);
      }
    );

    it.each([
      { terminal: true, dwell: null, late: 0, recover: true },
      { terminal: true, dwell: 0, late: 0, recover: true },
      { terminal: true, dwell: null, late: 10, recover: false },
      { terminal: false, dwell: null, late: 0, recover: false },
      { terminal: false, dwell: 0, late: 0, recover: false },
    ])(
      'checks the last scheduled arrival (terminal $terminal, dwell $dwell, delay $late)',
      ({ terminal, dwell, late, recover }) => {
        const { store, stepBy, stopFix, restartFix, fix, e, f } = begin(
          false,
          (route, rows) => {
            rows[5].departureCumulativeMinutes =
              dwell == null ? null : (620 + dwell) / 60;
            if (!terminal) {
              route.push(
                createStation(7, {
                  latitude: 35.06,
                  longitude: 139,
                  line: { transportType: TransportType.Rail },
                })
              );
              rows.push({
                stationId: 7,
                stopsHere: true,
                cumulativeMinutes: 750 / 60,
              });
            }
          }
        );
        stepBy(360, 'stop');
        stepBy(10);
        stopFix();
        stepBy(20, 'running');
        stepBy(10);
        restartFix();
        stepBy(90, 'running', 'stop');
        expect(store.get(stationAtom)).toBe(e);
        stepBy(30, 'running');
        stepBy(99 + late);
        fix(800, { ...f, latitude: 35.045 });
        stepBy(1, 'running', 'stop');
        expect(store.get(stationAtom)).toBe(recover ? f : e);
      }
    );

    it.each([false, true])(
      'resumes at E only on the next stop, then departs for F (reverse: %s)',
      (reverse) => {
        const { store, stepBy, fix, stopFix, restartFix, a, b, e, f } =
          begin(reverse);
        stepBy(360, 'stop');
        expect(store.get(ambiguousImuStopAtom)).toBe(true);
        stepBy(10);
        stopFix();
        stepBy(1, 'stop');
        stepBy(19, 'running');
        stepBy(10);
        restartFix();
        stepBy(90);
        expect(store.get(stationAtom)).toBe(a);
        expect(store.get(imuEtaTargetAtom)).toBe(b);
        expect(store.get(displayArrivedAtom)).toBe(false);
        const historicalFix = store.get(locationAtom);
        stepBy(0, 'stop');
        expect(store.get(stationAtom)).toBe(e);
        expect(store.get(stationForHeaderAtom)).toBe(e);
        expect(store.get(displayArrivedAtom)).toBe(true);
        expect(store.get(ambiguousImuStopAtom)).toBe(false);
        expect(store.get(currentStationVisitAtom)).toMatchObject({
          station: e,
          timestamp: Date.now(),
          source: 'imu',
        });
        expect(store.get(lastImuArrivalAtom)?.etaRoute?.targetIndex).toBe(4);
        expect(store.get(locationAtom)).toBe(historicalFix);
        expect(getImuDecisionDiagnostics().recent.at(-1)).toMatchObject({
          outcome: 'arrival-applied',
          targetId: e.id,
          etaSeconds: 490,
        });
        stepBy(2);
        fix(1200, b);
        expect(store.get(holdingImuArrivalAtom)).toBe(true);
        stepBy(28, 'running');
        expect(store.get(imuEtaTargetAtom)).toBe(f);
        expect(store.get(displayArrivedAtom)).toBe(false);
        stepBy(100, 'stop');
        expect(store.get(stationForHeaderAtom)).toBe(f);
      }
    );

    it.each([
      { drift: 40, age: 10, recover: true },
      { drift: 40, age: 10.001, recover: false },
      { drift: 65, age: 1, recover: false },
    ])(
      'requires new fixes at both stops for a drifting clock (drift $drift s, age $age s)',
      ({ drift, age, recover }) => {
        const { store, stepBy, restartFix, fix, a, e } = begin();
        stepBy(360 - drift, 'stop');
        stepBy(10);
        restartFix();
        stepBy(20, 'running');
        stepBy(10);
        restartFix();
        stepBy(90 - age);
        fix(1200, e);
        stepBy(age, 'stop');
        expect(store.get(stationAtom)).toBe(recover ? e : a);
      }
    );

    it.each(['pair', 'third platform', 'near target', 'stale', 'early'])(
      'corroborates a motion stop only for the recovered leg (%s)',
      (condition) => {
        const { store, stepBy, stopFix, restartFix, fix, a, e, f, trial } =
          begin();
        const synced = jest.spyOn(trial, 'syncStopped');
        stepBy(360, 'running', 'stop');
        expect(store.get(stationAtom)).toBe(a);
        expect(synced).not.toHaveBeenCalled();
        stepBy(10);
        stopFix();
        stepBy(15, 'stop', 'stop');
        stepBy(5, 'running');
        stepBy(10);
        restartFix();
        stepBy(90, 'running', 'stop');
        expect(store.get(stationAtom)).toBe(e);
        expect(synced).toHaveBeenCalledTimes(1);
        stepBy(30, 'running');
        stepBy(70, 'stop', 'running');
        expect(store.get(displayArrivedAtom)).toBe(false);
        stepBy(condition === 'early' ? 10 : 19, 'running', 'running');
        if (condition === 'near target') fix(2400, f);
        else
          fix(condition === 'third platform' ? 1800 : 800, {
            ...f,
            latitude: 35.045,
          });
        stepBy(condition === 'stale' ? 11 : 1, 'running', 'stop');
        const confirmed = condition === 'pair' || condition === 'near target';
        expect(store.get(stationAtom)).toBe(confirmed ? f : e);
        expect(synced).toHaveBeenCalledTimes(confirmed ? 2 : 1);
      }
    );

    it('waits only for the first pressure disagreement after a motion recovery', () => {
      const { store, stepBy, stopFix, restartFix, e, f } = begin();
      stepBy(360, 'stop');
      stepBy(10);
      stopFix();
      stepBy(20, 'running');
      stepBy(10);
      restartFix();
      stepBy(90, 'running', 'stop');
      expect(store.get(stationAtom)).toBe(e);
      stepBy(30, 'running');
      stepBy(75, 'stop', 'running');
      stepBy(5, 'stop', 'running');
      expect(store.get(displayArrivedAtom)).toBe(false);
      stepBy(5, 'running', 'running');
      stepBy(15, 'stop', 'running');
      expect(store.get(stationAtom)).toBe(f);
      expect(store.get(displayArrivedAtom)).toBe(true);
    });

    it.each([
      'departed from origin',
      'fix before restart confirmation',
      'departed from target',
      'late origin fix',
      'missing speed',
      'no GPS approach',
      'wrong direction',
      'before midpoint',
      'off route',
      'too late',
      'gap',
    ])(
      'checks the original platform after an unresolved restart (%s)',
      (condition) => {
        const { store, stepBy, fix, a, b, c } = begin();
        const delayed = condition === 'fix before restart confirmation';
        if (delayed) {
          stepBy(5, 'stop', 'stop');
          stepBy(70);
          fix(15, a);
          stepBy(7.5, 'running', 'running', { vibrationStartMs: 71_000 });
        } else {
          stepBy(5, 'stop');
          stepBy(65, 'running');
        }
        expect(
          store.get(activeImuDepartureAtom)?.unresolvedRestart
        ).toBeDefined();
        if (delayed) stepBy(27.5);
        else {
          const delay = condition === 'late origin fix' ? 11 : 5;
          stepBy(delay);
          fix(15, condition === 'departed from target' ? b : a);
          stepBy(40 - delay);
        }
        const latitude =
          condition === 'wrong direction'
            ? 34.994
            : condition === 'before midpoint'
              ? 35.004
              : 35.006;
        act(() =>
          store.set(locationAtom, {
            timestamp: Date.now(),
            coords: {
              latitude,
              longitude: condition === 'off route' ? 139.01 : 139,
              accuracy: 10,
              speed: condition === 'missing speed' ? null : 15,
            },
          } as LocationObject)
        );
        const active = store.get(activeImuDepartureAtom);
        if (active && condition !== 'no GPS approach')
          act(() => store.set(markImuEtaApproachAtom, active));
        if (condition === 'gap')
          act(() => store.set(recordedRidePhaseAtom, null));
        stepBy(condition === 'too late' ? 76 : 60, 'stop');
        if (condition === 'departed from origin' || delayed) {
          expect(store.get(stationAtom)).toBe(b);
          expect(store.get(stationForHeaderAtom)).toBe(b);
          expect(store.get(displayArrivedAtom)).toBe(true);
          stepBy(30, 'running');
          expect(store.get(imuEtaTargetAtom)).toBe(c);
        } else {
          expect(store.get(stationAtom)).toBe(a);
          if (condition !== 'gap')
            expect(store.get(ambiguousImuStopAtom)).toBe(true);
        }
      }
    );

    it.each(['junction', 'timetable alias', 'distinct stops'])(
      'checks both platforms of the original target before recovery (%s)',
      (condition) => {
        const { store, stepBy, stopFix, restartFix, a, e } = begin(
          false,
          (route, rows) => {
            // B is outside the circle, but C in the same group is inside.
            rows[1].stationGroupId = route[1].groupId;
            rows[2].stationGroupId = route[1].groupId;
            if (condition !== 'timetable alias')
              route[2].groupId = route[1].groupId;
            if (condition === 'distinct stops') {
              route[1].stationNumbers = [createStationNumber('X', '02')];
              route[2].stationNumbers = [createStationNumber('X', '03')];
            }
          }
        );
        stepBy(360, 'stop');
        stepBy(10);
        stopFix();
        stepBy(20, 'running');
        stepBy(10);
        restartFix();
        stepBy(90, 'stop');
        expect(store.get(stationAtom)).toBe(
          condition === 'distinct stops' ? e : a
        );
      }
    );

    it.each([
      'missing coordinate',
      'ambiguous platform',
      'unknown stop',
      'unmapped visit',
      'missing time',
      'passed platform',
      'holiday-only stop',
      'non-rail target',
    ])('rejects a route with a %s', (condition) => {
      const { store, stepBy, stopFix, restartFix, a } = begin(
        false,
        (route, rows) => {
          if (condition === 'missing coordinate') route[2].latitude = null;
          if (condition === 'ambiguous platform')
            route[2].latitude = route[3].latitude;
          if (condition === 'unknown stop') rows[2].stopsHere = null;
          if (condition === 'unmapped visit') rows[2].stationId = 900;
          if (condition === 'missing time')
            rows[3].departureCumulativeMinutes = null;
          if (condition === 'passed platform')
            route[3].stopCondition = StopCondition.Not;
          if (condition === 'holiday-only stop')
            route[3].stopCondition = StopCondition.Holiday;
          if (condition === 'non-rail target') route[4].line = null;
        }
      );
      stepBy(360, 'stop');
      stepBy(10);
      stopFix();
      stepBy(20, 'running');
      stepBy(10);
      restartFix();
      stepBy(90, 'stop');
      expect(store.get(stationAtom)).toBe(a);
    });

    it.each([
      'no location',
      'before stop',
      'old target',
      'moving during stop',
      'stale restart',
      'future restart',
      'no shift',
      'too late',
      'short run',
      'long dwell',
      'gap',
      'manual correction',
      'direction change',
      'contradictory fix',
      'moving',
    ])('does not infer a later visit with %s', (condition) => {
      const { store, stepBy, stopFix, restartFix, fix, route, a, d } = begin();
      if (condition === 'before stop') stopFix();
      stepBy(360, 'stop');
      stepBy(10);
      if (condition === 'old target') fix(2500, d);
      else if (condition === 'moving during stop')
        act(() =>
          store.set(locationAtom, {
            timestamp: Date.now(),
            coords: {
              latitude: 35.025,
              longitude: 139,
              accuracy: 800,
              speed: 8,
            },
          } as LocationObject)
        );
      else if (condition === 'no shift') restartFix();
      else if (condition !== 'no location' && condition !== 'before stop')
        stopFix();
      stepBy(condition === 'long dwell' ? 35 : 20, 'running');
      const delay = condition === 'too late' ? 50 : 12;
      stepBy(delay);
      if (condition === 'stale restart' || condition === 'future restart') {
        act(() =>
          store.set(locationAtom, {
            timestamp:
              Date.now() + (condition === 'stale restart' ? -10_001 : 1),
            coords: {
              latitude: d.latitude,
              longitude: d.longitude,
              accuracy: 1200,
            },
          } as LocationObject)
        );
      } else if (condition !== 'no location') restartFix();
      if (condition === 'gap')
        act(() => store.set(recordedRidePhaseAtom, null));
      if (condition === 'manual correction')
        act(() =>
          store.set(manualStationCorrectionAtom, {
            station: a,
            stations: route,
            location: store.get(locationAtom),
          })
        );
      if (condition === 'direction change')
        act(() => store.set(selectedDirectionAtom, 'OUTBOUND'));
      stepBy((condition === 'short run' ? 85 : 100) - delay);
      if (condition === 'contradictory fix') fix(3000, a);
      if (condition === 'moving')
        act(() =>
          store.set(locationAtom, {
            timestamp: Date.now(),
            coords: {
              latitude: d.latitude,
              longitude: d.longitude,
              accuracy: 1200,
              speed: 8,
            },
          } as LocationObject)
        );
      stepBy(0, 'stop');
      stepBy(20, 'stop');
      expect(store.get(stationAtom)).toBe(a);
      expect(store.get(lastImuArrivalAtom)).toBeNull();
    });
  });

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
    'uses the shadow setting for ETA when subway support is %s',
    (shadowEnabled) => {
      jest.replaceProperty(appVariant, 'isCanaryApp', false);
      const { store, send } = start(shadowEnabled);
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
      await act(async () => store.set(stationsAtom, [origin, mockTarget]));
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

it.each(handlingStopCases)(
  'checks motion continuity before a handling stop in normal guidance (%s)',
  async (scenario, shouldStop) => {
    const stops = [91, 92].map((id) =>
      createStation(id, { line: { transportType: TransportType.Rail } })
    );
    const priorRoute = mockRoute;
    mockNextByOrigin = new Map([[91, stops[1]]]);
    mockRoute = {
      stops: stops.map((s, i) => ({
        stationId: s.id,
        stopsHere: true,
        cumulativeMinutes: i * 0.75,
        departureCumulativeMinutes: i * 0.75,
      })),
    };
    jest.spyOn(trackDistances, 'getTrackDistance').mockReturnValue(null);
    let field: ((ms: number, magnitude: number) => void) | undefined;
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
      expect(mockPressureListener).toBeDefined();
      act(() => {
        feedHandlingStop(
          scenario,
          (data) => mockListener?.(data),
          (ms, value) => field?.(ms, value),
          (ms, pressure) =>
            mockPressureListener?.({ timestamp: ms / 1000, pressure })
        );
      });
      expect(store.get(stationAtom)).toBe(shouldStop ? stops[1] : stops[0]);
      expect(store.get(displayArrivedAtom)).toBe(shouldStop);
    } finally {
      view.unmount();
      mockRoute = priorRoute;
      AppState.currentState = state;
    }
  }
);

it.each(['enabled', 'stale', 'variable', 'no-brake'])(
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
    jest.replaceProperty(telemetryConfig, 'isTelemetryEnabledByBuild', true);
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
      await feed(0, 399);
      expect(store.get(stationAtom)).toBe(stops[0]);
      // Allow the station update to install the following leg before the next native sample.
      for (let tick = 400; tick <= 500; tick += 5)
        await feed(tick, Math.min(tick + 4, 500));
      if (scenario !== 'enabled') {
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
      score.replaceValue([[[1]]]);
      await feed(501, 535);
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
      await feed(536, 650);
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

it('keeps the platform display past the ETA approach deadline while walking without GPS', async () => {
  const previous = AppState.currentState;
  const priorRoute = mockRoute;
  const stops = [901, 902].map((id) =>
    createStation(id, {
      line: { lineType: LineType.Subway, transportType: TransportType.Rail },
    })
  );
  mockNextByOrigin = new Map([[901, stops[1]]]);
  mockRoute = {
    stops: stops.map((s, i) => ({
      stationId: s.id,
      stopsHere: true,
      cumulativeMinutes: 2 * i,
      departureCumulativeMinutes: 2 * i,
    })),
  };
  const store = createStore();
  store.set(stationsAtom, stops);
  store.set(stationAtom, stops[0]);
  store.set(selectedBoundAtom, stops[1]);
  store.set(selectedDirectionAtom, 'INBOUND');
  store.set(imuShadowEnabledAtom, true);
  let clockMs = 0;
  const clock = jest
    .spyOn(monotonicNowModule, 'monotonicNow')
    .mockImplementation(() => clockMs);
  AppState.currentState = 'active';
  mockListener = undefined;
  const view = render(
    <Provider store={store}>
      <EnabledImuArrival />
    </Provider>
  );
  try {
    await act(async () => {});
    expect(mockListener).toBeDefined();
    // Before the fix a vibration departure at 36 s armed the 72 s ETA timer.
    for (let i = 0; i <= 1100; i++) {
      clockMs = i * 100;
      const timestamp = i / 10;
      const { x, y, z, alpha } =
        i < 100
          ? { x: 0, y: 0, z: 0, alpha: 0 }
          : walkingMotion(timestamp, 1.8);
      act(() =>
        mockListener?.({
          acceleration: { x, y, z, timestamp },
          accelerationIncludingGravity: { x, y, z: z + 9.81, timestamp },
          rotationRate: { alpha, beta: 0, gamma: 0, timestamp },
        } as DeviceMotionMeasurement)
      );
      if (i === 360) expect(store.get(activeImuDepartureAtom)).toBeNull();
    }
    expect(store.get(stationAtom)).toBe(stops[0]);
    expect(store.get(displayArrivedAtom)).toBe(true);
    expect(store.get(displayApproachingAtom)).toBe(false);
  } finally {
    view.unmount();
    clock.mockRestore();
    mockRoute = priorRoute;
    AppState.currentState = previous;
  }
});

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
    view.unmount();
    unmounted = true;
    expect(motionModule.setRideBackgroundEnabled.mock.calls).toEqual([
      [true],
      [false],
    ]);
    expect(magnetometerModule.setRideBackgroundEnabled.mock.calls).toEqual([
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
      for (let t = 0; t < 65_000; t += 100) send(t);
      expect(
        stepSpy.mock.contexts.at(-1)?.guidanceLeg?.getDepartureSensorMs?.()
      ).toBe(26_000);
      send(65_000);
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

it.each([true, false])(
  'observes the active leg on consent without restarting motion (recording=%s)',
  async (recording) => {
    jest.replaceProperty(telemetryConfig, 'isTelemetryEnabledByBuild', true);
    const observe = jest
      .spyOn(observations, 'observeRide')
      .mockResolvedValue(true);
    const store = createStore();
    const stops = [1, 2].map((id) =>
      createStation(id, { line: { transportType: TransportType.Rail } })
    );
    mockNextByOrigin = new Map([[1, stops[1]]]);
    store.set(imuShadowEnabledAtom, true);
    store.set(imuRecordingActiveAtom, recording);
    store.set(stationsAtom, stops);
    store.set(stationAtom, stops[0]);
    store.set(selectedDirectionAtom, 'INBOUND');
    store.set(selectedBoundAtom, stops[1]);
    const previous = AppState.currentState;
    AppState.currentState = 'active';
    const view = render(
      <Provider store={store}>
        <EnabledImuArrival />
      </Provider>
    );
    const legs = () => observe.mock.calls.filter(([, kind]) => kind === 'leg');
    try {
      await act(async () => {});
      const count = mockAddListener.mock.calls.length;
      expect(legs()).toHaveLength(0);
      act(() =>
        store.set(tuningState, (old) => ({ ...old, telemetryEnabled: true }))
      );
      expect(legs()).toHaveLength(1);
      expect(legs()[0][3]).toMatchObject({ fromId: 1, toId: 2 });
      expect(mockAddListener).toHaveBeenCalledTimes(count);
    } finally {
      view.unmount();
      AppState.currentState = previous;
      observe.mockRestore();
    }
  }
);
