import { act, render } from '@testing-library/react-native';
import { createStore, Provider } from 'jotai';
import * as androidRideMotion from '~/lib/androidRideMotion';
import {
  barometerObservationAtom,
  barometerWindowAtom,
  imuShadowEnabledAtom,
} from '~/store/atoms/imuShadow';
import { backgroundLocationTrackingAtom } from '~/store/atoms/location';
import { stationAtom } from '~/store/atoms/station';
import { consoleLogOptInAtom } from '~/store/atoms/telemetry';
import tuningState from '~/store/atoms/tuning';
import * as monotonicNowModule from '~/utils/monotonicNow';
import { createStation } from '~/utils/test/factories';
import { FxRideBarometer } from './FxRideBarometer';

jest.mock('@react-navigation/native', () => ({ useIsFocused: () => true }));
jest.mock('~/hooks/useIsAppActive', () => ({ useIsAppActive: () => true }));
jest.mock('~/utils/telemetryConfig', () => ({
  isTelemetryEnabledByBuild: true,
}));
jest.mock('expo-crypto', () => ({ randomUUID: () => 'test-ride' }));
const mockRemove = jest.fn();
let mockReceive:
  | ((row: { timestamp: number; pressure: number }) => void)
  | undefined;
jest.mock('expo-sensors', () => ({
  Barometer: {
    isAvailableAsync: async () => true,
    setUpdateInterval: jest.fn(),
    addListener: (cb: typeof mockReceive) => {
      mockReceive = cb;
      return { remove: mockRemove };
    },
  },
}));
it('records real samples on ride telemetry alone and ignores late deliveries after opting out', async () => {
  const store = createStore();
  store.set(stationAtom, createStation(1));
  for (const opt of [
    barometerObservationAtom,
    consoleLogOptInAtom,
    imuShadowEnabledAtom,
  ])
    expect(store.get(opt)).toBe(false);
  const consent = (telemetryEnabled: boolean) =>
    store.set(tuningState, (prev) => ({ ...prev, telemetryEnabled }));
  const send = jest.spyOn(global, 'fetch').mockResolvedValue({
    ok: true,
    json: async () => ({
      data: { sendInteractionEvent: { sessionId: 'test-ride' } },
    }),
  } as Response);
  const view = render(
    <Provider store={store}>
      <FxRideBarometer baseUrl="https://example.test" token="test" />
    </Provider>
  );
  try {
    expect(store.get(barometerWindowAtom)).toBeNull();
    await act(async () => consent(true));
    expect(mockReceive).toBeDefined();
    await act(async () => mockReceive?.({ timestamp: 81, pressure: 1001.25 }));
    expect(send).toHaveBeenCalledTimes(1);
    const body = JSON.parse(String(send.mock.calls[0][1]?.body)).variables
      .input;
    expect(body).toMatchObject({
      eventName: 'barometer_observed',
      properties: {
        sampleSensorMs: 81000,
        pressureHpa: 1001.25,
        rangeHpa: null,
        status: 'WARMING',
      },
    });
    await act(async () => consent(false));
    expect(mockRemove).toHaveBeenCalledTimes(1);
    expect(store.get(barometerWindowAtom)).toBeNull();
    mockReceive?.({ timestamp: 82, pressure: 1001.5 });
    expect(send).toHaveBeenCalledTimes(1);
  } finally {
    view.unmount();
    send.mockRestore();
  }
});

it('resumes delivery after a stalled request and cancels the active request on unmount', async () => {
  jest.useFakeTimers();
  const store = createStore();
  store.set(stationAtom, createStation(1));
  store.set(tuningState, (prev) => ({ ...prev, telemetryEnabled: true }));
  const send = jest
    .spyOn(global, 'fetch')
    .mockImplementation(() => new Promise<Response>(() => {}));
  const view = render(
    <Provider store={store}>
      <FxRideBarometer baseUrl="https://example.test" token="test" />
    </Provider>
  );
  try {
    await act(async () => {});
    mockReceive?.({ timestamp: 81, pressure: 1001.25 });
    mockReceive?.({ timestamp: 82, pressure: 1001.26 });
    expect(send).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(30000);
    expect(send.mock.calls[0][1]?.signal?.aborted).toBe(true);
    mockReceive?.({ timestamp: 112, pressure: 1001.3 });
    expect(send).toHaveBeenCalledTimes(2);
  } finally {
    view.unmount();
    const latest = send.mock.lastCall?.[1]?.signal;
    send.mockRestore();
    jest.useRealTimers();
    expect(latest?.aborted).toBe(true);
  }
});

it('acquires and releases Android background barometer mode while tracking', async () => {
  const barometerModule = { setRideBackgroundEnabled: jest.fn() };
  const spy = jest
    .spyOn(androidRideMotion, 'getAndroidRideBarometer')
    .mockReturnValue(barometerModule);
  const store = createStore();
  store.set(stationAtom, createStation(1));
  store.set(imuShadowEnabledAtom, true);
  store.set(barometerObservationAtom, true);
  store.set(backgroundLocationTrackingAtom, true);
  const view = render(
    <Provider store={store}>
      <FxRideBarometer baseUrl="https://example.test" token="test" />
    </Provider>
  );
  try {
    await act(async () => {});
    expect(barometerModule.setRideBackgroundEnabled.mock.calls).toEqual([
      [true],
    ]);
    await act(async () => store.set(barometerObservationAtom, false));
    expect(barometerModule.setRideBackgroundEnabled.mock.calls).toEqual([
      [true],
      [false],
    ]);
  } finally {
    view.unmount();
    spy.mockRestore();
  }
});

it('aborts a stalled barometer telemetry request from subsequent samples even when timers do not fire', async () => {
  let clockMs = 1000;
  const clockSpy = jest
    .spyOn(monotonicNowModule, 'monotonicNow')
    .mockImplementation(() => clockMs);
  const timerSpy = jest
    .spyOn(global, 'setTimeout')
    .mockImplementation((() => 0) as unknown as typeof setTimeout);
  const send = jest
    .spyOn(global, 'fetch')
    .mockImplementation(() => new Promise<Response>(() => {}));
  const store = createStore();
  store.set(stationAtom, createStation(1));
  store.set(tuningState, (prev) => ({ ...prev, telemetryEnabled: true }));
  const view = render(
    <Provider store={store}>
      <FxRideBarometer baseUrl="https://example.test" token="test" />
    </Provider>
  );
  try {
    await act(async () => {});
    mockReceive?.({ timestamp: 81, pressure: 1001.25 });
    expect(send).toHaveBeenCalledTimes(1);
    clockMs = 31_000;
    mockReceive?.({ timestamp: 111, pressure: 1001.3 });
    expect(send.mock.calls[0][1]?.signal?.aborted).toBe(true);
    expect(send).toHaveBeenCalledTimes(2);
  } finally {
    view.unmount();
    send.mockRestore();
    timerSpy.mockRestore();
    clockSpy.mockRestore();
  }
});
