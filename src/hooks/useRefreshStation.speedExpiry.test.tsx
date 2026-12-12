import { act, renderHook } from '@testing-library/react-native';
import { useLowPowerMode } from 'expo-battery';
import { createStore, Provider } from 'jotai';
import { TransportType } from '~/@types/graphql';
import { LOCATION_DISTANCE_INTERVAL } from '~/constants/location';
import { powerSavingLocationEnabledAtom } from '~/store/atoms/battery';
import { selectedLineAtom } from '~/store/atoms/line';
import { locationAtom } from '~/store/atoms/location';
import {
  autoModeEnabledAtom,
  enabledLanguagesAtom,
  headerStateAtom,
  stationForHeaderAtom,
} from '~/store/atoms/navigation';
import notifyState from '~/store/atoms/notify';
import {
  arrivedAtom,
  currentStationVisitAtom,
  selectedBoundAtom,
  selectedDirectionAtom,
  stationAtom,
  stationsAtom,
} from '~/store/atoms/station';
import { setI18nConfig, translate } from '~/translation';
import { getLocationHeartbeatStats } from '~/utils/locationHeartbeatStats';
import sendNotificationAsync from '~/utils/native/ios/sensitiveNotificationMoudle';
import { createStation } from '~/utils/test/factories';
import { useLocationHeartbeat } from './useLocationHeartbeat';
import { useManualCurrentStation } from './useManualCurrentStation';
import { useRefreshStation } from './useRefreshStation';
import { useTransitionHeaderState } from './useTransitionHeaderState';

jest.mock('expo-battery', () => ({ useLowPowerMode: jest.fn(() => false) }));
jest.mock('./useIsAppForeground', () => ({ useIsAppForeground: () => true }));
jest.mock('~/utils/native/ios/sensitiveNotificationMoudle', () => ({
  __esModule: true,
  default: jest.fn(async () => {}),
}));

beforeAll(setI18nConfig);
beforeEach(() => jest.useFakeTimers());
afterEach(() => {
  jest.useRealTimers();
  jest.clearAllMocks();
  jest.mocked(useLowPowerMode).mockReturnValue(false);
});

function setup() {
  const store = createStore();
  const stations = [1, 2, 3].map((id) =>
    createStation(id, {
      latitude: id / 50,
      longitude: 0,
      line: { transportType: TransportType.Rail },
    })
  );
  const [origin, stop, bound] = stations;
  store.set(stationsAtom, stations);
  store.set(selectedLineAtom, origin.line ?? null);
  store.set(stationAtom, origin);
  store.set(selectedBoundAtom, bound);
  store.set(selectedDirectionAtom, 'INBOUND');
  store.set(enabledLanguagesAtom, ['JA']);
  store.set(notifyState, {
    targetStationIds: [2],
    wrongDirectionNotifyEnabled: false,
  });
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <Provider store={store}>{children}</Provider>
  );
  const { result, unmount } = renderHook(
    () => {
      useRefreshStation();
      useTransitionHeaderState();
      return useManualCurrentStation();
    },
    { wrapper }
  );
  const tick = (ms: number) => act(() => jest.advanceTimersByTime(ms));
  const fix = (latitude: number, speed: number, timestamp = Date.now()) =>
    act(() =>
      store.set(locationAtom, {
        timestamp,
        coords: {
          latitude,
          longitude: 0,
          accuracy: 8,
          speed,
          altitude: null,
          altitudeAccuracy: null,
          heading: null,
        },
      })
    );
  const arrivals = () =>
    jest
      .mocked(sendNotificationAsync)
      .mock.calls.filter(
        ([message]) =>
          message.body ===
          translate('notificationArrived', { station: 'Station2' })
      );
  fix(0.02, 0);
  tick(16_000);
  fix(0.036, 14.63);
  tick(3000);
  expect(store.get(headerStateAtom)).toBe('ARRIVING');
  return { store, origin, stop, fix, tick, arrivals, wrapper, result, unmount };
}

it.each(['setting', 'system'])(
  'iOSの省電力中（%s）に補完測位なしで停車を反映し、到着通知を一度だけ送る',
  (mode) => {
    const { store, origin, stop, fix, tick, arrivals, wrapper } = setup();
    expect(LOCATION_DISTANCE_INTERVAL).toBe(10);
    store.set(powerSavingLocationEnabledAtom, mode === 'setting');
    jest.mocked(useLowPowerMode).mockReturnValue(mode === 'system');
    renderHook(useLocationHeartbeat, { wrapper });
    expect(getLocationHeartbeatStats().state).toBe('power-saving');

    // 10 m動かず停車し、次の測位が届かない。配信が遅れた分は待ち時間から引く。
    const timestamp = Date.now() - 1999.5;
    fix(0.03997, 3, timestamp);
    const lastFix = store.get(locationAtom);
    tick(8000);
    expect(store.get(arrivedAtom)).toBe(false);
    expect(store.get(stationAtom)).toBe(origin);
    expect(arrivals()).toHaveLength(0);
    tick(1);
    expect(store.get(arrivedAtom)).toBe(true);
    expect(store.get(stationAtom)).toBe(stop);
    expect(store.get(stationForHeaderAtom)).toBe(stop);
    expect(store.get(headerStateAtom)).toBe('CURRENT');
    expect(store.get(currentStationVisitAtom)?.timestamp).toBe(timestamp);
    expect(store.get(locationAtom)).toBe(lastFix);
    expect(arrivals()).toHaveLength(1);

    tick(16_000);
    fix(0.042, 0);
    expect(store.get(arrivedAtom)).toBe(true);
    expect(arrivals()).toHaveLength(1);
    tick(1000);
    fix(0.048, 10);
    expect(store.get(arrivedAtom)).toBe(false);
    expect(store.get(stationAtom)).toBe(stop);
  }
);

it('圏内で減速が続く間は最新の測位から10秒を超えるまで到着を保留する', () => {
  const { store, fix, tick } = setup();
  fix(0.0395, 4.9);
  tick(6000);
  fix(0.03995, 1.51);
  tick(4001);
  expect(store.get(arrivedAtom)).toBe(false);
  tick(5999);
  expect(store.get(arrivedAtom)).toBe(false);
  tick(1);
  expect(store.get(arrivedAtom)).toBe(true);
});

it('停車速度の測位が先に届いたら即座に到着し、古い期限で停車の猶予を延ばさない', () => {
  const { store, fix, tick, arrivals } = setup();
  fix(0.0398, 3);
  tick(3000);
  fix(0.04, 1.5);
  expect(store.get(arrivedAtom)).toBe(true);
  expect(arrivals()).toHaveLength(1);
  tick(7001);
  tick(9000);
  fix(0.048, 10);
  expect(store.get(arrivedAtom)).toBe(false);
  expect(arrivals()).toHaveLength(1);
});

it('走行中の測位で保留を更新した後は配信が途絶えても到着を確定しない（#7675）', () => {
  const { store, fix, tick, arrivals } = setup();
  fix(0.039, 3);
  tick(2000);
  fix(0.0395, 14.63);
  tick(19_000);
  expect(store.get(arrivedAtom)).toBe(false);
  fix(0.0398, 5);
  tick(17_000);
  expect(store.get(arrivedAtom)).toBe(false);
  expect(arrivals()).toHaveLength(0);
  fix(0.04, 0.4);
  expect(store.get(arrivedAtom)).toBe(true);
  expect(arrivals()).toHaveLength(1);
});

it.each(['outside', 'manual', 'simulation', 'unmount'])(
  '保留中の測位を使えなくなったら時間が経っても到着させない（%s）',
  (reason) => {
    const { store, origin, fix, tick, arrivals, result, unmount } = setup();
    if (reason === 'simulation')
      act(() => store.set(autoModeEnabledAtom, true));
    fix(0.03997, 3);
    tick(3000);
    if (reason === 'outside') fix(0.043, 3);
    if (reason === 'manual') act(() => result.current.selectStation(origin));
    if (reason === 'unmount') unmount();
    tick(12_000);
    expect(store.get(stationAtom)).toBe(origin);
    expect(store.get(arrivedAtom)).toBe(false);
    expect(arrivals()).toHaveLength(0);
  }
);
