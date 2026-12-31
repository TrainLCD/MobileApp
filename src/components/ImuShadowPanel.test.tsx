import { act, fireEvent, render, within } from '@testing-library/react-native';
import * as Battery from 'expo-battery';
import type { DeviceMotionMeasurement } from 'expo-sensors';
import { createStore, Provider } from 'jotai';
import { AppState, Platform } from 'react-native';
import {
  type Station,
  StopCondition,
  type TrainType,
  TransportType,
} from '~/@types/graphql';
import { BarometerWindow } from '~/lib/barometerWindow';
import type { RouteStop } from '~/lib/imuShadow';
import { getLastImuShadowRecording } from '~/lib/imuShadowRecording';
import { ImuStopTrial } from '~/lib/imuStopTrial';
import { etaAnchorAtom } from '~/store/atoms/etaFallback';
import {
  barometerWindowAtom,
  imuRecordingActiveAtom,
  imuShadowEnabledAtom,
  recordedGuidanceLegAtom,
  recordedRidePhaseAtom,
  shadowRecordingActiveAtom,
} from '~/store/atoms/imuShadow';
import { manualStationCorrectionAtom } from '~/store/atoms/manualStationCorrection';
import {
  autoModeEnabledAtom,
  headerStateAtom,
  trainTypeAtom,
} from '~/store/atoms/navigation';
import {
  arrivedAtom,
  displayArrivedAtom,
  observeStationVisitAtom,
  rideKeyAtom,
  selectedBoundAtom,
  selectedDirectionAtom,
  stationAtom,
  stationsAtom,
} from '~/store/atoms/station';
import tuningState from '~/store/atoms/tuning';
import { setI18nConfig } from '~/translation';
import { exportImuShadow } from '~/utils/exportImuShadow';
import { observeRide } from '~/utils/rideObservation';
import * as telemetryConfig from '~/utils/telemetryConfig';
import { feedHandlingStop, handlingStopCases } from '~/utils/test/handlingStop';
import { ImuShadowPanel } from './ImuShadowPanel';

let mockReceive: ((data: DeviceMotionMeasurement) => void) | undefined;
let mockField: ((timeMs: number, magnitude: number) => void) | undefined;
const mockRemoveField = jest.fn();
let mockLoadGate: Promise<void> | undefined;
const mockIsAvailable = jest.fn(async () => true);
const mockRequestPermissions = jest.fn(async () => ({ granted: true }));
let mockRouteStops: RouteStop[] | undefined;

jest.mock('~/lib/imuShadowSensor', () => ({
  ...jest.requireActual('~/lib/imuShadowSensor'),
  subscribeImuTrialField: async (receive: typeof mockField) => {
    mockField = receive;
    return { remove: mockRemoveField };
  },
  loadImuShadowSensor: async () => {
    if (mockLoadGate) await mockLoadGate;
    return {
      isAvailableAsync: mockIsAvailable,
      requestPermissionsAsync: mockRequestPermissions,
      setUpdateInterval: jest.fn(),
      addListener: (listener: (data: DeviceMotionMeasurement) => void) => {
        mockReceive = listener;
        return { remove: jest.fn() };
      },
    };
  },
}));
jest.mock('~/utils/rideObservation', () => ({ observeRide: jest.fn() }));

jest.mock('@react-navigation/native', () => ({ useIsFocused: () => true }));
jest.mock('expo-application', () => ({
  nativeApplicationVersion: '1.0.0',
  nativeBuildVersion: '1',
}));
jest.mock('expo-battery', () => ({
  getBatteryLevelAsync: jest.fn(async () => 1),
  getBatteryStateAsync: jest.fn(async () => 1),
}));
jest.mock('~/components/Typography', () => ({
  __esModule: true,
  default: jest.requireActual('react-native').Text,
}));
jest.mock('~/hooks/useEstimateArrivalTimesRoute', () => ({
  useEstimateArrivalTimesRoute: () => ({
    travelsInStoredOrder: true,
    route: {
      id: 1,
      stops: mockRouteStops ?? [
        { stationId: 1, stopsHere: true, departureCumulativeMinutes: 0 },
        {
          stationId: 2,
          stopsHere: true,
          cumulativeMinutes: 1,
          departureCumulativeMinutes: 1,
        },
        { stationId: 3, stopsHere: true, cumulativeMinutes: 2 },
      ],
    },
  }),
}));
jest.mock('~/hooks/useThreshold', () => ({
  useThreshold: () => ({ arrivedThreshold: 100 }),
}));
jest.mock('~/lib/trackDistances', () => ({ getTrackDistance: () => 300 }));
beforeAll(setI18nConfig);
jest.mock('~/utils/etaPhaseNow', () => ({ getEtaPhaseNow: () => null }));
const mockWriteRecording = jest.fn();
const mockExportedFiles = new Set<string>();
beforeEach(() => mockExportedFiles.clear());
jest.mock('expo-crypto', () => ({
  ...jest.requireActual('expo-crypto'),
  digestStringAsync: async (_algorithm: string, value: string) =>
    require('node:crypto').createHash('sha256').update(value).digest('hex'),
}));
jest.mock('expo-file-system', () => ({
  Paths: { cache: 'cache' },
  File: jest.fn((_: string, name: string) => ({
    uri: `file:///${name}`,
    get exists() {
      return mockExportedFiles.has(name);
    },
    writeSync: (data: string) => {
      mockExportedFiles.add(name);
      mockWriteRecording(data);
    },
  })),
}));
jest.mock('react-native-share', () => ({
  __esModule: true,
  default: { open: jest.fn(async () => undefined) },
}));
jest.mock('~/utils/exportImuShadow', () => ({
  exportImuShadow: jest.fn(
    jest.requireActual('~/utils/exportImuShadow').exportImuShadow
  ),
}));

test('offers only IMU recording and releases guidance on finish', async () => {
  const previousState = AppState.currentState;
  AppState.currentState = 'active';
  const store = createStore();
  const screen = render(
    <Provider store={store}>
      <ImuShadowPanel />
    </Provider>
  );
  try {
    const actions = within(screen.getByTestId('imu-recording-start-actions'));
    expect(actions.getAllByRole('button')).toHaveLength(3);
    expect(actions.getByRole('button', { name: '‹' })).toBeTruthy();
    expect(actions.getByRole('button', { name: '›' })).toBeTruthy();
    await act(async () =>
      fireEvent.press(actions.getByRole('button', { name: 'Record IMU' }))
    );
    expect(screen.getByText('Finish & export')).toBeTruthy();
    expect(store.get(shadowRecordingActiveAtom)).toBe(true);
    expect(store.get(imuRecordingActiveAtom)).toBe(true);
    await act(async () => fireEvent.press(screen.getByText('Finish & export')));
    expect(store.get(shadowRecordingActiveAtom)).toBe(false);
    expect(store.get(imuRecordingActiveAtom)).toBe(false);
  } finally {
    screen.unmount();
    AppState.currentState = previousState;
  }
});

test('records Android motion without requesting physical activity permission', async () => {
  const os = jest.replaceProperty(Platform, 'OS', 'android');
  const previousState = AppState.currentState;
  AppState.currentState = 'active';
  mockReceive = undefined;
  mockRequestPermissions.mockClear();
  try {
    const screen = render(
      <Provider store={createStore()}>
        <ImuShadowPanel />
      </Provider>
    );
    await act(async () => {
      fireEvent.press(screen.getByText('Record IMU'));
    });
    expect(mockRequestPermissions).not.toHaveBeenCalled();
    expect(mockReceive).toBeDefined();
    screen.unmount();
  } finally {
    AppState.currentState = previousState;
    os.restore();
  }
});

test('reports the retained recording failure once per consent even without a selected route', async () => {
  jest.useFakeTimers();
  const originalState = AppState.currentState;
  AppState.currentState = 'active';
  const config = jest.replaceProperty(
    telemetryConfig,
    'isTelemetryEnabledByBuild',
    true
  );
  const store = createStore();
  const consent = (telemetryEnabled: boolean) =>
    act(() => store.set(tuningState, (s) => ({ ...s, telemetryEnabled })));
  const distances = () =>
    jest
      .mocked(observeRide)
      .mock.calls.filter(([, kind]) => kind === 'distance')
      .map(([, , , properties]) => properties);
  jest.mocked(observeRide).mockClear();
  const screen = render(
    <Provider store={store}>
      <ImuShadowPanel />
    </Provider>
  );
  try {
    await act(async () => fireEvent.press(screen.getByText('Record IMU')));
    act(() =>
      mockReceive?.({
        acceleration: null,
        accelerationIncludingGravity: { x: 0, y: 0, z: 9.81, timestamp: 1 },
        rotation: { alpha: 0, beta: 0, gamma: 0, timestamp: 1 },
        rotationRate: null,
        interval: 100,
        orientation: 0,
      })
    );
    expect(distances()).toHaveLength(0);
    consent(true);
    act(() => jest.advanceTimersByTime(3000));
    expect(distances()).toMatchObject([
      { source: 'recording', phase: 'invalid', reason: 'missing-motion' },
    ]);
    consent(false);
    // Consent can return before the next periodic sample.
    consent(true);
    act(() => jest.advanceTimersByTime(3000));
    expect(distances()).toHaveLength(2);
    expect(distances()[1]).toEqual(distances()[0]);
  } finally {
    screen.unmount();
    config.restore();
    AppState.currentState = originalState;
    jest.clearAllMocks();
    jest.useRealTimers();
  }
});

test('stopping between ticks shows the same invalid estimate as the final observation', async () => {
  jest.useFakeTimers();
  const originalState = AppState.currentState;
  AppState.currentState = 'active';
  let receiptTime = 0;
  jest.spyOn(performance, 'now').mockImplementation(() => receiptTime);
  const store = createStore();
  store.set(autoModeEnabledAtom, false);
  try {
    const screen = render(
      <Provider store={store}>
        <ImuShadowPanel />
      </Provider>
    );
    await act(async () => {
      fireEvent.press(screen.getByText('Record IMU'));
    });
    expect(mockReceive).toBeDefined();
    act(() => {
      receiptTime = 100;
      mockReceive?.({
        acceleration: { x: 0, y: 0, z: 0, timestamp: 100 },
        accelerationIncludingGravity: { x: 0, y: 0, z: 9.81, timestamp: 100 },
        rotation: { alpha: 0, beta: 0, gamma: 0, timestamp: 100 },
        rotationRate: { alpha: 0, beta: 0, gamma: 0, timestamp: 100 },
        interval: 100,
        orientation: 0,
      });
    });
    expect(screen.getByText('WAITING')).toBeTruthy();
    await act(async () => {
      receiptTime = 601;
      fireEvent.press(screen.getByText('Finish & export'));
    });
    expect(screen.getByText('INVALID')).toBeTruthy();
    expect(
      getLastImuShadowRecording()?.observations.at(-1)?.estimate
    ).toMatchObject({
      phase: 'invalid',
      reason: 'sample-gap',
      arrivalCandidate: false,
    });
    screen.unmount();
  } finally {
    AppState.currentState = originalState;
    jest.restoreAllMocks();
    jest.useRealTimers();
  }
});

test.each(['load', 'availability'] as const)(
  'cancelling during %s prevents a permission request',
  async (stage) => {
    const originalState = AppState.currentState;
    AppState.currentState = 'active';
    mockReceive = undefined;
    mockIsAvailable.mockClear();
    mockRequestPermissions.mockClear();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    if (stage === 'load') {
      mockLoadGate = gate;
    } else {
      mockIsAvailable.mockImplementationOnce(async () => {
        await gate;
        return true;
      });
    }
    const store = createStore();
    store.set(autoModeEnabledAtom, false);
    try {
      const screen = render(
        <Provider store={store}>
          <ImuShadowPanel />
        </Provider>
      );
      await act(async () => {
        fireEvent.press(screen.getByText('Record IMU'));
      });
      expect(mockIsAvailable).toHaveBeenCalledTimes(stage === 'load' ? 0 : 1);
      expect(mockRequestPermissions).not.toHaveBeenCalled();
      if (stage === 'load') {
        screen.unmount();
      } else {
        await act(async () => {
          store.set(autoModeEnabledAtom, true);
        });
      }
      await act(async () => {
        release();
      });
      expect(mockIsAvailable).toHaveBeenCalledTimes(stage === 'load' ? 0 : 1);
      expect(mockRequestPermissions).not.toHaveBeenCalled();
      expect(mockReceive).toBeUndefined();
      if (stage === 'availability') screen.unmount();
    } finally {
      release();
      mockLoadGate = undefined;
      AppState.currentState = originalState;
      mockIsAvailable.mockClear();
      mockRequestPermissions.mockClear();
    }
  }
);

test('starts automatically at a known stopped station and advances after a single arrival tap', async () => {
  jest.useFakeTimers();
  const originalState = AppState.currentState;
  AppState.currentState = 'active';
  mockReceive = undefined;
  mockRequestPermissions.mockClear();
  jest.mocked(exportImuShadow).mockClear();
  const store = createStore();
  const stations = [1, 2, 3].map(
    (id) => ({ id, line: { transportType: TransportType.Rail } }) as Station
  );
  store.set(stationsAtom, stations);
  store.set(stationAtom, stations[0]);
  store.set(selectedBoundAtom, stations[2]);
  store.set(selectedDirectionAtom, 'INBOUND');
  store.set(arrivedAtom, true);
  try {
    const screen = render(
      <Provider store={store}>
        <ImuShadowPanel />
      </Provider>
    );
    await act(async () => {});
    expect(mockRequestPermissions).toHaveBeenCalledTimes(1);
    expect(mockReceive).toBeDefined();
    expect(getLastImuShadowRecording()?.legs[0]?.leg).toMatchObject({
      fromId: 1,
      toId: 2,
    });
    expect(screen.queryByText('Actual departure')).toBeNull();
    expect(screen.queryByText('Next leg')).toBeNull();
    // Picking up the phone while stopped must not change the main ride display.
    for (let i = -10; i <= 0; i++) {
      const timestamp = 2 + i / 10;
      const x = i < -5 ? 1 : 0;
      act(() => {
        mockReceive?.({
          acceleration: { x, y: 0, z: 0, timestamp },
          accelerationIncludingGravity: { x, y: 0, z: 9.81, timestamp },
          rotationRate: { alpha: 35, beta: 0, gamma: 0, timestamp },
        } as DeviceMotionMeasurement);
      });
    }
    expect(store.get(displayArrivedAtom)).toBe(true);
    act(() => {
      store.set(
        stationsAtom,
        stations.map((station) => ({ ...station }))
      );
      store.set(selectedBoundAtom, { ...stations[2] });
    });
    store.set(headerStateAtom, 'CURRENT_EN');
    for (let i = 1; i <= 16; i++) {
      act(() => {
        jest.advanceTimersByTime(100);
        const timestamp = 2 + i / 10;
        mockReceive?.({
          acceleration: { x: 1, y: 0, z: 0, timestamp },
          accelerationIncludingGravity: { x: 1, y: 0, z: 9.81, timestamp },
          rotation: { alpha: 0, beta: 0, gamma: 0, timestamp },
          rotationRate: { alpha: 0, beta: 0, gamma: 0, timestamp },
          interval: 100,
          orientation: 0,
        });
      });
    }
    expect(store.get(displayArrivedAtom)).toBe(false);
    expect(store.get(headerStateAtom)).toBe('NEXT_EN');
    expect(store.get(arrivedAtom)).toBe(true);
    const recording = getLastImuShadowRecording();
    expect(
      recording?.events.filter((event) => event.kind === 'departure')
    ).toEqual([
      expect.objectContaining({
        departureSource: 'imu',
        stationId: 1,
        legIndex: 0,
      }),
    ]);
    await act(async () => {
      fireEvent.press(screen.getByText('Actual next arrival'));
    });
    expect(
      recording?.events.filter((event) => event.kind === 'arrival')
    ).toEqual([expect.objectContaining({ stationId: 2, legIndex: 0 })]);
    expect(store.get(displayArrivedAtom)).toBe(true);
    expect(screen.getByText('Advancing to next leg')).toBeTruthy();
    await act(async () => {
      jest.advanceTimersByTime(4000);
    });
    expect(recording?.legs.map(({ leg }) => [leg.fromId, leg.toId])).toEqual([
      [1, 2],
      [2, 3],
    ]);
    expect(screen.getByText('Actual next arrival')).toBeTruthy();
    expect(mockRequestPermissions).toHaveBeenCalledTimes(1);
    await act(async () => {
      fireEvent.press(screen.getByText('Finish & export'));
    });
    expect(recording?.endedAtMs).not.toBeNull();
    expect(exportImuShadow).toHaveBeenCalledTimes(1);
    mockWriteRecording.mockClear();
    await exportImuShadow();
    expect(mockWriteRecording).not.toHaveBeenCalled();
    recording?.battery.push({ atMs: Date.now(), level: 0.42, state: null });
    mockWriteRecording.mockImplementationOnce(() => {
      throw new Error('disk full');
    });
    await expect(exportImuShadow()).rejects.toThrow('disk full');
    mockWriteRecording.mockClear();
    await exportImuShadow();
    expect(mockWriteRecording).toHaveBeenCalledTimes(1);
    expect(mockExportedFiles.size).toBe(2);
    expect(
      JSON.parse(mockWriteRecording.mock.calls[0][0]).battery.at(-1).level
    ).toBe(0.42);
    expect(mockRequestPermissions).toHaveBeenCalledTimes(1);
    screen.unmount();
  } finally {
    AppState.currentState = originalState;
    jest.restoreAllMocks();
    jest.useRealTimers();
  }
});

test('undo marks the local departure as cancelled without removing its time', async () => {
  jest.useFakeTimers();
  const originalState = AppState.currentState;
  AppState.currentState = 'active';
  const store = createStore();
  store.set(stationAtom, { id: 1 } as Station);
  store.set(selectedBoundAtom, { id: 3 } as Station);
  store.set(selectedDirectionAtom, 'INBOUND');
  store.set(arrivedAtom, true);
  try {
    const screen = render(
      <Provider store={store}>
        <ImuShadowPanel />
      </Provider>
    );
    await act(async () => {});
    act(() => jest.advanceTimersByTime(1000));
    jest
      .requireMock('~/utils/rideObservation')
      .observeRide.mockImplementationOnce(
        jest.requireActual('~/utils/rideObservation').observeRide
      );
    fireEvent.press(screen.getByText('Mark departure for replay'));
    const recording = getLastImuShadowRecording();
    const undo = screen.getByText('Undo last actual stop mark');
    fireEvent.press(undo);
    expect(recording?.actualLabels).toMatchObject([
      { kind: 'actual_departure', cancelled: true, linked: false },
    ]);
    expect(recording?.legs[0].actualDepartureAtMs).toBe(Date.now());
    expect(screen.queryByText('Undo last actual stop mark')).toBeNull();
    screen.unmount();
  } finally {
    AppState.currentState = originalState;
    jest.useRealTimers();
  }
});

test('retains ten seconds after a manually labelled arrival and resets the departure mark on the next leg', async () => {
  jest.useFakeTimers();
  const originalState = AppState.currentState;
  AppState.currentState = 'active';
  const store = createStore();
  store.set(stationAtom, { id: 1 } as Station);
  store.set(selectedBoundAtom, { id: 3 } as Station);
  store.set(selectedDirectionAtom, 'INBOUND');
  store.set(arrivedAtom, true);
  try {
    const screen = render(
      <Provider store={store}>
        <ImuShadowPanel />
      </Provider>
    );
    await act(async () => {});
    act(() => jest.advanceTimersByTime(1000));
    fireEvent.press(screen.getByText('Mark departure for replay'));
    const recording = getLastImuShadowRecording();
    expect(recording?.legs[0].actualDepartureAtMs).toBe(Date.now());
    expect(
      jest.requireMock('~/utils/rideObservation').observeRide
    ).toHaveBeenLastCalledWith(
      expect.anything(),
      'actual_departure',
      Date.now(),
      {
        stationId: recording?.legs[0].leg.fromId,
        source: 'recorder_tap',
        stationName: null,
        visitId: `recorder-${recording?.startedAtMs}-0`,
      }
    );
    act(() => jest.advanceTimersByTime(1000));
    fireEvent.press(screen.getByText('Actual next arrival'));
    expect(
      jest.requireMock('~/utils/rideObservation').observeRide
    ).toHaveBeenLastCalledWith(
      expect.anything(),
      'actual_arrival',
      Date.now(),
      {
        stationId: recording?.legs[0].leg.toId,
        source: 'recorder_tap',
        stationName: null,
        visitId: `recorder-${recording?.startedAtMs}-1`,
      }
    );
    act(() => jest.advanceTimersByTime(9000));
    expect(recording?.legs).toHaveLength(1);
    act(() => jest.advanceTimersByTime(1000));
    expect(recording?.legs).toHaveLength(2);
    expect(recording?.legs[1].actualDepartureAtMs).toBeUndefined();
    expect(screen.getByText('Mark departure for replay')).toBeTruthy();
    screen.unmount();
  } finally {
    AppState.currentState = originalState;
    jest.useRealTimers();
  }
});

test('ends the active recording when a refetch changes a stop condition', async () => {
  const previous = AppState.currentState;
  AppState.currentState = 'active';
  const store = createStore();
  const stations = [1, 2, 3].map(
    (id) => ({ id, stopCondition: StopCondition.All }) as Station
  );
  store.set(stationsAtom, stations);
  store.set(stationAtom, stations[0]);
  store.set(selectedBoundAtom, stations[2]);
  store.set(selectedDirectionAtom, 'INBOUND');
  const screen = render(
    <Provider store={store}>
      <ImuShadowPanel />
    </Provider>
  );
  try {
    await act(async () => {});
    const recording = getLastImuShadowRecording();
    expect(recording?.endReason).toBeNull();
    await act(async () =>
      store.set(
        stationsAtom,
        stations.map((s) =>
          s.id === 2 ? { ...s, stopCondition: StopCondition.Not } : s
        )
      )
    );
    expect(recording?.endReason).toBe('route-changed');
  } finally {
    screen.unmount();
    AppState.currentState = previous;
  }
});

test('waits for a known stopped station instead of starting on the wrong leg', async () => {
  const originalState = AppState.currentState;
  AppState.currentState = 'active';
  mockReceive = undefined;
  mockRequestPermissions.mockClear();
  const store = createStore();
  store.set(selectedBoundAtom, { id: 3 } as Station);
  store.set(selectedDirectionAtom, 'INBOUND');
  store.set(arrivedAtom, false);
  try {
    const screen = render(
      <Provider store={store}>
        <ImuShadowPanel />
      </Provider>
    );
    await act(async () => {});
    expect(mockRequestPermissions).not.toHaveBeenCalled();
    await act(async () => {
      store.set(stationAtom, { id: 2 } as Station);
    });
    expect(mockRequestPermissions).not.toHaveBeenCalled();
    await act(async () => {
      store.set(arrivedAtom, true);
    });
    expect(mockRequestPermissions).toHaveBeenCalledTimes(1);
    expect(getLastImuShadowRecording()?.legs[0]?.leg).toMatchObject({
      fromId: 2,
      toId: 3,
    });
    screen.unmount();
  } finally {
    AppState.currentState = originalState;
    mockRequestPermissions.mockClear();
  }
});

test.each(['load', 'availability', 'permission'] as const)(
  'automatic start rechecks the station after %s and waits for the next stop',
  async (stage) => {
    const originalState = AppState.currentState;
    AppState.currentState = 'active';
    mockReceive = undefined;
    mockIsAvailable.mockClear();
    mockRequestPermissions.mockClear();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    if (stage === 'load') mockLoadGate = gate;
    if (stage === 'availability')
      mockIsAvailable.mockImplementationOnce(async () => {
        await gate;
        return true;
      });
    if (stage === 'permission')
      mockRequestPermissions.mockImplementationOnce(async () => {
        await gate;
        return { granted: true };
      });
    const store = createStore();
    store.set(stationAtom, { id: 1 } as Station);
    store.set(selectedBoundAtom, { id: 3 } as Station);
    store.set(selectedDirectionAtom, 'INBOUND');
    store.set(arrivedAtom, true);
    const previousRecording = getLastImuShadowRecording();
    try {
      const screen = render(
        <Provider store={store}>
          <ImuShadowPanel />
        </Provider>
      );
      await act(async () => {});
      await act(async () => {
        store.set(arrivedAtom, false);
        store.set(stationAtom, { id: 2 } as Station);
      });
      await act(async () => {
        release();
      });
      expect(getLastImuShadowRecording()).toBe(previousRecording);
      expect(mockReceive).toBeUndefined();
      expect(mockRequestPermissions).toHaveBeenCalledTimes(
        stage === 'permission' ? 1 : 0
      );
      await act(async () => {
        store.set(arrivedAtom, true);
      });
      expect(getLastImuShadowRecording()?.legs[0]?.leg).toMatchObject({
        fromId: 2,
        toId: 3,
      });
      expect(mockReceive).toBeDefined();
      screen.unmount();
    } finally {
      release();
      mockLoadGate = undefined;
      AppState.currentState = originalState;
      mockIsAvailable.mockClear();
      mockRequestPermissions.mockClear();
    }
  }
);

test('automatic start retries when a new stopped station was rendered before permission resolves', async () => {
  const originalState = AppState.currentState;
  AppState.currentState = 'active';
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  mockRequestPermissions.mockImplementationOnce(async () => {
    await gate;
    return { granted: true };
  });
  const store = createStore();
  store.set(stationAtom, { id: 1 } as Station);
  store.set(selectedBoundAtom, { id: 3 } as Station);
  store.set(selectedDirectionAtom, 'INBOUND');
  try {
    const screen = render(
      <Provider store={store}>
        <ImuShadowPanel />
      </Provider>
    );
    await act(async () => {});
    await act(async () => {
      store.set(stationAtom, { id: 2 } as Station);
    });
    await act(async () => {
      release();
    });
    expect(getLastImuShadowRecording()?.legs[0]?.leg).toMatchObject({
      fromId: 2,
      toId: 3,
    });
    screen.unmount();
  } finally {
    release();
    AppState.currentState = originalState;
  }
});

test('manual start preserves the explicitly selected station after permission resolves', async () => {
  const originalState = AppState.currentState;
  AppState.currentState = 'active';
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  mockRequestPermissions.mockImplementationOnce(async () => {
    await gate;
    return { granted: true };
  });
  const store = createStore();
  store.set(stationAtom, { id: 1 } as Station);
  try {
    const screen = render(
      <Provider store={store}>
        <ImuShadowPanel />
      </Provider>
    );
    await act(async () => {
      fireEvent.press(screen.getByText('Record IMU'));
    });
    await act(async () => {
      store.set(stationAtom, { id: 2 } as Station);
      store.set(arrivedAtom, false);
    });
    await act(async () => {
      release();
    });
    expect(getLastImuShadowRecording()?.legs[0]?.leg).toMatchObject({
      fromId: 1,
      toId: 2,
    });
    screen.unmount();
  } finally {
    release();
    AppState.currentState = originalState;
  }
});

test('export after terminal auto-stop waits for the final battery sample', async () => {
  jest.useFakeTimers();
  const originalState = AppState.currentState;
  AppState.currentState = 'active';
  mockWriteRecording.mockClear();
  const store = createStore();
  store.set(stationAtom, { id: 2 } as Station);
  store.set(selectedBoundAtom, { id: 3 } as Station);
  store.set(selectedDirectionAtom, 'INBOUND');
  let release!: (level: number) => void;
  const gate = new Promise<number>((resolve) => {
    release = resolve;
  });
  try {
    const screen = render(
      <Provider store={store}>
        <ImuShadowPanel />
      </Provider>
    );
    await act(async () => {});
    const recording = getLastImuShadowRecording();
    expect(recording?.battery).toHaveLength(1);
    jest
      .mocked(Battery.getBatteryLevelAsync)
      .mockImplementationOnce(() => gate);
    await act(async () => {
      fireEvent.press(screen.getByText('Actual next arrival'));
    });
    await act(async () => {
      jest.advanceTimersByTime(4000);
    });
    expect(recording?.endReason).toBe('terminal');
    await act(async () => {
      fireEvent.press(screen.getByText('Export JSON'));
    });
    expect(mockWriteRecording).not.toHaveBeenCalled();
    await act(async () => {
      release(0.75);
    });
    expect(mockWriteRecording).toHaveBeenCalledTimes(1);
    const data = JSON.parse(mockWriteRecording.mock.calls[0][0]);
    expect(data.battery).toHaveLength(2);
    expect(data.battery.at(-1).level).toBe(0.75);
    screen.unmount();
  } finally {
    release(0.75);
    AppState.currentState = originalState;
    jest.useRealTimers();
  }
});

test.each([
  [1, false],
  [2, false],
  [3, false],
  [1, true],
] as const)(
  'circular route only auto-starts at the unambiguous intermediate station: %s (return passes: %s)',
  async (stationId, returnPass) => {
    const originalState = AppState.currentState;
    AppState.currentState = 'active';
    mockReceive = undefined;
    mockRequestPermissions.mockClear();
    mockRouteStops = [
      {
        stationId: 1,
        stationGroupId: 10,
        stopsHere: true,
        departureCumulativeMinutes: 0,
      },
      {
        stationId: 2,
        stationGroupId: 20,
        stopsHere: true,
        cumulativeMinutes: 1,
        departureCumulativeMinutes: 1,
      },
      {
        stationId: 3,
        stationGroupId: 10,
        stopsHere: true,
        cumulativeMinutes: 2,
      },
    ];
    const store = createStore();
    if (returnPass) {
      // A pass at the same platform later in the service still makes GPS ambiguous.
      mockRouteStops.push({
        stationId: 4,
        stationGroupId: 40,
        stopsHere: true,
        cumulativeMinutes: 3,
      });
      store.set(stationsAtom, [
        { id: 3, groupId: 10, stopCondition: StopCondition.Not } as Station,
      ]);
    }
    store.set(stationAtom, {
      id: stationId,
      groupId: stationId === 2 ? 20 : 10,
    } as Station);
    store.set(selectedBoundAtom, { id: 3 } as Station);
    store.set(selectedDirectionAtom, 'INBOUND');
    const previous = getLastImuShadowRecording();
    try {
      const screen = render(
        <Provider store={store}>
          <ImuShadowPanel />
        </Provider>
      );
      await act(async () => {});
      if (stationId === 2) {
        expect(mockRequestPermissions).toHaveBeenCalledTimes(1);
        expect(getLastImuShadowRecording()?.legs[0]?.leg).toMatchObject({
          fromId: 2,
          toId: 3,
        });
      } else {
        expect(mockRequestPermissions).not.toHaveBeenCalled();
        expect(getLastImuShadowRecording()).toBe(previous);
        expect(mockReceive).toBeUndefined();
      }
      screen.unmount();
    } finally {
      mockRouteStops = undefined;
      AppState.currentState = originalState;
    }
  }
);

test.each(['observed-origin', 'stations-list', 'other-group'] as const)(
  'maps the location departure anchor to the route origin only for the same station group: %s',
  async (source) => {
    jest.useFakeTimers();
    const originalState = AppState.currentState;
    AppState.currentState = 'active';
    mockRouteStops = [
      {
        stationId: 100,
        stationGroupId: 10,
        stopsHere: true,
        departureCumulativeMinutes: 0,
      },
      {
        stationId: 300,
        stationGroupId: 30,
        stopsHere: true,
        cumulativeMinutes: 1,
      },
    ];
    const store = createStore();
    store.set(stationAtom, {
      id: source === 'observed-origin' ? 200 : 100,
      groupId: 10,
    } as Station);
    store.set(selectedBoundAtom, { id: 300 } as Station);
    store.set(selectedDirectionAtom, 'INBOUND');
    if (source !== 'observed-origin') {
      store.set(stationsAtom, [
        { id: 200, groupId: source === 'stations-list' ? 10 : 20 } as Station,
      ]);
    }
    try {
      const screen = render(
        <Provider store={store}>
          <ImuShadowPanel />
        </Provider>
      );
      await act(async () => {});
      const recording = getLastImuShadowRecording();
      expect(recording?.legs[0]?.leg.fromId).toBe(100);
      // The last arrived station can change before the periodic observation.
      await act(async () => {
        store.set(stationAtom, { id: 300, groupId: 30 } as Station);
        store.set(arrivedAtom, false);
        store.set(etaAnchorAtom, {
          kind: 'DEPARTED',
          stationId: 200,
          observedAtMs: Date.now(),
        });
        jest.advanceTimersByTime(1000);
      });
      const departures = recording?.events.filter(
        (event) => event.kind === 'departure'
      );
      if (source === 'other-group') {
        expect(departures).toEqual([]);
      } else {
        expect(departures).toEqual([
          expect.objectContaining({
            stationId: 100,
            departureSource: 'location',
          }),
        ]);
      }
      screen.unmount();
    } finally {
      mockRouteStops = undefined;
      AppState.currentState = originalState;
      jest.useRealTimers();
    }
  }
);

test('trial decisions and manual labels share the existing DO recording and export', async () => {
  const previousState = AppState.currentState;
  AppState.currentState = 'active';
  mockWriteRecording.mockClear();
  mockRemoveField.mockClear();
  const screen = render(
    <Provider store={createStore()}>
      <ImuShadowPanel />
    </Provider>
  );
  try {
    await act(async () => {
      fireEvent.press(screen.getByText('Record IMU'));
    });
    fireEvent.press(screen.getByText('Mark departure for replay'));
    act(() => {
      for (let i = 0; i <= 260; i++) {
        const timestamp = i / 10 + 1;
        const x = i >= 20 && i < 40 ? 0.5 : 0;
        mockField?.(timestamp * 1000, 20 + (i % 2) * 12);
        mockReceive?.({
          acceleration: { x, y: 0, z: 0, timestamp },
          accelerationIncludingGravity: { x, y: 0, z: 9.81, timestamp },
          rotationRate: { alpha: 0, beta: 0, gamma: 0, timestamp },
        } as DeviceMotionMeasurement);
      }
    });
    expect(screen.getByText('Stop detector comparison')).toBeTruthy();
    expect(screen.getByText(/Restart check/)).toBeTruthy();
    fireEvent.press(screen.getByText('Actual next arrival'));
    await act(async () => {
      fireEvent.press(screen.getByText('Finish & export'));
    });
    const exported = JSON.parse(mockWriteRecording.mock.calls[0][0]);
    expect(exported.legs[0].actualDepartureAtMs).toEqual(expect.any(Number));
    expect(
      exported.events.some((e: { kind: string }) => e.kind === 'arrival')
    ).toBe(true);
    expect(exported.stopTrial.decisions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          legIndex: 0,
          observedAtMs: expect.any(Number),
          guardedRestart: expect.any(String),
          vetoEvidence: true,
        }),
      ])
    );
    expect(exported.stopTrial.field).toHaveLength(261);
    expect(mockRemoveField).toHaveBeenCalled();
  } finally {
    screen.unmount();
    AppState.currentState = previousState;
  }
});

test('manual arrival labels do not select or clear the classifier guidance leg', async () => {
  const previousState = AppState.currentState;
  AppState.currentState = 'active';
  const store = createStore();
  const leg = {
    fromId: 40,
    toId: 41,
    etaSeconds: 91,
    distanceM: null,
    missingPairs: [],
    onFirstMotion: jest.fn(),
    onInvalidMotion: jest.fn(),
  };
  store.set(recordedGuidanceLegAtom, leg);
  const step = jest.spyOn(ImuStopTrial.prototype, 'step');
  const view = render(
    <Provider store={store}>
      <ImuShadowPanel />
    </Provider>
  );
  const sample = (timestamp: number) =>
    act(() =>
      mockReceive?.({
        acceleration: { x: 0, y: 0, z: 0, timestamp },
        accelerationIncludingGravity: { x: 0, y: 0, z: 9.81, timestamp },
        rotationRate: { alpha: 0, beta: 0, gamma: 0, timestamp },
      } as DeviceMotionMeasurement)
    );
  try {
    await act(async () => fireEvent.press(view.getByText('Record IMU')));
    sample(1);
    expect(step.mock.contexts.at(-1)?.guidanceLeg).toBe(leg);
    fireEvent.press(view.getByText('Actual next arrival'));
    sample(1.1);
    expect(step.mock.contexts.at(-1)?.guidanceLeg).toBe(leg);
    expect(leg.onFirstMotion).toHaveBeenCalledTimes(1);
    expect(leg.onFirstMotion).toHaveBeenCalledWith(1000);
    expect(leg.onInvalidMotion).not.toHaveBeenCalled();
    expect(store.get(recordedRidePhaseAtom)).toBeNull();
    sample(1.7);
    expect(leg.onInvalidMotion).toHaveBeenCalledTimes(1);
    expect(leg.onFirstMotion).toHaveBeenCalledTimes(1);
    store.set(recordedGuidanceLegAtom, undefined);
    sample(1.8);
    expect(step.mock.contexts.at(-1)?.guidanceLeg).toBeUndefined();
  } finally {
    view.unmount();
    step.mockRestore();
    AppState.currentState = previousState;
  }
});

test('keeps a recorded departure off the display after a train change with the same stops', async () => {
  const previousState = AppState.currentState;
  AppState.currentState = 'active';
  jest.useFakeTimers();
  const store = createStore();
  const stations = [1, 2, 3].map(
    (id) => ({ id, line: { transportType: TransportType.Rail } }) as Station
  );
  store.set(stationsAtom, stations);
  store.set(stationAtom, stations[0]);
  store.set(selectedBoundAtom, stations[2]);
  store.set(selectedDirectionAtom, 'INBOUND');
  store.set(headerStateAtom, 'CURRENT_EN');
  const view = render(
    <Provider store={store}>
      <ImuShadowPanel />
    </Provider>
  );
  try {
    await act(async () => {});
    act(() => store.set(trainTypeAtom, { typeId: 8, groupId: 4 } as TrainType));
    const sample = (i: number) =>
      act(() => {
        jest.advanceTimersByTime(100);
        const timestamp = 2 + i / 10;
        mockReceive?.({
          acceleration: { x: 1, y: 0, z: 0, timestamp },
          accelerationIncludingGravity: { x: 1, y: 0, z: 9.81, timestamp },
          rotation: { alpha: 0, beta: 0, gamma: 0, timestamp },
          rotationRate: { alpha: 0, beta: 0, gamma: 0, timestamp },
          interval: 100,
          orientation: 0,
        });
      });
    for (let i = 1; i <= 16; i++) sample(i);
    expect(getLastImuShadowRecording()?.events).toContainEqual(
      expect.objectContaining({ kind: 'departure', departureSource: 'imu' })
    );
    expect(store.get(recordedRidePhaseAtom)?.phase).toBe('running');
    expect(store.get(displayArrivedAtom)).toBe(true);
    expect(store.get(headerStateAtom)).toBe('CURRENT_EN');
    // Keep using the same sensor, but wait for a fresh running observation
    // from the new guidance leg to start its ETA clock.
    act(() => {
      store.set(trainTypeAtom, { typeId: 9, groupId: 4 } as TrainType);
      store.set(recordedGuidanceLegAtom, {
        rideKey: store.get(rideKeyAtom),
        fromId: 1,
        toId: 2,
        etaSeconds: 60,
        distanceM: 300,
        missingPairs: [],
      });
    });
    // A steady phase yields no further decisions until the 24 s window fills.
    act(() => {
      for (let i = 17; i <= 250; i++) sample(i);
    });
    const decisions = getLastImuShadowRecording()?.stopTrial?.decisions.filter(
      (entry) => entry.timeMs > 3600
    );
    expect(decisions?.length).toBeGreaterThan(1);
    expect(store.get(recordedRidePhaseAtom)).toMatchObject({
      phase: 'running',
      rideKey: store.get(rideKeyAtom),
      timeMs: decisions?.[0].timeMs,
    });
  } finally {
    view.unmount();
    jest.useRealTimers();
    AppState.currentState = previousState;
  }
});

test('arms the recorder once when GPS detects an arrival during continuous running', async () => {
  const previousState = AppState.currentState;
  AppState.currentState = 'active';
  const store = createStore();
  const stations = [1, 2, 3].map(
    (id) => ({ id, line: { transportType: TransportType.Rail } }) as Station
  );
  store.set(stationsAtom, stations);
  store.set(stationAtom, stations[0]);
  store.set(selectedBoundAtom, stations[2]);
  store.set(selectedDirectionAtom, 'INBOUND');
  const sync = jest.spyOn(ImuStopTrial.prototype, 'syncStopped');
  const original = ImuStopTrial.prototype.step;
  const step = jest
    .spyOn(ImuStopTrial.prototype, 'step')
    .mockImplementation(function (this: ImuStopTrial, sample) {
      original.call(this, sample, true);
      return {
        timeMs: sample.timeMs,
        baseline: 'running',
        magnetic: 'running',
        guardedRestart: 'running',
        stopProbability: 0,
        magneticSd: null,
        vetoEvidence: false,
      };
    });
  const view = render(
    <Provider store={store}>
      <ImuShadowPanel />
    </Provider>
  );
  const sample = (timestamp: number) =>
    act(() =>
      mockReceive?.({
        acceleration: { x: 0, y: 0, z: 0, timestamp },
        accelerationIncludingGravity: { x: 0, y: 0, z: 9.81, timestamp },
        rotationRate: { alpha: 0, beta: 0, gamma: 0, timestamp },
      } as DeviceMotionMeasurement)
    );
  try {
    await act(async () => {});
    sample(1);
    expect(store.get(recordedRidePhaseAtom)?.timeMs).toBe(1000);
    act(() => {
      store.set(observeStationVisitAtom, stations[1], Date.now(), 'gps');
      store.set(stationAtom, stations[1]);
    });
    sample(1.1);
    sample(1.2);
    expect(sync).toHaveBeenCalledTimes(1);
    expect(sync).toHaveBeenCalledWith(1000);
    expect(store.get(recordedRidePhaseAtom)?.timeMs).toBe(1100);
  } finally {
    view.unmount();
    step.mockRestore();
    sync.mockRestore();
    AppState.currentState = previousState;
  }
});

test('publishes a new running observation once for a manually corrected guidance leg', async () => {
  const previousState = AppState.currentState;
  AppState.currentState = 'active';
  const store = createStore();
  const stations = [1, 2, 3].map(
    (id) => ({ id, line: { transportType: TransportType.Rail } }) as Station
  );
  store.set(stationsAtom, stations);
  store.set(stationAtom, stations[0]);
  store.set(selectedBoundAtom, stations[2]);
  store.set(selectedDirectionAtom, 'INBOUND');
  const step = jest
    .spyOn(ImuStopTrial.prototype, 'step')
    .mockImplementation((sample) => ({
      timeMs: sample.timeMs,
      baseline: 'running',
      magnetic: 'running',
      guardedRestart: 'running',
      stopProbability: 0,
      magneticSd: null,
      vetoEvidence: false,
    }));
  const view = render(
    <Provider store={store}>
      <ImuShadowPanel />
    </Provider>
  );
  const sample = (timestamp: number) =>
    act(() =>
      mockReceive?.({
        acceleration: { x: 0, y: 0, z: 0, timestamp },
        accelerationIncludingGravity: { x: 0, y: 0, z: 9.81, timestamp },
        rotationRate: { alpha: 0, beta: 0, gamma: 0, timestamp },
      } as DeviceMotionMeasurement)
    );
  try {
    await act(async () => {});
    sample(1);
    expect(store.get(recordedRidePhaseAtom)?.timeMs).toBe(1000);
    act(() => {
      store.set(manualStationCorrectionAtom, {
        station: stations[1],
        stations,
        location: null,
      });
      store.set(stationAtom, stations[1]);
      store.set(recordedGuidanceLegAtom, {
        fromId: 2,
        toId: 3,
        etaSeconds: 90,
        distanceM: null,
        missingPairs: [],
      });
    });
    expect(store.get(recordedRidePhaseAtom)?.timeMs).toBe(1000);
    sample(1.1);
    sample(1.2);
    expect(store.get(recordedRidePhaseAtom)?.timeMs).toBe(1100);
  } finally {
    view.unmount();
    step.mockRestore();
    AppState.currentState = previousState;
  }
});

test.each(handlingStopCases)(
  'checks motion continuity before publishing a recorded handling stop (%s)',
  async (scenario, shouldStop) => {
    const previous = AppState.currentState;
    AppState.currentState = 'active';
    const store = createStore();
    const pressure = new BarometerWindow();
    store.set(imuShadowEnabledAtom, true);
    store.set(barometerWindowAtom, pressure);
    store.set(recordedGuidanceLegAtom, {
      fromId: 1,
      toId: 2,
      etaSeconds: 45,
      distanceM: null,
      missingPairs: [],
      getDepartureSensorMs: () => 1000,
    });
    const screen = render(
      <Provider store={store}>
        <ImuShadowPanel />
      </Provider>
    );
    try {
      await act(async () => fireEvent.press(screen.getByText('Record IMU')));
      act(() => {
        feedHandlingStop(
          scenario,
          (data) => mockReceive?.(data),
          (ms, value) => mockField?.(ms, value),
          (ms, value) => pressure.add(ms, value)
        );
      });
      expect(store.get(recordedRidePhaseAtom)?.phase).toBe(
        shouldStop ? 'stop' : 'running'
      );
    } finally {
      screen.unmount();
      AppState.currentState = previous;
    }
  }
);

test('republishes running after a gap and clears stale comparison results on missing rotation', async () => {
  jest.useFakeTimers();
  const previousState = AppState.currentState;
  AppState.currentState = 'active';
  let receipt = 0;
  const clock = jest
    .spyOn(performance, 'now')
    .mockImplementation(() => receipt);
  const store = createStore();
  const phases: (string | null)[] = [];
  const unsubscribe = store.sub(recordedRidePhaseAtom, () =>
    phases.push(store.get(recordedRidePhaseAtom)?.phase ?? null)
  );
  const screen = render(
    <Provider store={store}>
      <ImuShadowPanel />
    </Provider>
  );
  const receive = (i: number, hasRotation = true) => {
    const timestamp = i / 10;
    receipt = i * 100;
    const x = i < 35 ? 0.5 : 0;
    mockField?.(receipt, 20 + (i % 2) * 12);
    mockReceive?.({
      acceleration: { x, y: 0, z: 0, timestamp },
      accelerationIncludingGravity: { x, y: 0, z: 9.81, timestamp },
      rotationRate: hasRotation
        ? { alpha: 0, beta: 0, gamma: 0, timestamp }
        : null,
    } as DeviceMotionMeasurement);
  };
  try {
    await act(async () => fireEvent.press(screen.getByText('Record IMU')));
    act(() => {
      for (let i = 10; i <= 35; i++) receive(i);
    });
    expect(phases).toEqual(['running']);
    act(() => receive(50));
    expect(store.get(recordedRidePhaseAtom)).toBeNull();
    act(() => {
      for (let i = 51; i <= 310; i++) receive(i);
      jest.advanceTimersByTime(1000);
    });
    expect(phases.slice(0, 3)).toEqual(['running', null, 'running']);
    expect(screen.getByText(/Field variation/)).toBeTruthy();
    act(() => receive(311));
    expect(screen.getByText(/Field variation/)).toBeTruthy();
    act(() => receive(312, false));
    expect(screen.getByText('Waiting for motion')).toBeTruthy();
    act(() => {
      receive(313);
      jest.advanceTimersByTime(1000);
    });
    expect(screen.getByText('Waiting for stop score')).toBeTruthy();
  } finally {
    unsubscribe();
    screen.unmount();
    clock.mockRestore();
    AppState.currentState = previousState;
    jest.useRealTimers();
  }
});

test('starts recording at a distinct platform when the return visit passes another platform in its group returning platform does not prevent auto-recording', async () => {
  const previousAppState = AppState.currentState;
  AppState.currentState = 'active';
  mockRequestPermissions.mockClear();
  const store = createStore();
  const stations = [1, 2, 3, 4].map(
    (id) =>
      ({
        id,
        groupId: id === 3 ? 1 : id,
        latitude: 35 + id * 0.01,
        longitude: 139,
        stopCondition: id === 3 ? StopCondition.Not : StopCondition.All,
      }) as Station
  );
  mockRouteStops = stations.map((s, i) => ({
    stationId: s.id,
    stationGroupId: s.groupId,
    stopsHere: i !== 2,
    cumulativeMinutes: i,
    departureCumulativeMinutes: i,
  }));
  store.set(stationsAtom, stations);
  store.set(stationAtom, stations[0]);
  store.set(selectedBoundAtom, stations[3]);
  store.set(selectedDirectionAtom, 'INBOUND');
  const screen = render(
    <Provider store={store}>
      <ImuShadowPanel />
    </Provider>
  );
  try {
    await act(async () => {});
    expect(mockRequestPermissions).toHaveBeenCalledTimes(1);
  } finally {
    screen.unmount();
    AppState.currentState = previousAppState;
    mockRouteStops = undefined;
  }
});
