import { render } from '@testing-library/react-native';
import { createStore, Provider } from 'jotai';
import { STORAGE_KEYS } from '~/constants/storage';
import { storage } from '~/lib/storage';
import {
  imuMagneticGuidanceAtom,
  imuShadowEnabledAtom,
} from '~/store/atoms/imuShadow';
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
  storage.set(STORAGE_KEYS.IMU_MAGNETIC_GUIDANCE, 'true');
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
    store.set(imuMagneticGuidanceAtom, false);
    consent(false);
    store.set(imuShadowEnabledAtom, false);
    store.set(imuMagneticGuidanceAtom, true);
    expect(send).toHaveBeenCalledTimes(3);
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
        imuEnabled: true,
        magneticPreference: false,
        magneticEnabled: false,
        reason: 'change',
        sequence: 3,
      },
      {
        imuEnabled: false,
        magneticPreference: true,
        magneticEnabled: false,
        reason: 'initial',
        sequence: 4,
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
    storage.remove(STORAGE_KEYS.IMU_MAGNETIC_GUIDANCE);
  }
});
