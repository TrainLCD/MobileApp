import { act, renderHook } from '@testing-library/react-native';
import { Platform } from 'react-native';
import {
  getBackgroundHeartbeatStartDelay,
  getMaxPermitAccuracy,
  subscribeRemoteConfig,
} from '~/lib/remoteConfig';
import {
  LOCATION_BACKGROUND_HEARTBEAT_START_DELAY,
  LOCATION_HEARTBEAT_MAX_PENDING,
  LOCATION_HEARTBEAT_STALE_THRESHOLD,
  LOCATION_TASK_OPTIONS,
  LOCATION_TASK_OPTIONS_POWER_SAVING,
  LOCATION_WATCH_OPTIONS,
  LOCATION_WATCH_OPTIONS_POWER_SAVING,
} from '../constants';
import { useLocationProfile } from './useLocationProfile';

jest.mock('~/lib/remoteConfig', () => ({
  getBackgroundHeartbeatStartDelay: jest.fn(() => 10000),
  getMaxPermitAccuracy: jest.fn(() => 1500),
  subscribeRemoteConfig: jest.fn(() => () => {}),
}));

let mockSystemLowPowerMode = false;
jest.mock('expo-battery', () => ({
  useLowPowerMode: () => mockSystemLowPowerMode,
}));

jest.mock('~/store/atoms/battery', () => ({
  powerSavingLocationEnabledAtom: {
    toString: () => 'powerSavingLocationEnabledAtom',
  },
}));

let mockPowerSavingLocationEnabled = false;
jest.mock('jotai', () => ({
  ...jest.requireActual('jotai'),
  useAtomValue: jest.fn((atom: unknown) => {
    if (String(atom) === 'powerSavingLocationEnabledAtom') {
      return mockPowerSavingLocationEnabled;
    }
    return undefined;
  }),
}));

describe('useLocationProfile', () => {
  beforeEach(() => {
    mockPowerSavingLocationEnabled = false;
    mockSystemLowPowerMode = false;
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  it('既定では通常プロファイルを返す', () => {
    const { result } = renderHook(() => useLocationProfile());

    expect(result.current.powerSavingEnabled).toBe(false);
    expect(result.current.watchOptions).toBe(LOCATION_WATCH_OPTIONS);
    expect(result.current.taskOptions).toEqual(
      Platform.OS === 'ios'
        ? {
            ...LOCATION_TASK_OPTIONS,
            trainLCDAcknowledgeMovingFix: true,
            trainLCDBypassBackgroundDistanceFilter: false,
            trainLCDBackgroundHeartbeatInterval:
              LOCATION_HEARTBEAT_STALE_THRESHOLD,
            trainLCDBackgroundHeartbeatTimeout: LOCATION_HEARTBEAT_MAX_PENDING,
            trainLCDBackgroundHeartbeatStartDelay:
              LOCATION_BACKGROUND_HEARTBEAT_START_DELAY,
            trainLCDBackgroundHeartbeatMaxAccuracy: getMaxPermitAccuracy(),
          }
        : LOCATION_TASK_OPTIONS
    );
  });

  // 「バッテリー」設定のトグルと端末の省電力モードは、どちらか一方でも有効なら
  // 省電力プロファイルへ切り替わる。
  it.each([
    ['「バッテリー」設定の省電力測位', 'setting'],
    ['端末の省電力モード', 'system'],
  ] as const)('%s が有効なら省電力プロファイルを返す', (_label, kind) => {
    if (kind === 'setting') {
      mockPowerSavingLocationEnabled = true;
    } else {
      mockSystemLowPowerMode = true;
    }

    const { result } = renderHook(() => useLocationProfile());

    expect(result.current.powerSavingEnabled).toBe(true);
    expect(result.current.watchOptions).toBe(
      LOCATION_WATCH_OPTIONS_POWER_SAVING
    );
    expect(result.current.taskOptions).toBe(LOCATION_TASK_OPTIONS_POWER_SAVING);
  });

  it('リモート設定の許容精度が更新されたら背景タスクへ反映する', () => {
    Platform.OS = 'ios';
    let notify: (() => void) | undefined;
    jest.mocked(subscribeRemoteConfig).mockImplementationOnce((listener) => {
      notify = listener;
      return () => {};
    });
    const { result } = renderHook(() => useLocationProfile());
    const initial = result.current.taskOptions;
    jest.mocked(getMaxPermitAccuracy).mockReturnValue(3000);
    act(() => notify?.());
    expect(result.current.taskOptions).not.toBe(initial);
    expect(result.current.taskOptions).toMatchObject({
      trainLCDBackgroundHeartbeatMaxAccuracy: 3000,
      trainLCDBackgroundHeartbeatStartDelay: 10000,
      trainLCDBackgroundHeartbeatInterval: 10000,
      trainLCDBackgroundHeartbeatTimeout: 30000,
    });
    jest.mocked(getMaxPermitAccuracy).mockReturnValue(1500);
  });

  it('起動後に取得した補完開始待ちをiOSの通常タスクに反映する', () => {
    Platform.OS = 'ios';
    const listeners = new Set<() => void>();
    jest.mocked(subscribeRemoteConfig).mockImplementation((listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    });
    const { result } = renderHook(() => useLocationProfile());
    jest.mocked(getBackgroundHeartbeatStartDelay).mockReturnValue(20000);
    act(() => {
      for (const notify of listeners) notify();
    });
    expect(result.current.taskOptions).toMatchObject({
      trainLCDBackgroundHeartbeatStartDelay: 20000,
      trainLCDBackgroundHeartbeatInterval: 10000,
      trainLCDBackgroundHeartbeatTimeout: 30000,
    });
    jest.mocked(getBackgroundHeartbeatStartDelay).mockReturnValue(10000);
  });

  // 呼び出し側(useStartBackgroundLocationUpdates)はこの返り値をeffect依存に置く。
  // 再レンダーのたびに参照が変わると、測位タスクの停止→再開が毎回走る。
  it('再レンダーしても同じ参照を返す', () => {
    const { result, rerender } = renderHook(() => useLocationProfile());
    const firstWatch = result.current.watchOptions;
    const firstTask = result.current.taskOptions;

    rerender({});

    expect(result.current.watchOptions).toBe(firstWatch);
    expect(result.current.taskOptions).toBe(firstTask);
  });
});

const originalOS = Platform.OS;
afterEach(() => {
  Platform.OS = originalOS;
});
it.each(['ios', 'android'] as const)(
  '%sで通常測位と省電力測位を往復しても距離制限を維持する',
  (os) => {
    Platform.OS = os;
    mockPowerSavingLocationEnabled = false;
    mockSystemLowPowerMode = false;
    const { result, rerender } = renderHook(() => useLocationProfile());
    const normal = result.current.taskOptions;
    expect(normal).toEqual(
      os === 'ios'
        ? {
            ...LOCATION_TASK_OPTIONS,
            trainLCDAcknowledgeMovingFix: true,
            trainLCDBypassBackgroundDistanceFilter: false,
            trainLCDBackgroundHeartbeatInterval:
              LOCATION_HEARTBEAT_STALE_THRESHOLD,
            trainLCDBackgroundHeartbeatTimeout: LOCATION_HEARTBEAT_MAX_PENDING,
            trainLCDBackgroundHeartbeatStartDelay:
              LOCATION_BACKGROUND_HEARTBEAT_START_DELAY,
            trainLCDBackgroundHeartbeatMaxAccuracy: getMaxPermitAccuracy(),
          }
        : LOCATION_TASK_OPTIONS
    );
    rerender({});
    expect(result.current.taskOptions).toBe(normal);
    mockSystemLowPowerMode = true;
    rerender({});
    expect(result.current.taskOptions).toBe(LOCATION_TASK_OPTIONS_POWER_SAVING);
    mockSystemLowPowerMode = false;
    rerender({});
    expect(result.current.taskOptions).toBe(normal);
  }
);
