import { act, renderHook } from '@testing-library/react-native';
import { scheduleNotificationAsync } from 'expo-notifications';
import { createStore, Provider } from 'jotai';
import { AppState, Platform } from 'react-native';
import { type TrainType, TransportType } from '~/@types/graphql';
import { FxRideTrace } from '~/components/FxRideTrace';
import { gpsGeometry } from '~/lib/gpsRust';
import { rideGuidanceAtom } from '~/lib/rideGuidance/engine';
import { heldAnswers } from '~/lib/rideGuidance/queries';
import { configuredMode } from '~/lib/rideGuidance/session';
import { received, withReceipt } from '~/lib/rideGuidance/timing';
import { selectedLineAtom } from '~/store/atoms/line';
import { effectiveThresholdsAtom, locationAtom } from '~/store/atoms/location';
import {
  autoModeEnabledAtom,
  stationForHeaderAtom,
  trainTypeAtom,
} from '~/store/atoms/navigation';
import notifyState from '~/store/atoms/notify';
import speechState from '~/store/atoms/speech';
import {
  approachingAtom,
  arrivedAtom,
  confirmedApproachingStationAtom,
  currentStationVisitAtom,
  observeStationVisitAtom,
  selectedBoundAtom,
  selectedDirectionAtom,
  stationAtom,
  stationsAtom,
} from '~/store/atoms/station';
import { lastStationVisitFixAtom } from '~/store/atoms/stationVisitFix';
import tuningState from '~/store/atoms/tuning';
import wrongDirectionAtom from '~/store/atoms/wrongDirection';
import { setI18nConfig, translate } from '~/translation';
import * as interaction from '~/utils/interactionTelemetry';
import sendNotificationAsync from '~/utils/native/ios/sensitiveNotificationMoudle';
import * as observations from '~/utils/rideObservation';
import * as telemetryConfig from '~/utils/telemetryConfig';
import { createStation } from '~/utils/test/factories';
import type {
  SpeechEngineCallbacks,
  SpeechEngineRequest,
} from './tts/speechEngine';
import { useDisplayCurrentStation } from './useDisplayCurrentStation';
import { useDisplayNextStation } from './useDisplayNextStation';
import { useManualCurrentStation } from './useManualCurrentStation';
import { useRefreshStation } from './useRefreshStation';
import { useStoppingState } from './useStoppingState';
import { useTTS } from './useTTS';
import { useWrongDirectionDetectorEffect } from './useWrongDirectionDetector';

jest.mock('@react-navigation/native', () => ({ useIsFocused: () => true }));
jest.mock('~/utils/native/ios/sensitiveNotificationMoudle', () => ({
  __esModule: true,
  default: jest.fn(async () => {}),
}));
jest.mock('expo-notifications', () => ({
  setNotificationHandler: jest.fn(),
  scheduleNotificationAsync: jest.fn(),
}));

const mockSpeechEngine = {
  speak: jest.fn(
    (_request: SpeechEngineRequest, callbacks: SpeechEngineCallbacks) => {
      callbacks.onSpeechStarted?.();
      callbacks.onSettled();
    }
  ),
  stop: jest.fn(),
};
jest.mock('expo-audio', () => ({ setAudioModeAsync: jest.fn(async () => {}) }));
jest.mock('~/lib/remoteConfig', () => ({
  ...jest.requireActual('~/lib/remoteConfig'),
  isRemoteTTSEnabled: () => true,
}));
jest.mock('./tts/useRemoteSpeechEngine', () => ({
  useRemoteSpeechEngine: () => mockSpeechEngine,
}));
jest.mock('./tts/useNativeSpeechEngine', () => ({
  useNativeSpeechEngine: () => mockSpeechEngine,
}));
jest.mock('./tts/useVoicevoxSpeechEngine', () => ({
  useVoicevoxSpeechEngine: () => mockSpeechEngine,
}));
jest.mock('./tts/useVitsSpeechEngine', () => ({
  useVitsSpeechEngine: () => mockSpeechEngine,
}));

beforeAll(setI18nConfig);
beforeEach(() => jest.useFakeTimers());
afterEach(() => {
  jest.useRealTimers();
  jest.clearAllMocks();
});

function setup(transportType = TransportType.Rail, count: 2 | 3 = 3) {
  const store = createStore();
  const stations = [1, 2, 3].slice(0, count).map((id) =>
    createStation(id, {
      latitude: id / 50,
      longitude: 0,
      line: { transportType },
      transportType,
    })
  );
  const [origin, stop] = stations;
  const bound = stations[count - 1];
  store.set(stationsAtom, stations);
  store.set(selectedLineAtom, origin.line ?? null);
  store.set(stationAtom, origin);
  store.set(selectedBoundAtom, bound);
  store.set(selectedDirectionAtom, 'INBOUND');
  store.set(notifyState, {
    targetStationIds: [2],
    wrongDirectionNotifyEnabled: false,
  });
  const mount = () =>
    renderHook(
      () => {
        useRefreshStation();
        return useManualCurrentStation();
      },
      {
        wrapper: ({ children }) => (
          <Provider store={store}>{children}</Provider>
        ),
      }
    );
  const { result, unmount } = mount();
  const tick = (ms: number) => act(() => jest.advanceTimersByTime(ms));
  const fix = (latitude: number, speed = 0, timestamp = Date.now()) =>
    act(() =>
      store.set(locationAtom, {
        timestamp,
        coords: {
          latitude,
          longitude: 0,
          accuracy: 8,
          speed,
          altitude: null,
          mslAltitude: null,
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
  fix(0.02);
  tick(16_000);
  return {
    store,
    engine: store.get(rideGuidanceAtom),
    origin,
    stop,
    fix,
    tick,
    arrivals,
    result,
    mount,
    unmount,
  };
}

it('基準半径を取得できても実効半径が欠けたら診断をクリアし、復旧後は新しい値を残す', () => {
  const { store, fix, tick, unmount } = setup();
  expect(store.get(effectiveThresholdsAtom)).not.toBeNull();
  const effective = jest.spyOn(gpsGeometry, 'effective').mockReturnValue({
    arrivedThreshold: null,
    approachingThreshold: null,
  });
  try {
    fix(0.021);
    expect(effective).toHaveBeenCalledWith(
      expect.any(Number),
      expect.any(Number),
      8,
      null
    );
    expect(store.get(effectiveThresholdsAtom)).toBeNull();
    const radii = { arrivedThreshold: 79, approachingThreshold: 304 };
    effective.mockReturnValue(radii);
    tick(1000);
    fix(0.022);
    expect(store.get(effectiveThresholdsAtom)).toEqual({
      location: store.get(locationAtom),
      ...radii,
    });
    unmount();
    expect(store.get(effectiveThresholdsAtom)).toBeNull();
  } finally {
    effective.mockRestore();
  }
});

function watchDirection(store: ReturnType<typeof createStore>) {
  act(() =>
    store.set(notifyState, (prev) => ({
      ...prev,
      wrongDirectionNotifyEnabled: true,
    }))
  );
  renderHook(useWrongDirectionDetectorEffect, {
    wrapper: ({ children }) => <Provider store={store}>{children}</Provider>,
  });
  return () =>
    jest
      .mocked(sendNotificationAsync)
      .mock.calls.filter(
        ([message]) =>
          message.title === translate('wrongDirectionNotificationTitle')
      );
}

it('逆方向の警告は同じ経路の再取得で維持し、種別変更時の測位や乗車終了には持ち越さない', () => {
  const { store, fix, tick, engine } = setup();
  const warnings = watchDirection(store);
  const initial = engine.mode;
  const move = (i: number) => {
    tick(1000);
    fix(0.02 - i / 1000, 8);
  };
  for (let i = 1; i <= 5; i++) move(i);
  expect(store.get(wrongDirectionAtom).isWrongDirection).toBe(true);
  expect(warnings()).toHaveLength(1);
  engine.switchTo('typescript');
  act(() => store.set(stationsAtom, (rows) => rows.map((s) => ({ ...s }))));
  move(6);
  engine.switchTo(initial);
  expect(store.get(wrongDirectionAtom).isWrongDirection).toBe(true);
  expect(warnings()).toHaveLength(1);
  act(() => {
    store.set(trainTypeAtom, { typeId: 5, groupId: 5 } as TrainType);
    move(7);
  });
  expect(store.get(wrongDirectionAtom).isWrongDirection).toBe(false);
  expect(warnings()).toHaveLength(1);
  for (let i = 8; i <= 12; i++) move(i);
  expect(warnings()).toHaveLength(2);
  act(() => {
    store.set(selectedBoundAtom, null);
    expect(store.get(wrongDirectionAtom).isWrongDirection).toBe(false);
  });
  expect(warnings()).toHaveLength(2);
});

it('手動修正より前の測位を逆方向の判定に使わない', () => {
  const { store, fix, tick, result, origin } = setup(TransportType.Bus);
  const warnings = watchDirection(store);
  act(() => result.current.selectStation(origin));
  const at = Date.now();
  for (let i = 1; i <= 6; i++) {
    tick(1000);
    fix(0.02 - i / 1000, 8, at - 1000 + i);
  }
  expect(store.get(wrongDirectionAtom).isWrongDirection).toBe(false);
  expect(warnings()).toHaveLength(0);
  for (let i = 7; i <= 12; i++) {
    tick(1000);
    fix(0.02 - i / 1000, 8);
  }
  expect(warnings()).toHaveLength(1);
});

it.each([TransportType.Rail, TransportType.Bus])(
  '終点だけが候補なら距離の比較を省き、接近と到着を一度ずつ案内する（%s）',
  (type) => {
    const { store, engine, stop, fix, tick } = setup(type, 2);
    const queries: string[] = [];
    const notices: string[] = [];
    engine.observer = (frame) => {
      if (frame.kind === 'query') queries.push(frame.input.op);
      else notices.push(...frame.output.notices.map((n) => n.kind));
    };
    fix(0.027, 10);
    tick(1000);
    fix(0.037, 10);
    expect(queries).not.toContain('nearestStop');
    expect(queries).not.toContain('approach');
    expect(notices).toEqual(['approach']);
    tick(1000);
    fix(0.04);
    tick(1000);
    fix(0.04);
    expect(store.get(stationAtom)).toBe(stop);
    expect(notices).toEqual(['approach', 'arrival']);
    expect(engine.status.failures).toBe(0);
  }
);

it('GPS 到着を確定した測位の再描画では再照会せず、同時刻の別の測位と IMU 到着は保留する', () => {
  const { store, engine, stop, fix, arrivals } = setup();
  const checks: string[] = [];
  engine.observer = (frame) => {
    if (frame.kind === 'query' && frame.input.op === 'visitFix')
      checks.push(String(frame.output));
  };
  const at = Date.now();
  fix(0.04, 0, at);
  expect(store.get(currentStationVisitAtom)?.station).toBe(stop);
  expect(store.get(lastStationVisitFixAtom)?.held).toBe(false);
  expect(checks).toEqual([]);

  fix(0.04, 0, at);
  expect(store.get(lastStationVisitFixAtom)?.fix).not.toBe(
    store.get(locationAtom)
  );
  expect(checks).toContain('held');
  checks.length = 0;
  act(() => store.set(observeStationVisitAtom, stop, at, 'imu'));
  expect(store.get(lastStationVisitFixAtom)?.held).toBe(true);
  expect(checks).toContain('held');
  expect(arrivals()).toHaveLength(1);
});

it('停車中は同じ訪問を送り直さず、発車後に戻った駅では新しい訪問を記録する', () => {
  const { store, engine, fix, tick } = setup();
  const visits: number[] = [];
  engine.observer = (frame) => {
    if (frame.kind === 'decision' && frame.input.action.op === 'visit')
      visits.push(frame.input.action.timestamp);
  };
  const first = Date.now();
  fix(0.04);
  tick(1000);
  fix(0.04);
  expect(visits).toEqual([first]);
  expect(store.get(currentStationVisitAtom)?.timestamp).toBe(first);
  tick(16_000);
  fix(0.048, 10);
  expect(store.get(arrivedAtom)).toBe(false);
  tick(3000);
  fix(0.04);
  expect(visits).toEqual([first, Date.now()]);
  expect(store.get(currentStationVisitAtom)?.timestamp).toBe(Date.now());
});

it('同時に決めた接近と到着は同じ乗車中だけ順番に送る', () => {
  const { store, engine, fix } = setup(TransportType.Bus);
  fix(0.04, 12);
  const calls = jest.mocked(sendNotificationAsync).mock.calls;
  expect(calls.map(([message]) => message.body)).toEqual([
    translate('notificationApproaching', { station: 'Station2' }),
    translate('notificationArrived', { station: 'Station2' }),
  ]);
  const batch = calls[0][1];
  expect(batch?.isCurrent()).toBe(true);
  expect(calls[1][1]).toBe(batch);
  engine.switchTo('typescript');
  act(() => store.set(stationsAtom, (rows) => rows.map((s) => ({ ...s }))));
  expect(batch?.isCurrent()).toBe(true);
  act(() => store.set(selectedDirectionAtom, 'OUTBOUND'));
  expect(batch?.isCurrent()).toBe(false);
});

// Keep the production notification queue, blocking only the first OS call.
// This also exercises a new fix arriving before that call has completed.
describe('接近通知の送信待ち', () => {
  const schedule = jest.mocked(scheduleNotificationAsync);
  const previousState = AppState.currentState;
  let release: () => void;
  beforeEach(() => {
    jest.replaceProperty(Platform, 'OS', 'android');
    AppState.currentState = 'background';
    const { default: send } = jest.requireActual<
      typeof import('~/utils/native/ios/sensitiveNotificationMoudle')
    >('~/utils/native/ios/sensitiveNotificationMoudle');
    jest.mocked(sendNotificationAsync).mockImplementation(send);
    schedule.mockResolvedValue('sent').mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () => resolve('approach');
        })
    );
  });
  afterEach(() => {
    jest.mocked(sendNotificationAsync).mockImplementation(async () => {});
    AppState.currentState = previousState;
    jest.restoreAllMocks();
  });
  const sent = () => schedule.mock.calls.map(([{ content }]) => content.body);
  const approach = () =>
    translate('notificationApproaching', { station: 'Station2' });
  const arrival = () =>
    translate('notificationArrived', { station: 'Station2' });

  it.each([TransportType.Rail, TransportType.Bus])(
    '手動修正後の新しい到着だけを、切り戻しをまたいで通知する（%s）',
    async (type) => {
      const { fix, tick, result, origin, engine } = setup(type);
      fix(0.04);
      expect(sent()).toEqual([approach()]);
      act(() => result.current.selectStation(origin));
      engine.switchTo('typescript');
      tick(1000);
      fix(0.04);
      expect(sent()).toEqual([approach(), arrival()]);
      await act(async () => release());
      tick(1000);
      fix(0.04);
      expect(sent()).toEqual([approach(), arrival()]);
      expect(engine.status.failures).toBe(0);
    }
  );

  it('通知対象を解除した駅には送信せず、再登録したら到着を一度だけ通知する', async () => {
    const { store, fix, tick, unmount, mount } = setup(TransportType.Bus);
    fix(0.04);
    expect(sent()).toEqual([approach()]);
    // No new decision between the settings change and the OS callback.
    unmount();
    const settings = store.get(notifyState);
    act(() => store.set(notifyState, { ...settings, targetStationIds: [] }));
    await act(async () => release());
    expect(sent()).toEqual([approach()]);
    act(() => store.set(notifyState, settings));
    tick(1000);
    mount();
    fix(0.04);
    expect(sent()).toEqual([approach(), arrival()]);
  });

  it.each([TransportType.Rail, TransportType.Bus])(
    '終点で再登録しても停車中は送らず、手動修正後の新たな到着を通知する（%s）',
    async (type) => {
      const { store, fix, tick, result, origin, engine } = setup(type, 2);
      const settings = store.get(notifyState);
      fix(0.04);
      expect(sent()).toEqual([approach()]);
      act(() => store.set(notifyState, { ...settings, targetStationIds: [] }));
      await act(async () => release());
      act(() => store.set(notifyState, settings));
      tick(1000);
      fix(0.04);
      expect(sent()).toEqual([approach()]);
      act(() => result.current.selectStation(origin));
      engine.switchTo('typescript');
      tick(1000);
      fix(0.04);
      expect(sent()).toEqual([approach(), arrival()]);
      expect(engine.status.failures).toBe(0);
    }
  );

  it('待機中は到着を重ねて予約せず、OS に渡した後の手動修正でも送り直さない', async () => {
    const { fix, tick, result, origin, engine } = setup();
    const initial = engine.mode;
    fix(0.04);
    engine.switchTo('typescript');
    tick(1000);
    fix(0.04);
    expect(sent()).toEqual([approach()]);
    await act(async () => release());
    expect(sent()).toEqual([approach(), arrival()]);
    act(() => result.current.selectStation(origin));
    engine.switchTo(initial);
    tick(1000);
    fix(0.04);
    expect(sent()).toEqual([approach(), arrival()]);
    expect(engine.status.failures).toBe(0);
  });

  it('接近通知の送信中に逆方向の警告をオフにしたら警告を送らない', async () => {
    const { store, engine, fix, tick, unmount, mount } = setup(
      TransportType.Rail,
      2
    );
    fix(0.027, 10);
    tick(1000);
    act(() =>
      store.set(notifyState, (settings) => ({
        ...settings,
        wrongDirectionNotifyEnabled: true,
      }))
    );
    for (let i = 0; i <= 4; i++)
      engine.send({
        op: 'direction',
        timestamp: Date.now(),
        next: 2,
        center: { latitude: 0.04, longitude: 0 },
        point: { latitude: 0.04 - i / 1000, longitude: 0 },
        loop: false,
        reset: i === 0,
      });
    act(() => {
      store.set(wrongDirectionAtom, {
        isWrongDirection: true,
        isLoopLineWrongDirection: false,
      });
      fix(0.037, 10);
    });
    expect(
      jest.mocked(sendNotificationAsync).mock.calls.map(([m]) => m.body)
    ).toEqual([approach(), translate('wrongDirectionWarning')]);
    expect(sent()).toEqual([approach()]);
    unmount();
    const settings = store.get(notifyState);
    act(() =>
      store.set(notifyState, {
        ...settings,
        wrongDirectionNotifyEnabled: false,
      })
    );
    await act(async () => release());
    expect(sent()).toEqual([approach()]);
    act(() => store.set(notifyState, settings));
    mount();
    tick(1000);
    fix(0.037, 10);
    expect(sent()).toEqual([approach(), translate('wrongDirectionWarning')]);
    expect(engine.status.failures).toBe(0);
  });
});

it('バスで手動修正前の測位が遅れて届いても案内せず、修正後の測位で到着する', () => {
  const { store, origin, stop, fix, tick, arrivals, result } = setup(
    TransportType.Bus
  );
  act(() => result.current.selectStation(origin));
  const correctedAt = Date.now();
  tick(1000);
  fix(0.04, 12, correctedAt - 1);
  expect(store.get(stationAtom)).toBe(origin);
  expect(store.get(stationForHeaderAtom)).toBe(origin);
  expect(store.get(currentStationVisitAtom)).toBeUndefined();
  expect(sendNotificationAsync).not.toHaveBeenCalled();
  fix(0.04, 12);
  expect(store.get(stationAtom)).toBe(stop);
  expect(store.get(currentStationVisitAtom)?.timestamp).toBe(Date.now());
  expect(arrivals()).toHaveLength(1);
});

it.each(['train', 'direction'])(
  '速度の期限と同時に経路を変更すると古い測位では到着しない（%s）',
  (change) => {
    const { store, engine, origin, stop, fix, arrivals } = setup();
    fix(0.04, 3);
    const before = engine.status.epoch;
    act(() => {
      jest.advanceTimersByTime(10_001);
      if (change === 'train')
        store.set(trainTypeAtom, { typeId: 8, groupId: 4 } as TrainType);
      else store.set(selectedDirectionAtom, 'OUTBOUND');
    });
    expect(engine.status.epoch).toBeGreaterThan(before);
    expect(store.get(stationAtom)).toBe(origin);
    expect(store.get(arrivedAtom)).toBe(false);
    expect(arrivals()).toHaveLength(0);
    fix(0.04);
    expect(store.get(stationAtom)).toBe(stop);
    expect(store.get(arrivedAtom)).toBe(true);
  }
);

it('同じ経路の再取得では速度の期限と訪問を維持し、到着は一度だけ通知する', () => {
  const { store, engine, fix, tick, arrivals } = setup();
  fix(0.04, 3);
  const before = engine.status.epoch;
  tick(5000);
  const refetch = () =>
    act(() =>
      store.set(stationsAtom, (stations) => stations.map((s) => ({ ...s })))
    );
  refetch();
  expect(engine.status.epoch).toBe(before);
  tick(5000);
  expect(store.get(arrivedAtom)).toBe(false);
  tick(1);
  const visit = store.get(currentStationVisitAtom);
  expect(visit?.station.id).toBe(2);
  refetch();
  expect(store.get(currentStationVisitAtom)?.timestamp).toBe(visit?.timestamp);
  expect(arrivals()).toHaveLength(1);
});

it('種別を変更して同じ描画中に元へ戻しても、変更前の速度の期限を引き継がない', () => {
  const { store, engine, fix, tick, arrivals, origin, stop } = setup();
  fix(0.04, 3);
  const before = engine.status.epoch;
  const previous = store.get(trainTypeAtom);
  act(() => {
    store.set(trainTypeAtom, { typeId: 8, groupId: 4 } as TrainType);
    store.set(trainTypeAtom, previous);
  });
  tick(10_001);
  expect(engine.status.epoch).toBeGreaterThan(before);
  expect(store.get(stationAtom)).toBe(origin);
  expect(arrivals()).toHaveLength(0);
  fix(0.04);
  expect(store.get(stationAtom)).toBe(stop);
  expect(arrivals()).toHaveLength(1);
});

it('同じ乗車に戻ったら現在駅と通知済みの履歴を復元する', () => {
  const { store, stop, fix, tick, arrivals, mount, unmount } = setup();
  fix(0.04);
  const visit = store.get(currentStationVisitAtom);
  expect(visit?.station).toBe(stop);
  expect(arrivals()).toHaveLength(1);
  unmount();
  tick(3000);
  mount();
  fix(0.04);
  expect(store.get(currentStationVisitAtom)).toBe(visit);
  expect(arrivals()).toHaveLength(1);
});

it('速度の失効前に切り戻し、到着後に元の実装へ戻しても訪問と通知を繰り返さない', () => {
  const { store, engine, stop, fix, tick, arrivals } = setup();
  const initial = engine.mode;
  expect(initial).toBe(configuredMode || 'rust');
  fix(0.04, 3);
  tick(5000);
  engine.switchTo('typescript');
  tick(5000);
  expect(arrivals()).toHaveLength(0);
  tick(1);
  const visit = store.get(currentStationVisitAtom);
  expect(visit?.station).toBe(stop);
  expect(arrivals()).toHaveLength(1);
  engine.switchTo(initial);
  fix(0.04);
  expect(store.get(currentStationVisitAtom)).toBe(visit);
  expect(arrivals()).toHaveLength(1);
  expect(engine.status.failures).toBe(0);
});

it('同じ駅一覧でも種別の変更前に開いた選択画面からは補正しない', () => {
  const { store, result, origin, stop } = setup();
  const select = result.current.selectStation;
  act(() => store.set(trainTypeAtom, { typeId: 5, groupId: 5 } as TrainType));
  act(() => select(stop));
  expect(store.get(stationAtom)).toBe(origin);
  act(() => result.current.selectStation(stop));
  expect(store.get(stationAtom)).toBe(stop);
});

it('種別変更前に接近駅の判定を保留した測位で到着しない', () => {
  const { store, engine, fix, tick, arrivals, origin, stop } = setup();
  fix(0.027, 10);
  tick(1000);
  const original = engine.query;
  const query = original.bind(engine);
  const revision = engine.revision;
  const generation = jest
    .spyOn(engine, 'revision', 'get')
    .mockReturnValue(revision);
  const held = jest.fn();
  engine.query = (input, reference) => {
    if (input.op === 'nearestStop') {
      generation.mockReturnValue(revision + 1);
      held();
      return heldAnswers.nearestStop as ReturnType<typeof reference>;
    }
    return query(input, reference);
  };
  try {
    fix(0.04, 3);
    expect(held).toHaveBeenCalled();
    tick(10_001);
    engine.query = original;
    act(() => store.set(trainTypeAtom, { typeId: 8, groupId: 4 } as TrainType));
    expect(store.get(stationAtom)).toBe(origin);
    expect(arrivals()).toHaveLength(0);
    fix(0.04);
    expect(store.get(stationAtom)).toBe(stop);
    expect(arrivals()).toHaveLength(1);
  } finally {
    engine.query = original;
    generation.mockRestore();
  }
});

it.each(['approach', 'nearestStop'] as const)(
  '%s の保留で接近を取り消さず、次の測位で到着を一度だけ案内する',
  (op) => {
    const { store, engine, fix, tick, arrivals } = setup(TransportType.Bus);
    fix(0.027, 10);
    tick(1000);
    fix(0.037, 10);
    const confirmed = store.get(confirmedApproachingStationAtom);
    expect(confirmed?.id).toBe(2);
    const original = engine.query;
    const query = original.bind(engine);
    const held = jest.fn();
    engine.query = (input, reference) => {
      if (input.op === op) {
        held();
        return heldAnswers[op] as ReturnType<typeof reference>;
      }
      return query(input, reference);
    };
    try {
      tick(1000);
      fix(0.0371, 10);
      expect(held).toHaveBeenCalled();
      expect(store.get(approachingAtom)).toBe(true);
      expect(store.get(confirmedApproachingStationAtom)).toBe(confirmed);
      expect(arrivals()).toHaveLength(0);
    } finally {
      engine.query = original;
    }
    tick(1000);
    fix(0.04);
    tick(1000);
    fix(0.04);
    expect(store.get(stationAtom)?.id).toBe(2);
    expect(arrivals()).toHaveLength(1);
  }
);

it.each([TransportType.Rail, TransportType.Bus])(
  '%s で接近中に切り戻しても表示中の次駅と路線図の現在駅がずれない',
  (transport) => {
    const { store, engine, fix, tick } = setup(transport);
    const { result } = renderHook(
      () => ({
        current: useDisplayCurrentStation()?.id,
        next: useDisplayNextStation()?.id,
        state: useStoppingState(),
      }),
      {
        wrapper: ({ children }) => (
          <Provider store={store}>{children}</Provider>
        ),
      }
    );
    const initial = engine.mode;
    expect(result.current).toEqual({ current: 1, next: 2, state: 'CURRENT' });
    fix(0.027, 10);
    expect(result.current).toEqual({ current: 1, next: 2, state: 'NEXT' });
    tick(1000);
    fix(0.037, 10);
    expect(result.current).toEqual({ current: 1, next: 2, state: 'ARRIVING' });
    engine.switchTo('typescript');
    tick(1000);
    fix(0.037, 10);
    expect(result.current).toEqual({ current: 1, next: 2, state: 'ARRIVING' });
    tick(1000);
    fix(0.04);
    expect(result.current).toEqual({ current: 2, next: 3, state: 'CURRENT' });
    engine.switchTo(initial);
    tick(1000);
    fix(0.04);
    expect(result.current).toEqual({ current: 2, next: 3, state: 'CURRENT' });
    expect(engine.status.failures).toBe(0);
  }
);

it.each([TransportType.Rail, TransportType.Bus])(
  '%s で案内元を変更しても次駅と接近を一度ずつ読み上げる',
  async (transport) => {
    const { store, engine, fix, tick, arrivals } = setup(transport);
    const initial = engine.mode;
    store.set(speechState, (s) => ({ ...s, enabled: true }));
    const { result } = renderHook(
      () => {
        useTTS();
        return useStoppingState();
      },
      {
        wrapper: ({ children }) => (
          <Provider store={store}>{children}</Provider>
        ),
      }
    );
    const move = async (latitude: number) => {
      tick(1000);
      fix(latitude, latitude === 0.04 ? 0 : 10);
      await act(async () => {});
    };
    expect(result.current).toBe('CURRENT');
    await move(0.027);
    expect(result.current).toBe('NEXT');
    expect(mockSpeechEngine.speak).toHaveBeenCalledTimes(1);
    engine.switchTo('typescript');
    await move(0.028);
    if (initial === 'rust') engine.switchTo('compare');
    await move(0.037);
    expect(result.current).toBe('ARRIVING');
    if (initial === 'rust') expect(engine.status.matches).toBeGreaterThan(0);
    expect(mockSpeechEngine.speak).toHaveBeenCalledTimes(2);
    engine.switchTo(initial);
    await move(0.037);
    await move(0.04);
    expect(result.current).toBe('CURRENT');
    expect(arrivals()).toHaveLength(1);
    expect(mockSpeechEngine.speak).toHaveBeenCalledTimes(2);
    const requests = mockSpeechEngine.speak.mock.calls.map(([r]) => r.ssmlEn);
    expect(requests[0]).not.toBe(requests[1]);
    for (const text of requests) expect(text).toContain('Station2');
    expect(engine.status.failures).toBe(0);
  }
);

it('同意後の測位で接近を一度だけ記録する', async () => {
  const telemetry = jest.replaceProperty(
    telemetryConfig,
    'isTelemetryEnabledByBuild',
    true
  );
  const observe = jest
    .spyOn(observations, 'observeRide')
    .mockResolvedValue(true);
  try {
    const { store, fix, tick, stop } = setup();
    const move = async (latitude: number) => {
      tick(1000);
      fix(latitude, latitude === 0.04 ? 0 : 10);
      await act(async () => {});
    };
    await move(0.027);
    await move(0.037);
    const approaches = () =>
      observe.mock.calls.filter(([, kind]) => kind === 'approach');
    expect(approaches()).toHaveLength(0);
    act(() =>
      store.set(tuningState, (s) => ({ ...s, telemetryEnabled: true }))
    );
    await move(0.037);
    await move(0.037);
    expect(approaches()).toHaveLength(1);
    expect(approaches()[0][3]).toMatchObject({
      source: 'gps',
      stationId: stop.id,
    });
  } finally {
    observe.mockRestore();
    telemetry.restore();
  }
});
it('接近放送の合成待ち中に訪問が進んでも開始だけを一度記録する', async () => {
  const telemetry = jest.replaceProperty(
    telemetryConfig,
    'isTelemetryEnabledByBuild',
    true
  );
  const observe = jest
    .spyOn(observations, 'observeRide')
    .mockResolvedValue(true);
  try {
    const { store, fix, tick, stop } = setup();
    store.set(tuningState, (s) => ({ ...s, telemetryEnabled: true }));
    store.set(speechState, (s) => ({ ...s, enabled: true }));
    renderHook(useTTS, {
      wrapper: ({ children }) => <Provider store={store}>{children}</Provider>,
    });
    fix(0.027, 10);
    await act(async () => {});
    tick(1000);
    mockSpeechEngine.speak.mockImplementationOnce(() => {});
    fix(0.037, 10);
    await act(async () => {});
    const callbacks = mockSpeechEngine.speak.mock.calls.at(-1)?.[1];
    tick(1000);
    fix(0.04);
    expect(store.get(stationAtom)).toBe(stop);
    const speech = () =>
      observe.mock.calls.filter(([, kind]) => kind === 'speech');
    const count = speech().length;
    act(() => {
      callbacks?.onSpeechStarted?.();
      callbacks?.onSpeechStarted?.();
      callbacks?.onSettled();
    });
    expect(speech()).toHaveLength(count + 1);
    expect(speech().at(-1)?.[3]).toMatchObject({
      stationId: stop.id,
      requestedVisitOrder: 0,
    });
  } finally {
    observe.mockRestore();
    telemetry.restore();
  }
});

it.each([
  [false, [true], 'same', true],
  [true, [false], 'same', false],
  [true, [false, true], 'same', true],
  [false, [true], 'direction', false],
  [false, [true], 'line', false],
  [false, [true], 'correction', false],
  [false, [true], 'auto', false],
  [false, [true], 'bus', false],
] as const)(
  '開始時の同意で放送を記録し、同意前の依頼情報は送らない（%s → %j、%s）',
  async (initial, changes, route, expected) => {
    const telemetry = jest.replaceProperty(
      telemetryConfig,
      'isTelemetryEnabledByBuild',
      true
    );
    const send = jest
      .spyOn(interaction, 'sendInteraction')
      .mockResolvedValue(true);
    const original = observations.observeRide;
    const observe = jest
      .spyOn(observations, 'observeRide')
      .mockImplementation((store, kind, at, properties) =>
        original(store, kind, at, properties, 'https://test.invalid', 'test')
      );
    try {
      const { store, fix, tick, stop, result, origin } = setup(
        route === 'bus' ? TransportType.Bus : TransportType.Rail
      );
      const consent = (telemetryEnabled: boolean) =>
        store.set(tuningState, (s) => ({ ...s, telemetryEnabled }));
      consent(initial);
      store.set(speechState, (s) => ({ ...s, enabled: true }));
      renderHook(useTTS, {
        wrapper: ({ children }) => (
          <Provider store={store}>
            <FxRideTrace />
            {children}
          </Provider>
        ),
      });
      fix(0.027, 10);
      await act(async () => {});
      tick(1000);
      mockSpeechEngine.speak.mockImplementationOnce(() => {});
      const before = mockSpeechEngine.speak.mock.calls.length;
      fix(0.037, 10);
      await act(async () => {});
      expect(mockSpeechEngine.speak).toHaveBeenCalledTimes(before + 1);
      const callbacks = mockSpeechEngine.speak.mock.calls[before][1];
      const speech = () =>
        send.mock.calls.filter(([, , , p]) => p?.kind === 'speech');
      const count = speech().length;
      tick(500);
      for (const value of changes) act(() => consent(value));
      act(() => {
        if (route === 'direction') store.set(selectedDirectionAtom, 'OUTBOUND');
        if (route === 'line')
          store.set(selectedLineAtom, (line) => line && { ...line, id: 200 });
        if (route === 'correction') result.current.selectStation(origin);
        if (route === 'auto') store.set(autoModeEnabledAtom, true);
      });
      tick(500);
      const startedAt = Date.now();
      act(() => {
        callbacks.onSpeechStarted?.();
        // A later callback for the same announcement must not start a
        // second observation, even if consent has since been granted.
        if (!changes.at(-1)) consent(true);
        callbacks.onSpeechStarted?.();
      });
      expect(mockSpeechEngine.speak).toHaveBeenCalledTimes(before + 1);
      expect(speech()).toHaveLength(count + Number(expected));
      if (expected) {
        const [, , , properties, , timestamp] = speech()[count];
        expect(timestamp).toBe(startedAt);
        expect(properties).toMatchObject({
          stationId: stop.id,
          state: 'ARRIVING',
          visitOrder: 0,
        });
        expect(properties).not.toHaveProperty('requestedVisitOrder');
        expect(properties).not.toHaveProperty('requestedAt');
      }
      act(() => callbacks.onSettled());
      if (route === 'same')
        expect(mockSpeechEngine.speak).toHaveBeenCalledTimes(before + 1);
    } finally {
      observe.mockRestore();
      send.mockRestore();
      telemetry.restore();
    }
  }
);

it.each([TransportType.Rail, TransportType.Bus])(
  '%s は接近後の切り替えをまたいで放送の依頼区間と到着通知を区別する',
  async (transport) => {
    const telemetry = jest.replaceProperty(
      telemetryConfig,
      'isTelemetryEnabledByBuild',
      true
    );
    const observe = jest
      .spyOn(observations, 'observeRide')
      .mockResolvedValue(true);
    const metrics = jest
      .spyOn(observations, 'sendRideEvent')
      .mockResolvedValue(true);
    try {
      const { store, engine, fix, tick, stop, arrivals } = setup(transport);
      store.set(tuningState, (s) => ({ ...s, telemetryEnabled: true }));
      store.set(speechState, (s) => ({ ...s, enabled: true }));
      const { unmount } = renderHook(useTTS, {
        wrapper: ({ children }) => (
          <Provider store={store}>
            <FxRideTrace />
            {children}
          </Provider>
        ),
      });
      const move = async (latitude: number) => {
        tick(1000);
        withReceipt(store, received(store, 'gps'), () =>
          fix(latitude, latitude === 0.04 ? 0 : 10)
        );
        await act(async () => {});
      };
      await move(0.027);
      mockSpeechEngine.speak.mockImplementationOnce(() => {});
      await move(0.037);
      const callbacks = mockSpeechEngine.speak.mock.calls.at(-1)?.[1];
      const initial = engine.mode;
      engine.switchTo(initial === 'typescript' ? 'rust' : 'typescript');
      if (initial === 'typescript') engine.switchTo('typescript');
      await move(0.04);
      act(() => {
        callbacks?.onSpeechStarted?.();
        callbacks?.onSettled();
      });
      await move(0.04);
      expect(arrivals()).toHaveLength(1);
      const events = observe.mock.calls;
      const speech = events.filter(([, kind]) => kind === 'speech').at(-1)?.[3];
      const runId = metrics.mock.calls[0][3].runId;
      expect(speech).toMatchObject({
        runId,
        windowIndex: 1,
        state: 'ARRIVING',
        stationId: stop.id,
        trigger: 'gps',
        latencyMs: 1000,
        requestedVisitOrder: 0,
      });
      const notifications = events
        .filter(([, kind]) => kind === 'notification')
        .map((call) => call[3]);
      const windowIndex = initial === 'typescript' ? 3 : 2;
      expect(notifications).toMatchObject([
        { runId, windowIndex: 1, state: 'APPROACHING', trigger: 'gps' },
        { runId, windowIndex, state: 'ARRIVED', trigger: 'gps' },
      ]);
      unmount();
      expect(metrics.mock.calls.at(-1)?.[3]).toMatchObject({
        kind: 'summary',
        final: true,
        runId,
        windowIndex,
        transport: transport === TransportType.Bus ? 'bus' : 'rail',
      });
    } finally {
      mockSpeechEngine.speak.mockClear();
      metrics.mockRestore();
      observe.mockRestore();
      telemetry.restore();
    }
  }
);
