import { render } from '@testing-library/react-native';
import { createStore, Provider } from 'jotai';
import { storage } from '~/lib/storage';
import { imuShadowEnabledAtom } from '~/store/atoms/imuShadow';
import tuningState from '~/store/atoms/tuning';
import { FxImuSettingsTelemetry } from './FxImuSettingsTelemetry';

jest.mock('~/utils/telemetryConfig', () => ({
  isTelemetryEnabledByBuild: true,
}));
jest.mock('expo-crypto', () => ({ randomUUID: () => 'session-one' }));
jest.mock('expo-application', () => ({
  nativeApplicationVersion: '1',
  nativeBuildVersion: '2',
}));
jest.mock('expo-device', () => ({ modelName: 'fixture' }));

test('records observed settings on consent and changes, including a fresh point after a gap', () => {
  const store = createStore();
  const consent = (telemetryEnabled: boolean) =>
    store.set(tuningState, (old) => ({ ...old, telemetryEnabled }));
  storage.set('@TrainLCD:imuMagneticGuidance', 'false');
  const send = jest.spyOn(global, 'fetch').mockResolvedValue({
    ok: true,
    json: async () => ({
      data: { sendInteractionEvent: { sessionId: 'session-one' } },
    }),
  } as Response);
  try {
    render(
      <Provider store={store}>
        <FxImuSettingsTelemetry baseUrl="https://example.test" token="events" />
      </Provider>
    );
    expect(send).not.toHaveBeenCalled();
    consent(true);
    store.set(imuShadowEnabledAtom, true);
    consent(false);
    store.set(imuShadowEnabledAtom, false);
    expect(send).toHaveBeenCalledTimes(2);
    consent(true);
    const inputs = send.mock.calls.map(
      ([, request]) => JSON.parse(String(request?.body)).variables.input
    );
    expect(inputs.map((input) => input.properties)).toEqual([
      {
        imuEnabled: false,
        magneticPreference: true,
        magneticEnabled: false,
        reason: 'initial',
        sequence: 1,
      },
      {
        imuEnabled: true,
        magneticPreference: true,
        magneticEnabled: true,
        reason: 'change',
        sequence: 2,
      },
      {
        imuEnabled: false,
        magneticPreference: true,
        magneticEnabled: false,
        reason: 'initial',
        sequence: 3,
      },
    ]);
    for (const input of inputs)
      expect(input).toMatchObject({
        eventName: 'imu_settings_observed',
        sessionId: 'session-one',
        timestamp: expect.any(Number),
      });
  } finally {
    send.mockRestore();
    storage.remove('@TrainLCD:imuMagneticGuidance');
  }
});
