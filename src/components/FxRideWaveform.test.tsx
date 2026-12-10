import { act, render } from '@testing-library/react-native';
import type {
  BarometerMeasurement,
  DeviceMotionMeasurement,
  MagnetometerMeasurement,
} from 'expo-sensors';
import { createStore, Provider } from 'jotai';
import {
  AppState,
  type AppStateStatus,
  DeviceEventEmitter,
} from 'react-native';
import { TransportType } from '~/@types/graphql';
import { STORAGE_KEYS } from '~/constants/storage';
import * as androidRideMotion from '~/lib/androidRideMotion';
import { recordWaveform, waveformQueue } from '~/lib/rideWaveform';
import { storage } from '~/lib/storage';
import { backgroundLocationTrackingAtom } from '~/store/atoms/location';
import { autoModeEnabledAtom } from '~/store/atoms/navigation';
import { stationAtom } from '~/store/atoms/station';
import tuningState from '~/store/atoms/tuning';
import { sendRideWaveform } from '~/utils/sendRideWaveform';
import { getTelemetryEventContext } from '~/utils/telemetryEvents';
import { createStation } from '~/utils/test/factories';
import { FxRideWaveform } from './FxRideWaveform';
import { FxWaveformUpload } from './FxWaveformUpload';

jest.mock('~/utils/isDevApp', () => ({ isDevApp: true, isCanaryApp: true }));
jest.mock('~/utils/telemetryConfig', () => ({
  isTelemetryEnabledByBuild: true,
}));
jest.mock('@react-navigation/native', () => ({ useIsFocused: () => true }));
jest.mock('expo-crypto', () => ({ randomUUID: () => 'capture' }));
jest.mock('~/utils/sendRideWaveform', () => ({
  sendRideWaveform: jest.fn(),
}));
const mockRemove = jest.fn();
const mockPressure = jest.fn((_cb: (row: BarometerMeasurement) => void) => ({
  remove: mockRemove,
}));
const mockMotion = jest.fn((_cb: (row: DeviceMotionMeasurement) => void) => ({
  remove: jest.fn(),
}));
const mockField = jest.fn((_cb: (row: MagnetometerMeasurement) => void) => ({
  remove: jest.fn(),
}));
let mockMotionAvailable = false;
const mockGetPermission = jest.fn(async () => ({
  granted: true,
  canAskAgain: true,
}));
const mockRequestPermission = jest.fn(async () => ({ granted: true }));
jest.mock('expo-sensors', () => ({
  Barometer: {
    isAvailableAsync: async () => true,
    setUpdateInterval: jest.fn(),
    addListener: (cb: (row: BarometerMeasurement) => void) => mockPressure(cb),
  },
  DeviceMotion: {
    isAvailableAsync: async () => mockMotionAvailable,
    getPermissionsAsync: () => mockGetPermission(),
    requestPermissionsAsync: () => mockRequestPermission(),
    setUpdateInterval: jest.fn(),
    addListener: (cb: (row: DeviceMotionMeasurement) => void) => mockMotion(cb),
  },
  Magnetometer: {
    isAvailableAsync: async () => mockMotionAvailable,
    setUpdateInterval: jest.fn(),
    addListener: (cb: (row: MagnetometerMeasurement) => void) => mockField(cb),
  },
}));

const send = jest.mocked(sendRideWaveform);
const db = waveformQueue();
const store = (telemetryEnabled = true) => {
  const s = createStore();
  s.set(tuningState, (prev) => ({ ...prev, telemetryEnabled }));
  return s;
};
let initialAppState: typeof AppState.currentState;
beforeEach(() => {
  initialAppState = AppState.currentState;
  AppState.currentState = 'active';
  jest
    .mocked(AppState.addEventListener)
    .mockImplementation((event, handler) =>
      DeviceEventEmitter.addListener(event, handler)
    );
  mockGetPermission
    .mockReset()
    .mockResolvedValue({ granted: true, canAskAgain: true });
  mockRequestPermission.mockReset().mockResolvedValue({ granted: true });
});
afterEach(() => {
  AppState.currentState = initialAppState;
  db.clearAll();
  mockMotionAvailable = false;
  storage.remove(STORAGE_KEYS.TELEMETRY_ENABLED);
  jest.useRealTimers();
  jest.clearAllMocks();
});

describe('iOS motion permission during background tracking', () => {
  const appState = (state: AppStateStatus) =>
    act(async () => {
      AppState.currentState = state;
      DeviceEventEmitter.emit('change', state);
    });
  const mountRide = () => {
    const s = store();
    s.set(backgroundLocationTrackingAtom, true);
    s.set(
      stationAtom,
      createStation(1, { line: { transportType: TransportType.Rail } })
    );
    mockMotionAvailable = true;
    return render(
      <Provider store={s}>
        <FxRideWaveform />
      </Provider>
    );
  };

  it('starts motion once after returning to the same capture', async () => {
    const lookup = Promise.withResolvers<{
      granted: boolean;
      canAskAgain: boolean;
    }>();
    mockGetPermission
      .mockReturnValueOnce(lookup.promise)
      .mockResolvedValueOnce({ granted: false, canAskAgain: true });
    const prompt = Promise.withResolvers<{ granted: boolean }>();
    mockRequestPermission.mockReturnValueOnce(prompt.promise);
    const view = mountRide();
    await act(async () => {});
    expect(mockGetPermission).toHaveBeenCalledTimes(1);
    await appState('inactive');
    await act(async () =>
      lookup.resolve({ granted: false, canAskAgain: true })
    );
    expect(mockRequestPermission).not.toHaveBeenCalled();
    expect(mockMotion).not.toHaveBeenCalled();
    mockField.mock.calls[0][0]({ timestamp: 1, x: 0, y: 0, z: 1 });
    await appState('active');
    expect(mockRequestPermission).toHaveBeenCalledTimes(1);
    await appState('inactive');
    await appState('active');
    expect(mockMotion).not.toHaveBeenCalled();
    await act(async () => prompt.resolve({ granted: true }));
    await appState('inactive');
    await appState('active');
    expect(mockGetPermission).toHaveBeenCalledTimes(2);
    expect(mockRequestPermission).toHaveBeenCalledTimes(1);
    expect(mockMotion).toHaveBeenCalledTimes(1);
    expect(mockField).toHaveBeenCalledTimes(1);
    expect(mockPressure).toHaveBeenCalledTimes(1);
    const gravity = { timestamp: 2, x: 0, y: 0, z: 9.8 };
    mockMotion.mock.calls[0][0]({
      acceleration: null,
      accelerationIncludingGravity: gravity,
      rotation: { timestamp: 2, alpha: 0, beta: 0, gamma: 0 },
      rotationRate: null,
      interval: 100,
      orientation: 0,
    });
    mockPressure.mock.calls[0][0]({ timestamp: 2, pressure: 1000 });
    view.unmount();
    expect(mockMotion.mock.results[0].value.remove).toHaveBeenCalledTimes(1);
    expect(db.getAllKeys()).toHaveLength(1);
    const { properties } = JSON.parse(
      db.getString(db.getAllKeys()[0]) ?? 'null'
    );
    expect(JSON.parse(properties.samples)).toEqual([
      ['field', expect.any(Number), 1, 0, 0, 1],
      [
        'motion',
        expect.any(Number),
        expect.objectContaining({ accelerationIncludingGravity: gravity }),
      ],
      ['pressure', expect.any(Number), 2, 1000],
    ]);
  });

  it('ignores a permission result returned after the capture ends', async () => {
    const prompt = Promise.withResolvers<{ granted: boolean }>();
    mockGetPermission.mockResolvedValueOnce({
      granted: false,
      canAskAgain: true,
    });
    mockRequestPermission.mockReturnValueOnce(prompt.promise);
    const view = mountRide();
    await act(async () => {});
    expect(mockRequestPermission).toHaveBeenCalledTimes(1);
    view.unmount();
    await act(async () => prompt.resolve({ granted: true }));
    await appState('active');
    expect(mockGetPermission).toHaveBeenCalledTimes(1);
    expect(mockMotion).not.toHaveBeenCalled();
  });
});

it('records rail guidance with telemetry enabled, seals the last partial batch, and ignores callbacks after telemetry is disabled', async () => {
  const s = store(false);
  const rail = createStation(1, {
    line: { transportType: TransportType.Rail },
  });
  s.set(stationAtom, rail);
  const screen = render(
    <Provider store={s}>
      <FxRideWaveform />
    </Provider>
  );
  await act(async () => {});
  expect(mockPressure).not.toHaveBeenCalled();
  await act(async () => {
    s.set(autoModeEnabledAtom, true);
    s.set(tuningState, (prev) => ({ ...prev, telemetryEnabled: true }));
  });
  expect(mockPressure).not.toHaveBeenCalled();
  await act(async () => {
    s.set(
      stationAtom,
      createStation(2, { line: { transportType: TransportType.Bus } })
    );
    s.set(autoModeEnabledAtom, false);
  });
  expect(mockPressure).not.toHaveBeenCalled();
  await act(async () => s.set(stationAtom, rail));
  const first = mockPressure.mock.calls[0][0];
  first({ timestamp: 1.5, pressure: 1002.5 });
  await act(async () => s.set(stationAtom, null));
  expect(mockRemove).toHaveBeenCalledTimes(1);
  const chunk = JSON.parse(db.getString(db.getAllKeys()[0]) ?? 'null');
  expect(chunk.properties).toMatchObject({
    captureId: 'capture',
    sequence: 0,
    final: true,
  });
  expect(JSON.parse(chunk.properties.samples)).toEqual([
    ['pressure', expect.any(Number), 1.5, 1002.5],
  ]);
  db.clearAll();
  await act(async () => s.set(stationAtom, rail));
  const last = mockPressure.mock.calls[1][0];
  last({ timestamp: 2, pressure: 1000 });
  await act(async () =>
    s.set(tuningState, (prev) => ({ ...prev, telemetryEnabled: false }))
  );
  last({ timestamp: 10, pressure: 1010 });
  screen.unmount();
  expect(db.getAllKeys()).toHaveLength(0);
});

it('preserves native timestamps and callback order for all available sensors', async () => {
  mockMotionAvailable = true;
  const s = store();
  s.set(
    stationAtom,
    createStation(1, { line: { transportType: TransportType.Rail } })
  );
  const view = render(
    <Provider store={s}>
      <FxRideWaveform />
    </Provider>
  );
  await act(async () => {});
  const acceleration = { x: 0.2, y: 0, z: 0, timestamp: 10 };
  const accelerationIncludingGravity = {
    x: 0.2,
    y: 0,
    z: 9.8,
    timestamp: 10.01,
  };
  const rotation = { alpha: 1, beta: 2, gamma: 3, timestamp: 9.99 };
  const motion = {
    acceleration,
    accelerationIncludingGravity,
    rotation,
    rotationRate: null,
  };
  mockField.mock.calls[0][0]({ timestamp: 9.9, x: 1, y: 2, z: 3 });
  mockMotion.mock.calls[0][0]({ ...motion, interval: 100, orientation: 0 });
  mockPressure.mock.calls[0][0]({ timestamp: 10.1, pressure: 1001 });
  view.unmount();
  const chunk = JSON.parse(db.getString(db.getAllKeys()[0]) ?? 'null');
  expect(JSON.parse(chunk.properties.samples)).toEqual([
    ['field', expect.any(Number), 9.9, 1, 2, 3],
    ['motion', expect.any(Number), motion],
    ['pressure', expect.any(Number), 10.1, 1001],
  ]);
});

it('retains offline chunks through startup, retries with the original session, and aborts and purges on opt-out', async () => {
  jest.useFakeTimers();
  storage.set(STORAGE_KEYS.TELEMETRY_ENABLED, 'true');
  const oldContext = { ...getTelemetryEventContext(), sessionId: 'original' };
  const capture = recordWaveform('ride', oldContext);
  capture.add(['field', 1000, 1, 1, 2, 3]);
  capture.finish();
  const s = createStore(); // persisted main telemetry has not been hydrated yet.
  send.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  const screen = render(
    <Provider store={s}>
      <FxWaveformUpload baseUrl="test" token="test" />
    </Provider>
  );
  expect(db.getAllKeys()).toHaveLength(1);
  expect(send).not.toHaveBeenCalled();
  await act(async () =>
    s.set(tuningState, (prev) => ({ ...prev, telemetryEnabled: true }))
  );
  expect(db.getAllKeys()).toHaveLength(1);
  await act(async () => jest.advanceTimersByTime(10_000));
  expect(db.getAllKeys()).toHaveLength(0);
  expect(send.mock.calls[1][2]).toMatchObject({
    timestamp: 1000,
    context: oldContext,
  });
  expect(send.mock.calls[0][2]).toEqual(send.mock.calls[1][2]);
  let finish: ((value: boolean) => void) | undefined;
  send.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      })
  );
  const second = recordWaveform('second', oldContext);
  second.add(['pressure', 3100, 3, 995]);
  second.finish();
  await act(async () => jest.advanceTimersByTime(10_000));
  const signal = send.mock.calls[2][3];
  await act(async () => {
    storage.set(STORAGE_KEYS.TELEMETRY_ENABLED, 'false');
    s.set(tuningState, (prev) => ({ ...prev, telemetryEnabled: false }));
  });
  expect(signal?.aborted).toBe(true);
  expect(db.getAllKeys()).toHaveLength(0);
  await act(async () => finish?.(true));
  screen.unmount();
});

it('delivers later batches even if the server refuses to acknowledge the first one', async () => {
  jest.useFakeTimers();
  const s = store();
  const recording = recordWaveform('ride', getTelemetryEventContext());
  recording.add(['pressure', 0, 0, 1000]);
  recording.add(['pressure', 10000, 10, 1001]);
  recording.add(['pressure', 11000, 11, 1002]);
  recording.finish();
  send.mockImplementation(
    async (_url, _token, chunk) => chunk.properties.sequence === 1
  );
  const view = render(
    <Provider store={s}>
      <FxWaveformUpload baseUrl="test" token="test" />
    </Provider>
  );
  await act(async () => {});
  await act(async () => jest.advanceTimersByTime(10_000));
  expect(send.mock.calls.map((call) => call[2].properties.sequence)).toEqual([
    0, 1, 0,
  ]);
  expect(db.getAllKeys()).toHaveLength(1);
  view.unmount();
});

it('bounds offline storage to 360 batches and preserves gaps through sequence numbers', () => {
  const r = recordWaveform('ride', getTelemetryEventContext());
  for (let i = 0; i < 362; i++) {
    r.add(['pressure', i * 12_000, i * 12, 1000]);
    r.add(['pressure', i * 12_000 + 10_000, i * 12 + 10, 1001]);
  }
  r.finish();
  const sequences = db
    .getAllKeys()
    .map((k) => JSON.parse(db.getString(k) ?? 'null').properties.sequence)
    .sort((a, b) => a - b);
  expect(sequences).toHaveLength(360);
  expect(sequences[0]).toBe(3);
  expect(sequences.at(-1)).toBe(362);
});

it('acquires and releases Android background locks for motion, magnetometer, and barometer while tracking', async () => {
  const motionModule = { setRideBackgroundEnabled: jest.fn() };
  const magnetometerModule = { setRideBackgroundEnabled: jest.fn() };
  const barometerModule = { setRideBackgroundEnabled: jest.fn() };
  const motionSpy = jest
    .spyOn(androidRideMotion, 'getAndroidRideMotion')
    .mockReturnValue(motionModule);
  const magSpy = jest
    .spyOn(androidRideMotion, 'getAndroidRideMagnetometer')
    .mockReturnValue(magnetometerModule);
  const baroSpy = jest
    .spyOn(androidRideMotion, 'getAndroidRideBarometer')
    .mockReturnValue(barometerModule);
  const s = store();
  s.set(backgroundLocationTrackingAtom, true);
  s.set(
    stationAtom,
    createStation(1, { line: { transportType: TransportType.Rail } })
  );
  mockMotionAvailable = true;
  const view = render(
    <Provider store={s}>
      <FxRideWaveform />
    </Provider>
  );
  let unmounted = false;
  try {
    await act(async () => {});
    expect(motionModule.setRideBackgroundEnabled.mock.calls).toEqual([[true]]);
    expect(magnetometerModule.setRideBackgroundEnabled.mock.calls).toEqual([
      [true],
    ]);
    expect(barometerModule.setRideBackgroundEnabled.mock.calls).toEqual([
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
    expect(barometerModule.setRideBackgroundEnabled.mock.calls).toEqual([
      [true],
      [false],
    ]);
  } finally {
    if (!unmounted) view.unmount();
    motionSpy.mockRestore();
    magSpy.mockRestore();
    baroSpy.mockRestore();
  }
});

it('releases already-acquired Android background locks if a later sensor acquisition throws', () => {
  const motionModule = { setRideBackgroundEnabled: jest.fn() };
  const magnetometerModule = {
    setRideBackgroundEnabled: jest.fn(() => {
      throw new Error('magnetometer bridge failure');
    }),
  };
  const barometerModule = { setRideBackgroundEnabled: jest.fn() };
  const motionSpy = jest
    .spyOn(androidRideMotion, 'getAndroidRideMotion')
    .mockReturnValue(motionModule);
  const magSpy = jest
    .spyOn(androidRideMotion, 'getAndroidRideMagnetometer')
    .mockReturnValue(magnetometerModule);
  const baroSpy = jest
    .spyOn(androidRideMotion, 'getAndroidRideBarometer')
    .mockReturnValue(barometerModule);
  const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
  const s = store();
  s.set(backgroundLocationTrackingAtom, true);
  s.set(
    stationAtom,
    createStation(1, { line: { transportType: TransportType.Rail } })
  );
  mockMotionAvailable = true;
  try {
    expect(() =>
      render(
        <Provider store={s}>
          <FxRideWaveform />
        </Provider>
      )
    ).toThrow('magnetometer bridge failure');
    expect(motionModule.setRideBackgroundEnabled.mock.calls).toEqual([
      [true],
      [false],
    ]);
    expect(barometerModule.setRideBackgroundEnabled).not.toHaveBeenCalled();
  } finally {
    errorSpy.mockRestore();
    motionSpy.mockRestore();
    magSpy.mockRestore();
    baroSpy.mockRestore();
  }
});
