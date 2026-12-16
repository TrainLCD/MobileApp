import { createStore } from 'jotai';
import type { TrainType } from '~/@types/graphql';
import { trainTypeAtom } from '~/store/atoms/navigation';
import tuningState from '~/store/atoms/tuning';
import { observeRide } from './rideObservation';

jest.mock('~/utils/telemetryConfig', () => ({
  isTelemetryEnabledByBuild: true,
}));
jest.mock('expo-crypto', () => ({ randomUUID: () => 'test-ride' }));
jest.mock('expo-device', () => ({ isDevice: true }));
jest.mock('expo-application', () => ({
  nativeApplicationVersion: '1',
  nativeBuildVersion: '2',
}));

test('sends the occurrence time, service, provenance and mark to the interaction endpoint with consent', async () => {
  const store = createStore();
  const fetch = jest.spyOn(global, 'fetch').mockResolvedValue({
    ok: true,
    json: async () => ({
      data: { sendInteractionEvent: { sessionId: 'test-ride' } },
    }),
  } as Response);
  try {
    const mark = () =>
      observeRide(
        store,
        'actual_departure',
        1700000000100,
        { stationId: 123, source: 'recorder_tap' },
        'https://example.test',
        'fixture'
      );
    mark();
    expect(fetch).not.toHaveBeenCalled();
    store.set(tuningState, (old) => ({ ...old, telemetryEnabled: true }));
    store.set(trainTypeAtom, { typeId: 8, groupId: 12 } as TrainType);
    mark();
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, request] = fetch.mock.calls[0];
    expect(url).toBe('https://example.test/graphql');
    expect(JSON.parse(String(request?.body)).variables.input).toMatchObject({
      eventName: 'ride_observation',
      timestamp: 1700000000100,
      properties: {
        kind: 'actual_departure',
        stationId: 123,
        source: 'recorder_tap',
        physicalDevice: true,
        selectedTrainGroupId: 12,
        selectedTrainTypeId: 8,
        imuEnabled: false,
        magneticPreference: true,
        autoMode: false,
        recording: false,
      },
    });
    store.set(tuningState, (old) => ({ ...old, telemetryEnabled: false }));
    mark();
    expect(fetch).toHaveBeenCalledTimes(1);
  } finally {
    fetch.mockRestore();
  }
});

test.each([false, true])(
  'a retry preserves the reading and respects consent withdrawal (%s)',
  async (revoke) => {
    jest.useFakeTimers();
    const store = createStore();
    store.set(tuningState, (old) => ({ ...old, telemetryEnabled: true }));
    const fetch = jest
      .spyOn(global, 'fetch')
      .mockResolvedValueOnce({ ok: false, status: 503 } as Response)
      .mockResolvedValue({
        ok: true,
        json: async () => ({
          data: { sendInteractionEvent: { sessionId: 'test-ride' } },
        }),
      } as Response);
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const pending = observeRide(
        store,
        'display',
        123,
        { state: 'CURRENT', stationId: 1 },
        'https://example.test',
        'fixture'
      );
      await jest.advanceTimersByTimeAsync(100);
      if (revoke) {
        store.set(tuningState, (old) => ({ ...old, telemetryEnabled: false }));
        store.set(tuningState, (old) => ({ ...old, telemetryEnabled: true }));
      }
      await jest.advanceTimersByTimeAsync(1500);
      await pending;
      expect(fetch).toHaveBeenCalledTimes(revoke ? 1 : 2);
      if (!revoke)
        expect(fetch.mock.calls[1][1]?.body).toEqual(
          fetch.mock.calls[0][1]?.body
        );
    } finally {
      error.mockRestore();
      fetch.mockRestore();
      jest.useRealTimers();
    }
  }
);
