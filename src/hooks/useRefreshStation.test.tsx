/** biome-ignore-all lint/suspicious/noExplicitAny: テストコードまで型安全にするのはつらい */
import { renderHook } from '@testing-library/react-native';
import type { LocationObject } from 'expo-location';
import { createStore, Provider, useAtomValue, useSetAtom } from 'jotai';
import {
  OperationStatus,
  type Station,
  StopCondition,
  TransportType,
} from '~/@types/graphql';
import * as useApproachingStationModule from '~/hooks/useApproachingStation';
import * as useCanGoForwardModule from '~/hooks/useCanGoForward';
import * as useNearestStationModule from '~/hooks/useNearestStation';
import * as useNextStationModule from '~/hooks/useNextStation';
import * as usePassedStationModule from '~/hooks/usePassedStation';
import { useRefreshStation } from '~/hooks/useRefreshStation';
import * as useThresholdModule from '~/hooks/useThreshold';
import * as useWrongDirectionDetectorModule from '~/hooks/useWrongDirectionDetector';
import * as remoteConfigModule from '~/lib/remoteConfig';
import { store } from '~/store';
import { etaAnchorAtom } from '~/store/atoms/etaFallback';
import {
  heldEtaArrivalStationAtom,
  holdingImuProgressAtom,
} from '~/store/atoms/imuArrival';
import { locationAtom } from '~/store/atoms/location';
import { manualStationCorrectionAtom } from '~/store/atoms/manualStationCorrection';
import notifyState from '~/store/atoms/notify';
import {
  arrivedAtom,
  displayApproachingAtom,
  etaApproachStationAtom,
  selectedBoundAtom,
  selectedDirectionAtom,
  showImuDepartureAtom,
  stationAtom,
  stationsAtom,
} from '~/store/atoms/station';
import { isJapanese, setI18nConfig, translate } from '~/translation';
import * as etaPhaseNowModule from '~/utils/etaPhaseNow';
import sendNotificationAsync from '~/utils/native/ios/sensitiveNotificationMoudle';

beforeAll(setI18nConfig);

jest.mock('./useStationVisitFix', () => ({
  useStationVisitFix: () => ({ held: false }),
}));

jest.mock('jotai', () => {
  const actual = jest.requireActual('jotai');
  return {
    ...actual,
    useAtomValue: jest.fn(),
    useSetAtom: jest.fn(() => jest.fn()),
  };
});

jest.mock('~/store/atoms/notify', () => ({
  __esModule: true,
  default: {},
}));

jest.mock('~/utils/native/ios/sensitiveNotificationMoudle', () => ({
  __esModule: true,
  default: jest.fn(),
}));

const mockSendNotification = sendNotificationAsync as jest.MockedFunction<
  typeof sendNotificationAsync
>;

const mockUseAtomValue = useAtomValue as jest.MockedFunction<
  typeof useAtomValue
>;

const mockUseSetAtom = useSetAtom as jest.MockedFunction<typeof useSetAtom>;

const mockStation: Station = {
  __typename: 'Station',
  id: 1,
  groupId: 1,
  name: 'Test Station',
  nameKatakana: 'テストステーション',
  nameRoman: 'Test Station',
  nameChinese: undefined,
  nameIpa: null,
  nameRomanIpa: null,
  nameTtsSegments: null,
  nameKorean: undefined,
  threeLetterCode: undefined,
  platformCode: undefined,
  trackDistanceFromPrevious: null,
  latitude: 35.0,
  longitude: 135.0,
  lines: [],
  prefectureId: 13,
  postalCode: '100-0001',
  address: 'Tokyo',
  openedAt: '1900-01-01',
  closedAt: '9999-12-31',
  status: OperationStatus.InOperation,
  stationNumbers: [],
  stopCondition: StopCondition.All,
  distance: undefined,
  hasTrainTypes: undefined,
  line: undefined,
  trainType: undefined,
  transportType: undefined,
};

const seedFix = (latitude: number, longitude: number, accuracy = 30) => {
  const fix = {
    timestamp: Date.now(),
    coords: { latitude, longitude, accuracy },
  } as LocationObject;
  store.set(locationAtom, fix);
  return fix;
};

describe('useRefreshStation', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest
      .spyOn(useWrongDirectionDetectorModule, 'useWrongDirectionDetector')
      .mockReturnValue({
        isWrongDirection: false,
        isLoopLineWrongDirection: false,
      });
    jest.spyOn(global.Date, 'now').mockImplementation(() => 100000);
    // 接近駅は現在地基準で算出されるが、本テストでは最寄り駅と同一座標の
    // mockStation を返すことで従来(次駅基準)と同じ接近判定挙動を再現する。
    jest
      .spyOn(useApproachingStationModule, 'useApproachingStation')
      .mockReturnValue(mockStation);
    jest
      .spyOn(usePassedStationModule, 'usePassedStation')
      .mockReturnValue(undefined);
  });

  afterEach(() => {
    jest.clearAllMocks();
    jest.useRealTimers();
    // ETAアンカーを既定(null)へ戻し、他テストへ漏れないようにする
    store.set(etaAnchorAtom, null);
    store.set(locationAtom, null);
  });

  it('到着圏が取得できない間は案内を保留し、復旧後に一度だけ通知する', () => {
    const fix = seedFix(35, 135);
    const notify = { targetStationIds: [mockStation.id] };
    mockUseAtomValue.mockImplementation((atom) => {
      if (atom === locationAtom) return fix;
      return atom === notifyState ? notify : null;
    });
    mockUseSetAtom.mockReturnValue(jest.fn());
    jest
      .spyOn(useApproachingStationModule, 'useApproachingStation')
      .mockReturnValue(undefined);
    jest
      .spyOn(useNearestStationModule, 'useNearestStation')
      .mockReturnValue(mockStation);
    jest
      .spyOn(useNextStationModule, 'useNextStation')
      .mockReturnValue(mockStation);
    jest.spyOn(useCanGoForwardModule, 'useCanGoForward').mockReturnValue(true);
    const threshold = jest
      .spyOn(useThresholdModule, 'useThreshold')
      .mockReturnValue({
        arrivedThreshold: null,
        approachingThreshold: null,
      });
    const { rerender } = renderHook(useRefreshStation, {
      wrapper: ({ children }) => <Provider store={store}>{children}</Provider>,
    });
    expect(mockSendNotification).not.toHaveBeenCalled();
    threshold.mockReturnValue({
      arrivedThreshold: 100,
      approachingThreshold: 300,
    });
    rerender({});
    rerender({});
    expect(mockSendNotification).toHaveBeenCalledTimes(1);
  });

  it('runs without crashing with basic mocks', () => {
    // locationAtom, notifyStateの順で呼ばれる
    mockUseAtomValue
      .mockReturnValueOnce(seedFix(35.0, 135.0))
      .mockReturnValueOnce(false)
      .mockReturnValueOnce({ targetStationIds: [] })
      .mockReturnValue(null);

    jest
      .spyOn(useNearestStationModule, 'useNearestStation')
      .mockReturnValue(mockStation);
    jest
      .spyOn(useNextStationModule, 'useNextStation')
      .mockReturnValue(mockStation);
    jest.spyOn(useCanGoForwardModule, 'useCanGoForward').mockReturnValue(true);
    jest.spyOn(useThresholdModule, 'useThreshold').mockReturnValue({
      arrivedThreshold: 100,
      approachingThreshold: 300,
    });
    jest
      .spyOn(useWrongDirectionDetectorModule, 'useWrongDirectionDetector')
      .mockReturnValue({
        isWrongDirection: false,
        isLoopLineWrongDirection: false,
      });

    const { result } = renderHook(() => useRefreshStation(), {
      wrapper: ({ children }) => <Provider store={store}>{children}</Provider>,
    });

    expect(result).toBeTruthy();
  });

  it('接近判定は次駅ではなく現在地基準の接近駅(useApproachingStation)を基準にする', () => {
    // 接近駅は現在地と同一座標、次駅・最寄り駅は遠方に置くことで、
    // 接近判定が approachingStation を基準にしていることを担保する。
    const approachingStation = {
      ...mockStation,
      id: 10,
      groupId: 10,
      latitude: 35.0,
      longitude: 135.0,
      stopCondition: StopCondition.All,
    };
    // 最寄り(停車駅)は遠方に置き、到着判定が立たないようにする
    const farNearestStop = {
      ...mockStation,
      id: 20,
      groupId: 20,
      latitude: 35.5,
      longitude: 135.0,
      stopCondition: StopCondition.All,
    };

    mockUseAtomValue
      .mockReturnValueOnce(seedFix(35.0, 135.0))
      .mockReturnValueOnce(false)
      .mockReturnValueOnce({ targetStationIds: [] })
      .mockReturnValue(null);

    const setStation = jest.fn();
    mockUseSetAtom.mockReturnValueOnce(setStation).mockReturnValue(jest.fn());

    jest
      .spyOn(useNearestStationModule, 'useNearestStation')
      .mockReturnValue(farNearestStop);
    // 次駅は遠方の別駅。これが基準なら isApproaching は false になる
    jest
      .spyOn(useNextStationModule, 'useNextStation')
      .mockReturnValue(farNearestStop);
    jest
      .spyOn(useApproachingStationModule, 'useApproachingStation')
      .mockReturnValue(approachingStation);
    jest.spyOn(useCanGoForwardModule, 'useCanGoForward').mockReturnValue(true);
    jest.spyOn(useThresholdModule, 'useThreshold').mockReturnValue({
      arrivedThreshold: 100,
      approachingThreshold: 300,
    });
    jest
      .spyOn(useWrongDirectionDetectorModule, 'useWrongDirectionDetector')
      .mockReturnValue({
        isWrongDirection: false,
        isLoopLineWrongDirection: false,
      });

    renderHook(() => useRefreshStation(), {
      wrapper: ({ children }) => <Provider store={store}>{children}</Provider>,
    });

    expect(setStation).toHaveBeenCalled();
    const updater = setStation.mock.calls[0][0] as (prev: any) => any;
    const nextState = updater({});
    // 現在地と同一座標の接近駅により approaching が成立する
    expect(nextState.arrived).toBe(false);
    expect(nextState.approaching).toBe(true);
  });

  it('最寄りが通過駅の場合は接近圏内でも approaching を抑止する(意図的なゲート)', () => {
    // isApproaching が true でも、最寄り駅が通過駅のときは「まもなく」を出さない。
    // これは通過(通過表示)中に「まもなく」が点灯しないようにするための意図的なゲート。
    const approachingStation = {
      ...mockStation,
      id: 10,
      groupId: 10,
      latitude: 35.0,
      longitude: 135.0,
      stopCondition: StopCondition.All,
    };
    // 最寄りは通過駅。到着圏外に置く
    const farNearestPass = {
      ...mockStation,
      id: 30,
      groupId: 30,
      latitude: 35.5,
      longitude: 135.0,
      stopCondition: StopCondition.Not,
    };

    mockUseAtomValue
      .mockReturnValueOnce(seedFix(35.0, 135.0))
      .mockReturnValueOnce(false)
      .mockReturnValueOnce({ targetStationIds: [] })
      .mockReturnValue(null);

    const setStation = jest.fn();
    mockUseSetAtom.mockReturnValueOnce(setStation).mockReturnValue(jest.fn());

    jest
      .spyOn(useNearestStationModule, 'useNearestStation')
      .mockReturnValue(farNearestPass);
    jest
      .spyOn(useNextStationModule, 'useNextStation')
      .mockReturnValue(approachingStation);
    jest
      .spyOn(useApproachingStationModule, 'useApproachingStation')
      .mockReturnValue(approachingStation);
    jest.spyOn(useCanGoForwardModule, 'useCanGoForward').mockReturnValue(true);
    jest.spyOn(useThresholdModule, 'useThreshold').mockReturnValue({
      arrivedThreshold: 100,
      approachingThreshold: 300,
    });
    jest
      .spyOn(useWrongDirectionDetectorModule, 'useWrongDirectionDetector')
      .mockReturnValue({
        isWrongDirection: false,
        isLoopLineWrongDirection: false,
      });

    renderHook(() => useRefreshStation(), {
      wrapper: ({ children }) => <Provider store={store}>{children}</Provider>,
    });

    expect(setStation).toHaveBeenCalled();
    const updater = setStation.mock.calls[0][0] as (prev: any) => any;
    const nextState = updater({});
    expect(nextState.arrived).toBe(false);
    expect(nextState.approaching).toBe(false);
  });

  it('駅接近ローカル通知は最寄り駅ではなく現在地基準の接近駅を通知する', () => {
    // 最寄り駅(発車直後の駅など)は遠方かつ別駅。接近駅は現在地と同一座標の通知対象駅。
    // 通知される駅名がヘッダーの「まもなく」と同じ接近駅になることを担保する。
    const approachingTarget = {
      ...mockStation,
      id: 2,
      groupId: 2,
      name: 'Approaching Station',
      nameRoman: 'Approaching Station',
      latitude: 35.0,
      longitude: 135.0,
    };
    const farNearestStation = {
      ...mockStation,
      id: 1,
      groupId: 1,
      name: 'Nearest Station',
      nameRoman: 'Nearest Station',
      latitude: 35.5,
      longitude: 135.0,
    };

    mockUseAtomValue
      .mockReturnValueOnce(seedFix(35.0, 135.0))
      .mockReturnValueOnce(false)
      .mockReturnValueOnce({ targetStationIds: [2] })
      .mockReturnValue(null);

    mockUseSetAtom.mockReturnValue(jest.fn());

    jest
      .spyOn(useApproachingStationModule, 'useApproachingStation')
      .mockReturnValue(approachingTarget);
    jest
      .spyOn(useNearestStationModule, 'useNearestStation')
      .mockReturnValue(farNearestStation);
    jest
      .spyOn(useNextStationModule, 'useNextStation')
      .mockReturnValue(approachingTarget);
    jest.spyOn(useCanGoForwardModule, 'useCanGoForward').mockReturnValue(true);
    jest.spyOn(useThresholdModule, 'useThreshold').mockReturnValue({
      arrivedThreshold: 100,
      approachingThreshold: 300,
    });
    jest
      .spyOn(useWrongDirectionDetectorModule, 'useWrongDirectionDetector')
      .mockReturnValue({
        isWrongDirection: false,
        isLoopLineWrongDirection: false,
      });

    renderHook(() => useRefreshStation(), {
      wrapper: ({ children }) => <Provider store={store}>{children}</Provider>,
    });

    expect(mockSendNotification).toHaveBeenCalled();
    const body = mockSendNotification.mock.calls[0][0].body;
    expect(body).toContain('Approaching Station');
    expect(body).not.toContain('Nearest Station');
  });

  // 回帰(#6366のR1廃止): ETA補助が有効でも到着圏はGPS精度だけで決まる。
  // 精度800mでの到着圏は arrivedThreshold(100)+min(400,150)=250m。廃止したR1圏
  // (100+min(400,500)=500m)の内側かつ通常圏の外側にあたる約350m地点へ現在地を置き、
  // ETAが最寄り駅の停車を示していても到着にならないことを確かめる。
  const setupEtaDwelling = (anchorKind: 'AT_STATION' | 'DEPARTED') => {
    // mockStation.id は Maybe<number> だが実体は 1。ETAのフェーズが指す駅IDを
    // 最寄り駅と一致させ、かつてR1が効いた条件をそのまま再現する。
    const stationId = mockStation.id as number;

    jest.spyOn(remoteConfigModule, 'isEtaAssistEnabled').mockReturnValue(true);

    // 駅(35.0,135.0)から約350m北。通常圏(250m)外・旧R1圏(500m)内。
    mockUseAtomValue
      .mockReturnValueOnce(seedFix(35.00315, 135.0, 800))
      .mockReturnValueOnce(false)
      .mockReturnValueOnce({ targetStationIds: [] })
      .mockReturnValue(null);

    const setStation = jest.fn();
    mockUseSetAtom.mockReturnValueOnce(setStation).mockReturnValue(jest.fn());

    jest
      .spyOn(useNearestStationModule, 'useNearestStation')
      .mockReturnValue(mockStation);
    jest
      .spyOn(useNextStationModule, 'useNextStation')
      .mockReturnValue(mockStation);
    jest.spyOn(useCanGoForwardModule, 'useCanGoForward').mockReturnValue(true);
    jest.spyOn(useThresholdModule, 'useThreshold').mockReturnValue({
      arrivedThreshold: 100,
      approachingThreshold: 300,
    });
    jest
      .spyOn(useWrongDirectionDetectorModule, 'useWrongDirectionDetector')
      .mockReturnValue({
        isWrongDirection: false,
        isLoopLineWrongDirection: false,
      });

    store.set(etaAnchorAtom, {
      stationId: anchorKind === 'DEPARTED' ? 99 : stationId,
      kind: anchorKind,
      observedAtMs: 0,
    });
    const getEtaPhaseNowSpy = jest
      .spyOn(etaPhaseNowModule, 'getEtaPhaseNow')
      .mockReturnValue({ kind: 'DWELLING', stationId });

    renderHook(() => useRefreshStation(), {
      wrapper: ({ children }) => <Provider store={store}>{children}</Provider>,
    });

    expect(setStation).toHaveBeenCalled();
    const updater = setStation.mock.calls[0][0] as (prev: any) => any;
    return { nextState: updater({}), getEtaPhaseNowSpy };
  };

  it('ETAが前方の次駅で停車中(旧R1の発動条件)でも到着圏を広げない', () => {
    const { nextState, getEtaPhaseNowSpy } = setupEtaDwelling('DEPARTED');
    expect(nextState.arrived).toBe(false);
    // 到着判定はETAのフェーズを一切参照しない
    expect(getEtaPhaseNowSpy).not.toHaveBeenCalled();
  });

  it('ETAが停車中の自駅を指していても到着圏を広げない', () => {
    const { nextState } = setupEtaDwelling('AT_STATION');
    expect(nextState.arrived).toBe(false);
  });

  it.each([true, false])(
    '保留解除後の測位で到着通知を再判定する（到着圏内 %s）',
    (withinRadius) => {
      let holding = true;
      let fix = seedFix(35, 135);
      const notify = { targetStationIds: [mockStation.id] };
      mockUseAtomValue.mockImplementation((atom) => {
        if (atom === holdingImuProgressAtom) return holding;
        if (atom === locationAtom) return fix;
        return atom === notifyState ? notify : null;
      });
      mockUseSetAtom.mockReturnValue(jest.fn());
      jest
        .spyOn(useApproachingStationModule, 'useApproachingStation')
        .mockReturnValue(undefined);
      jest
        .spyOn(useNearestStationModule, 'useNearestStation')
        .mockReturnValue(mockStation);
      jest
        .spyOn(useNextStationModule, 'useNextStation')
        .mockReturnValue(mockStation);
      jest
        .spyOn(useCanGoForwardModule, 'useCanGoForward')
        .mockReturnValue(true);
      jest
        .spyOn(useThresholdModule, 'useThreshold')
        .mockReturnValue({ arrivedThreshold: 100, approachingThreshold: 300 });
      jest
        .spyOn(useWrongDirectionDetectorModule, 'useWrongDirectionDetector')
        .mockReturnValue({
          isWrongDirection: false,
          isLoopLineWrongDirection: false,
        });
      const { rerender } = renderHook(useRefreshStation, {
        wrapper: ({ children }) => (
          <Provider store={store}>{children}</Provider>
        ),
      });
      expect(mockSendNotification).not.toHaveBeenCalled();
      holding = false;
      if (!withinRadius) fix = seedFix(35.005, 135);
      rerender({});
      expect(mockSendNotification).toHaveBeenCalledTimes(withinRadius ? 1 : 0);
    }
  );

  it.each([
    { speed: 14.63, latitude: 35.00117, expectedArrival: false },
    { speed: 14.63, latitude: 35.0004, expectedArrival: false },
    { speed: 0, latitude: 35.00117, expectedArrival: true },
    { speed: null, latitude: 35.00117, expectedArrival: true },
    { speed: 14.63, latitude: 35.0004, expectedArrival: false, gpsOnly: true },
  ])(
    '判定中の次の停車駅で、走行中は到着圏の外側で進めない ($speed, $latitude)',
    ({ speed, latitude, expectedArrival, gpsOnly = false }) => {
      const local = createStore();
      const line = { transportType: TransportType.Rail } as Station['line'];
      const origin = {
        ...mockStation,
        id: 20,
        groupId: 20,
        latitude: 35.01,
        line,
      };
      const target = { ...mockStation, line };
      const stations = [origin, target];
      local.set(stationsAtom, stations);
      local.set(stationAtom, origin);
      local.set(selectedBoundAtom, target);
      local.set(selectedDirectionAtom, 'INBOUND');
      local.set(arrivedAtom, true);
      if (!gpsOnly)
        local.set(showImuDepartureAtom, {
          leg: {
            fromId: 20,
            toId: 1,
            etaSeconds: 95,
            distanceM: 1100,
            missingPairs: [],
          },
          stations,
          bound: target,
          direction: 'INBOUND',
          etaDeparture: { observedAtMs: Date.now() - 15_000, clockMs: 0 },
        });
      local.set(locationAtom, {
        timestamp: Date.now(),
        coords: { latitude, longitude: 135, accuracy: 14.84, speed },
      } as LocationObject);
      mockUseAtomValue.mockImplementation((a) =>
        a === notifyState ? { targetStationIds: [1] } : local.get(a)
      );
      mockUseSetAtom.mockImplementation(
        (a) =>
          (...args) =>
            local.set(a, ...args)
      );
      jest
        .spyOn(useNearestStationModule, 'useNearestStation')
        .mockReturnValue(target);
      jest
        .spyOn(useApproachingStationModule, 'useApproachingStation')
        .mockReturnValue(target);
      jest
        .spyOn(useNextStationModule, 'useNextStation')
        .mockReturnValue(target);
      jest
        .spyOn(usePassedStationModule, 'usePassedStation')
        .mockReturnValue(undefined);
      jest
        .spyOn(useCanGoForwardModule, 'useCanGoForward')
        .mockReturnValue(true);
      jest.spyOn(useThresholdModule, 'useThreshold').mockReturnValue({
        arrivedThreshold: 200,
        approachingThreshold: 400,
      });
      jest
        .spyOn(useWrongDirectionDetectorModule, 'useWrongDirectionDetector')
        .mockReturnValue({
          isWrongDirection: false,
          isLoopLineWrongDirection: false,
        });
      const { rerender } = renderHook(useRefreshStation, {
        wrapper: ({ children }) => (
          <Provider store={local}>{children}</Provider>
        ),
      });
      expect(local.get(stationAtom)).toBe(expectedArrival ? target : origin);
      expect(local.get(arrivedAtom)).toBe(expectedArrival);
      expect(
        mockSendNotification.mock.calls.some(
          ([notification]) =>
            notification.body ===
            translate('notificationArrived', {
              station: (isJapanese ? target.name : target.nameRoman) ?? '',
            })
        )
      ).toBe(expectedArrival);
      if (speed === 14.63) {
        for (const [elapsed, measuredSpeed, arrived] of [
          [19_000, 5, false],
          [36_000, 0.4, true],
        ] as const) {
          jest.spyOn(Date, 'now').mockReturnValue(100_000 + elapsed);
          local.set(locationAtom, {
            timestamp: Date.now(),
            coords: {
              latitude,
              longitude: 135,
              accuracy: 14.84,
              speed: measuredSpeed,
            },
          } as LocationObject);
          rerender({});
          expect(local.get(arrivedAtom)).toBe(arrived);
        }
      }
      if (speed === 0) {
        const observe = (
          seconds: number,
          offset: number,
          measuredSpeed: number | null,
          expected: boolean
        ) => {
          jest.spyOn(Date, 'now').mockReturnValue(100_000 + seconds * 1000);
          local.set(locationAtom, {
            timestamp: Date.now(),
            coords: {
              latitude: latitude + offset,
              longitude: 135,
              accuracy: 15,
              speed: measuredSpeed,
            },
          } as LocationObject);
          rerender({});
          expect(local.get(arrivedAtom)).toBe(expected);
        };
        observe(20, 0.002, 0, true);
        observe(25, 0.002, null, true);
        observe(25, 0.003, null, true);
        observe(30, 0, null, true);
        observe(50, 0.003, null, true);
        observe(55, 0.004, null, false);
        observe(60, 0.005, 8, false);
      }
    }
  );

  it.each(['target', 'different station', 'stale fix'])(
    'only an accepted target approach advances the ETA display (%s)',
    (observation) => {
      const local = createStore();
      const line = { transportType: TransportType.Rail };
      const origin = {
        ...mockStation,
        id: 20,
        groupId: 20,
        latitude: 35.01,
        line,
      } as Station;
      const target = { ...mockStation, line } as Station;
      const stations = [origin, target];
      local.set(stationsAtom, stations);
      local.set(stationAtom, origin);
      local.set(selectedBoundAtom, target);
      local.set(selectedDirectionAtom, 'INBOUND');
      local.set(arrivedAtom, true);
      local.set(showImuDepartureAtom, {
        leg: {
          fromId: 20,
          toId: 1,
          etaSeconds: 120,
          distanceM: 1200,
          missingPairs: [],
        },
        stations,
        bound: target,
        direction: 'INBOUND',
        etaDeparture: { observedAtMs: 1000, clockMs: 0 },
      });
      local.set(locationAtom, {
        timestamp: observation === 'stale fix' ? 5000 : Date.now(),
        coords: { latitude: 35.002, longitude: 135, accuracy: 30 },
      } as LocationObject);
      mockUseAtomValue.mockImplementation((a) =>
        a === notifyState ? { targetStationIds: [1, 3] } : local.get(a)
      );
      mockUseSetAtom.mockReturnValue(jest.fn());
      jest
        .spyOn(useNearestStationModule, 'useNearestStation')
        .mockReturnValue(target);
      jest
        .spyOn(useApproachingStationModule, 'useApproachingStation')
        .mockReturnValue(
          observation === 'different station'
            ? { ...target, id: 3, groupId: 3 }
            : target
        );
      jest
        .spyOn(useNextStationModule, 'useNextStation')
        .mockReturnValue(target);
      jest
        .spyOn(useCanGoForwardModule, 'useCanGoForward')
        .mockReturnValue(true);
      jest
        .spyOn(useThresholdModule, 'useThreshold')
        .mockReturnValue({ arrivedThreshold: 100, approachingThreshold: 300 });
      const { rerender } = renderHook(useRefreshStation, {
        wrapper: ({ children }) => (
          <Provider store={local}>{children}</Provider>
        ),
      });
      rerender({});
      expect(mockSendNotification).toHaveBeenCalledTimes(
        observation === 'target' ? 1 : 0
      );
      expect(local.get(displayApproachingAtom)).toBe(observation === 'target');
    }
  );

  it('delivers each ETA approach and IMU arrival once during a GPS outage, including at the terminus', () => {
    let arrived = false;
    const notify = { targetStationIds: [mockStation.id] };
    mockUseAtomValue.mockImplementation((a) => {
      if (a === notifyState) return notify;
      if (a === holdingImuProgressAtom) return true;
      if (a === etaApproachStationAtom) return arrived ? null : mockStation;
      if (a === heldEtaArrivalStationAtom) return arrived ? mockStation : null;
      return null;
    });
    mockUseSetAtom.mockReturnValue(jest.fn());
    jest
      .spyOn(useNearestStationModule, 'useNearestStation')
      .mockReturnValue(undefined);
    jest
      .spyOn(useNextStationModule, 'useNextStation')
      .mockReturnValue(mockStation);
    jest
      .spyOn(useCanGoForwardModule, 'useCanGoForward')
      .mockImplementation(() => !arrived);
    jest
      .spyOn(useThresholdModule, 'useThreshold')
      .mockReturnValue({ arrivedThreshold: 100, approachingThreshold: 300 });
    const { rerender } = renderHook(useRefreshStation, {
      wrapper: ({ children }) => <Provider store={store}>{children}</Provider>,
    });
    expect(mockSendNotification).toHaveBeenCalledTimes(1);
    arrived = true;
    rerender({});
    rerender({});
    expect(mockSendNotification).toHaveBeenCalledTimes(2);
    expect(mockSendNotification.mock.calls[0][0].body).toMatch(
      /まもなく|Arriving/
    );
    expect(mockSendNotification.mock.calls[1][0].body).toMatch(
      /ただいま|Now stopping/
    );
  });

  it('手動補正時の古い測位は再適用せず、新しい測位から更新を再開する', () => {
    const localStore = createStore();
    const stations = [mockStation];
    const location = {
      timestamp: 1,
      coords: { latitude: 35, longitude: 135 },
    } as any;
    localStore.set(stationsAtom, stations);
    localStore.set(manualStationCorrectionAtom, {
      station: stations[0],
      location,
      stations,
    });
    localStore.set(locationAtom, location);
    let currentLocation = location;
    mockUseAtomValue.mockImplementation((atom) =>
      atom === locationAtom
        ? currentLocation
        : atom === notifyState
          ? { targetStationIds: [] }
          : localStore.get(atom)
    );
    const setStation = jest.fn();
    const setNavigation = jest.fn();
    mockUseSetAtom.mockImplementation((atom) =>
      atom === require('~/store/atoms/station').default
        ? setStation
        : setNavigation
    );
    jest
      .spyOn(useNearestStationModule, 'useNearestStation')
      .mockReturnValue(mockStation);
    jest
      .spyOn(useNextStationModule, 'useNextStation')
      .mockReturnValue(mockStation);
    jest.spyOn(useCanGoForwardModule, 'useCanGoForward').mockReturnValue(true);
    jest
      .spyOn(useThresholdModule, 'useThreshold')
      .mockReturnValue({ arrivedThreshold: 100, approachingThreshold: 300 });
    jest
      .spyOn(useWrongDirectionDetectorModule, 'useWrongDirectionDetector')
      .mockReturnValue({
        isWrongDirection: false,
        isLoopLineWrongDirection: false,
      });
    const { rerender } = renderHook(useRefreshStation, {
      wrapper: ({ children }) => (
        <Provider store={localStore}>{children}</Provider>
      ),
    });
    expect(setStation).not.toHaveBeenCalled();
    expect(setNavigation).not.toHaveBeenCalled();
    currentLocation = { ...location, timestamp: 2 };
    localStore.set(locationAtom, { ...currentLocation, timestamp: 3 });
    rerender({});
    expect(setStation).not.toHaveBeenCalled();
    expect(setNavigation).not.toHaveBeenCalled();
    currentLocation = localStore.get(locationAtom);
    rerender({});
    expect(setStation).toHaveBeenCalled();
  });

  describe('通過駅の取りこぼしからの自己修復', () => {
    const passedStation = {
      ...mockStation,
      id: 40,
      groupId: 40,
      latitude: 35.2,
      longitude: 135.0,
      stopCondition: StopCondition.Not,
    };
    const stalePrevStation = { ...mockStation, id: 50, groupId: 50 };

    const renderWithLocation = (latitude: number) => {
      mockUseAtomValue
        .mockReturnValueOnce(seedFix(latitude, 135.0))
        .mockReturnValueOnce(false)
        .mockReturnValueOnce({ targetStationIds: [] })
        .mockReturnValue(null);

      const setStation = jest.fn();
      const setNavigation = jest.fn();
      mockUseSetAtom
        .mockReturnValueOnce(setStation)
        .mockReturnValueOnce(setNavigation)
        .mockReturnValue(jest.fn());

      jest
        .spyOn(useNearestStationModule, 'useNearestStation')
        .mockReturnValue(mockStation);
      jest
        .spyOn(useNextStationModule, 'useNextStation')
        .mockReturnValue(mockStation);
      jest
        .spyOn(usePassedStationModule, 'usePassedStation')
        .mockReturnValue(passedStation);
      jest
        .spyOn(useCanGoForwardModule, 'useCanGoForward')
        .mockReturnValue(true);
      jest.spyOn(useThresholdModule, 'useThreshold').mockReturnValue({
        arrivedThreshold: 100,
        approachingThreshold: 300,
      });
      jest
        .spyOn(useWrongDirectionDetectorModule, 'useWrongDirectionDetector')
        .mockReturnValue({
          isWrongDirection: false,
          isLoopLineWrongDirection: false,
        });

      renderHook(() => useRefreshStation(), {
        wrapper: ({ children }) => (
          <Provider store={store}>{children}</Provider>
        ),
      });

      expect(setStation).toHaveBeenCalled();
      const updater = setStation.mock.calls[0][0] as (prev: any) => any;
      return {
        nextState: updater({ station: stalePrevStation }),
        setNavigation,
      };
    };

    it('到着していなければ、通り過ぎた通過駅へ現在駅を進める(到着は扱わない)', () => {
      // 最寄り駅(35.0,135.0)から約55km北。到着圏の外
      const { nextState, setNavigation } = renderWithLocation(35.5);
      expect(nextState.station).toBe(passedStation);
      expect(nextState.arrived).toBe(false);
      // ヘッダーの駅(停車駅)は動かさない
      expect(setNavigation).not.toHaveBeenCalled();
    });

    it('到着中は到着した最寄り駅が優先される', () => {
      const { nextState } = renderWithLocation(35.0);
      expect(nextState.station).toBe(mockStation);
      expect(nextState.arrived).toBe(true);
    });
  });
});
