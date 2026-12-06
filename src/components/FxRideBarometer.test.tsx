import { act, render } from '@testing-library/react-native';
import { createStore, Provider } from 'jotai';
import {
  barometerObservationAtom,
  barometerWindowAtom,
  imuShadowEnabledAtom,
} from '~/store/atoms/imuShadow';
import { stationAtom } from '~/store/atoms/station';
import { consoleLogOptInAtom } from '~/store/atoms/telemetry';
import tuningState from '~/store/atoms/tuning';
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
