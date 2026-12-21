import { act, renderHook, waitFor } from '@testing-library/react-native';
import * as Location from 'expo-location';
import getDistance from 'geolib/es/getDistance';
import { Provider, useAtomValue } from 'jotai';
import {
  LineType,
  OperationStatus,
  type Station,
  StopCondition,
} from '~/@types/graphql';
import { YAMANOTE_LINE_ID } from '~/constants';
import { useAutoModeEstimatedEnabled } from '~/hooks/useAutoModeEstimatedEnabled';
import * as useCurrentTrainTypeModule from '~/hooks/useCurrentTrainType';
import { useGraphQLQuery } from '~/hooks/useGraphQLQuery';
import { useLoopLine } from '~/hooks/useLoopLine';
import { useSimulationMode } from '~/hooks/useSimulationMode';
import {
  GET_CONNECTED_TRAIN_ROUTE,
  GET_ESTIMATED_CONNECTED_TRAIN_ROUTE,
  GET_ESTIMATED_TRAIN_ROUTE,
  GET_TRAIN_ROUTE,
} from '~/lib/graphql/queries';
import { store } from '~/store';
import { locationAtom } from '~/store/atoms/location';
import { manualStationCorrectionAtom } from '~/store/atoms/manualStationCorrection';
import { resetFirstSpeechAtom } from '~/store/atoms/speech';
import * as trainSpeedModule from '~/utils/trainSpeed';

jest.mock('jotai', () => ({
  ...jest.requireActual('jotai'),
  useAtomValue: jest.fn(),
}));

jest.mock('~/store/atoms/station', () => ({
  __esModule: true,
  default: { toString: () => 'stationState' },
  stationAtom: { toString: () => 'stationAtom' },
  stationsAtom: { toString: () => 'stationsAtom' },
  selectedDirectionAtom: { toString: () => 'selectedDirectionAtom' },
  selectedBoundAtom: { toString: () => 'selectedBoundAtom' },
}));

jest.mock('~/store/atoms/navigation', () => ({
  __esModule: true,
  default: { toString: () => 'navigationState' },
  autoModeEnabledAtom: { toString: () => 'autoModeEnabledAtom' },
}));

jest.mock('~/store/atoms/speech', () => ({
  __esModule: true,
  default: { toString: () => 'speechState' },
  resetFirstSpeechAtom: { toString: () => 'resetFirstSpeechAtom' },
}));

jest.mock('~/store', () => ({
  store: {
    get: jest.fn(() => null),
    set: jest.fn(),
  },
}));

jest.mock('~/store/atoms/location', () => ({
  locationAtom: { toString: () => 'locationAtom' },
}));

// オートモードの走らせ方のフラグ(auto_mode_estimated_enabled)。各テストの既定は
// 到着時間推定の見込みで走る側(true)で、従来の値で走る側は個別に false にする
jest.mock('~/hooks/useAutoModeEstimatedEnabled', () => ({
  useAutoModeEstimatedEnabled: jest.fn(() => true),
}));

jest.mock('~/hooks/useLoopLine', () => ({
  useLoopLine: jest.fn(() => ({
    isLoopLine: false,
  })),
}));

jest.mock('~/hooks/useGraphQLQuery', () => ({
  useGraphQLQuery: jest.fn(),
}));

jest.mock('expo-location', () => ({
  hasStartedLocationUpdatesAsync: jest.fn(),
  stopLocationUpdatesAsync: jest.fn(),
  Accuracy: {
    Highest: 4,
    High: 3,
    Balanced: 2,
    Low: 1,
    Lowest: 0,
  },
}));

const mockStation = (
  id: number,
  groupId: number,
  lat: number,
  lon: number,
  lineId = YAMANOTE_LINE_ID
): Station =>
  ({
    __typename: 'Station',
    id,
    groupId,
    name: `Station ${id}`,
    nameKatakana: `ステーション${id}`,
    nameRoman: `Station ${id}`,
    nameChinese: undefined,
    nameKorean: undefined,
    threeLetterCode: undefined,
    latitude: lat,
    longitude: lon,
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
    line: { id: lineId, lineType: LineType.Normal },
    trainType: undefined,
  }) as unknown as Station;

const mockPassStation = (
  id: number,
  groupId: number,
  lat: number,
  lon: number
): Station => ({
  ...mockStation(id, groupId, lat, lon),
  stopCondition: StopCondition.Not,
});

const mockLocationObject = (lat: number, lon: number) => ({
  coords: {
    latitude: lat,
    longitude: lon,
    accuracy: 0,
    altitude: null,
    mslAltitude: null,
    altitudeAccuracy: null,
    speed: 0,
    heading: null,
  },
  timestamp: 100000,
});

// store は実物と同じく、書いた値を次の get で読み返せるようにする。
// useSimulationMode は locationAtom の現在値と比べて変わらない位置を書かないため、
// 固定値を返す get では「書いた後の状態」と比べられず、書き込みの有無を検証できない。
const storeValues = new Map<unknown, unknown>();

/** テスト開始時点で store に入っている値を設定するヘルパー */
const seedStore = (atom: unknown, value: unknown) => {
  storeValues.set(atom, value);
};

/** useAtomValueの戻り値を設定するヘルパー */
const setupAtomMocks = (
  stationStateValue: {
    station?: Station | null;
    stations: Station[];
    selectedDirection: 'INBOUND' | 'OUTBOUND';
  },
  navigationStateValue: { autoModeEnabled: boolean }
) => {
  // biome-ignore lint/suspicious/noExplicitAny: モック用コールバックの引数型が不明
  (useAtomValue as jest.Mock).mockImplementation((atom: any) => {
    switch (atom.toString()) {
      case 'stationAtom':
        return stationStateValue.station ?? null;
      case 'stationsAtom':
        return stationStateValue.stations;
      case 'selectedDirectionAtom':
        return stationStateValue.selectedDirection;
      case 'autoModeEnabledAtom':
        return navigationStateValue.autoModeEnabled;
      default:
        return storeValues.get(atom);
    }
  });
};

/**
 * useGraphQLQuery(GET_TRAIN_ROUTE) のモック応答を設定する。
 * 接続駅の重複を含む、API の進行順で駅を渡す。
 */
const mockTrainRoute = (
  stationsInWalkOrder: Station[],
  overrides: {
    maxSpeed?: number;
    accel?: number;
    decel?: number;
    // 駅ごとの trackDistanceFromPrevious。省略時は直線距離だけを返す
    trackDistances?: (number | null)[];
    // 駅ごとの [到着, 出発] の見込み(分)。model: Estimated の応答にあたる
    timings?: [number, number][];
  } = {}
) => {
  const {
    maxSpeed = 30,
    accel = 1.0,
    decel = 1.5,
    trackDistances,
    timings,
  } = overrides;

  const segments = stationsInWalkOrder.map((s, i) => {
    const prev = stationsInWalkOrder[i - 1];
    const distanceFromPrevious =
      i === 0 ||
      prev?.latitude == null ||
      prev?.longitude == null ||
      s.latitude == null ||
      s.longitude == null
        ? 0
        : getDistance(
            { latitude: prev.latitude, longitude: prev.longitude },
            { latitude: s.latitude, longitude: s.longitude }
          );

    return {
      __typename: 'TrainRouteSegment' as const,
      station: {
        __typename: 'StationNested' as const,
        groupId: s.groupId,
        trackDistanceFromPrevious: trackDistances?.[i] ?? null,
      },
      distanceFromPrevious,
      maxAcceleration: accel,
      maxDeceleration: decel,
      maxSpeed,
      arrivalCumulativeMinutes: timings?.[i]?.[0] ?? null,
      departureCumulativeMinutes: timings?.[i]?.[1] ?? null,
    };
  });

  (useGraphQLQuery as jest.Mock).mockReturnValue({
    data: { trainRoute: { __typename: 'TrainRouteResponse', segments } },
    loading: false,
    error: undefined,
  });
};

describe('useSimulationMode', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date(100000));

    storeValues.clear();
    (store.get as jest.Mock).mockImplementation(
      (atom: unknown) => storeValues.get(atom) ?? null
    );
    (store.set as jest.Mock).mockImplementation(
      (atom: unknown, value: unknown) => {
        storeValues.set(atom, value);
      }
    );

    // 各テストは非ループ線を前提とする。ループ線テストで上書きした実装が
    // 後続テストへ漏れないよう毎回明示的にリセットする。
    (useLoopLine as jest.Mock).mockReturnValue({ isLoopLine: false });
    (useAutoModeEstimatedEnabled as jest.Mock).mockReturnValue(true);

    jest
      .spyOn(useCurrentTrainTypeModule, 'useCurrentTrainType')
      .mockReturnValue(null);

    (useGraphQLQuery as jest.Mock).mockReturnValue({
      data: undefined,
      loading: false,
      error: undefined,
    });

    (Location.hasStartedLocationUpdatesAsync as jest.Mock).mockResolvedValue(
      false
    );
    (Location.stopLocationUpdatesAsync as jest.Mock).mockResolvedValue(
      undefined
    );
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
    jest.clearAllMocks();
  });

  it.each(['INBOUND', 'OUTBOUND'] as const)(
    '同じIDが再登場しても選択した後の区間から再開する（%s）',
    (direction) => {
      const first = mockStation(1, 1, 35, 139);
      const selected = { ...first };
      const walkOrder = [
        first,
        mockStation(2, 2, 34.99, 139),
        selected,
        mockStation(3, 3, 35.01, 139),
      ];
      const stations =
        direction === 'INBOUND' ? walkOrder : walkOrder.slice().reverse();
      const state = { stations, station: first, selectedDirection: direction };
      setupAtomMocks(state, { autoModeEnabled: true });
      mockTrainRoute(walkOrder);
      const { rerender } = renderHook(useSimulationMode);
      act(() => jest.advanceTimersByTime(5000));
      state.station = selected;
      seedStore(manualStationCorrectionAtom, {
        station: selected,
        stations,
        location: store.get(locationAtom),
      });
      rerender({});
      act(() => jest.advanceTimersByTime(5000));
      // 先の出現からは南へ、選択した後の出現からは北へ進む。
      expect(store.get(locationAtom)?.coords.latitude).toBeGreaterThan(35);
    }
  );

  it.each([
    ['INBOUND', false],
    ['OUTBOUND', false],
    ['INBOUND', true],
    ['OUTBOUND', true],
  ] as const)(
    '手動指定した駅から再開する（%s、通過駅=%s）',
    (direction, pass) => {
      const stations = [
        mockStation(1, 1, 35, 139),
        mockStation(2, 2, 35.01, 139),
        mockStation(3, 3, 35.02, 139),
        mockStation(4, 4, 35.03, 139),
      ];
      const target = stations[direction === 'INBOUND' ? 2 : 1];
      if (pass) target.stopCondition = StopCondition.Not;
      const walkOrder =
        direction === 'INBOUND' ? stations : stations.slice().reverse();
      const state = {
        stations,
        station: walkOrder[0],
        selectedDirection: direction,
      };
      setupAtomMocks(state, { autoModeEnabled: true });
      mockTrainRoute(walkOrder);
      const { rerender } = renderHook(useSimulationMode);
      act(() => jest.advanceTimersByTime(10000));

      const select = (station: Station) => {
        state.station = station;
        seedStore(manualStationCorrectionAtom, {
          station,
          stations,
          location: store.get(locationAtom),
        });
        rerender({});
        expect(store.get(locationAtom)?.coords.latitude).toBe(station.latitude);
      };
      select(target);
      act(() => jest.advanceTimersByTime(5000));
      const after = store.get(locationAtom)?.coords.latitude;
      if (direction === 'INBOUND')
        expect(after).toBeGreaterThan(target.latitude ?? 0);
      else expect(after).toBeLessThan(target.latitude ?? 0);

      // 同じ駅を再選択した場合も、古い距離を残さず選択地点へ戻す。
      select(target);
      act(() => jest.advanceTimersByTime(1000));
      // 後方の駅も指定でき、次のティックで元の区間へ戻らない。
      select(walkOrder[0]);
      act(() => jest.advanceTimersByTime(1000));
      expect(
        Math.abs(
          (store.get(locationAtom)?.coords.latitude ?? 0) -
            (walkOrder[0].latitude ?? 0)
        )
      ).toBeLessThan(0.001);

      select(target);
      act(() => jest.advanceTimersByTime(300000));
      // 通過駅の途中からでも終点まで到達する（距離の端数を落とさない）。
      expect(store.get(locationAtom)?.coords.latitude).toBe(
        walkOrder.at(-1)?.latitude
      );
    }
  );

  it.each(['INBOUND', 'OUTBOUND'] as const)(
    '経路外の同一グループ駅では移動せず、経路上の接続駅は補正する（%s）',
    (direction) => {
      const start = mockStation(1, 1, 35, 139);
      const junctionBefore = mockStation(2, 2, 35.01, 139);
      const junctionAfter = mockStation(3, 2, 35.011, 139);
      const end = mockStation(4, 4, 35.02, 139);
      const stations = [start, junctionBefore, junctionAfter, end];
      const kept = direction === 'INBOUND' ? junctionBefore : junctionAfter;
      const dropped = direction === 'INBOUND' ? junctionAfter : junctionBefore;
      const walkOrder =
        direction === 'INBOUND' ? [start, kept, end] : [end, kept, start];
      const state = {
        stations,
        station: walkOrder[0],
        selectedDirection: direction,
      };
      setupAtomMocks(state, { autoModeEnabled: true });
      mockTrainRoute(walkOrder);
      const { rerender } = renderHook(useSimulationMode);
      act(() => jest.advanceTimersByTime(5000));

      const select = (station: Station) => {
        state.station = station;
        seedStore(manualStationCorrectionAtom, {
          station,
          stations,
          location: store.get(locationAtom),
        });
        rerender({});
      };
      const movingLocation = store.get(locationAtom);
      select(mockStation(5, 2, 35.012, 139));
      expect(store.get(locationAtom)).toBe(movingLocation);
      act(() => jest.advanceTimersByTime(1000));
      expect(
        Math.abs(
          (store.get(locationAtom)?.coords.latitude ?? 0) -
            (walkOrder[0].latitude ?? 0)
        )
      ).toBeLessThan(0.001);

      // 同じIDの別オブジェクトでも、残された経路駅への直接指定は維持する。
      select({ ...kept });
      expect(store.get(locationAtom)?.coords.latitude).toBe(kept.latitude);
      act(() => jest.advanceTimersByTime(3000));
      expect(store.get(locationAtom)?.coords.latitude).not.toBe(kept.latitude);

      // 方向によって除かれた接続駅は、経路に含まれるので同じグループへ補正する。
      select(dropped);
      expect(store.get(locationAtom)?.coords.latitude).toBe(kept.latitude);
      act(() => jest.advanceTimersByTime(3000));
      const after = store.get(locationAtom)?.coords.latitude ?? 0;
      if (direction === 'INBOUND')
        expect(after).toBeGreaterThan(kept.latitude ?? 0);
      else expect(after).toBeLessThan(kept.latitude ?? 0);
    }
  );

  it('通常の現在駅更新では走行位置を戻さず、終点での手動指定では停車待ちを解除する', () => {
    const stations = [
      mockStation(1, 1, 35, 139),
      mockStation(2, 2, 35.01, 139),
      mockStation(3, 3, 35.02, 139),
    ];
    const state = {
      stations,
      station: stations[0],
      selectedDirection: 'INBOUND' as const,
    };
    setupAtomMocks(state, { autoModeEnabled: true });
    mockTrainRoute(stations);
    const { rerender } = renderHook(useSimulationMode);
    act(() => jest.advanceTimersByTime(10000));
    const movingLocation = store.get(locationAtom);
    expect(movingLocation?.coords.mslAltitude).toBeNull();
    state.station = stations[1];
    rerender({});
    expect(store.get(locationAtom)).toBe(movingLocation);

    seedStore(manualStationCorrectionAtom, {
      station: stations[2],
      stations,
      location: movingLocation,
    });
    rerender({});
    act(() => jest.advanceTimersByTime(30000));
    expect(store.get(locationAtom)?.coords.latitude).toBe(stations[2].latitude);
    seedStore(manualStationCorrectionAtom, {
      station: stations[1],
      stations,
      location: store.get(locationAtom),
    });
    rerender({});
    act(() => jest.advanceTimersByTime(3000));
    expect(store.get(locationAtom)?.coords.latitude).toBeGreaterThan(
      stations[1].latitude ?? 0
    );
    expect(store.get(locationAtom)?.coords.latitude).toBeLessThan(
      stations[2].latitude ?? 0
    );
  });

  it('自動モードが無効の場合は何もしない', () => {
    setupAtomMocks(
      { stations: [], selectedDirection: 'OUTBOUND' },
      { autoModeEnabled: false }
    );

    renderHook(() => useSimulationMode(), {
      wrapper: ({ children }) => <Provider>{children}</Provider>,
    });

    expect(Location.hasStartedLocationUpdatesAsync).not.toHaveBeenCalled();
    expect(store.set).not.toHaveBeenCalled();
  });

  it('自動モード有効の場合でも駅がなければ位置を設定しない', () => {
    setupAtomMocks(
      { stations: [], selectedDirection: 'OUTBOUND' },
      { autoModeEnabled: true }
    );

    renderHook(() => useSimulationMode(), {
      wrapper: ({ children }) => <Provider>{children}</Provider>,
    });

    // 駅が空なので store.set(locationAtom, ...) は呼ばれない
    const locationSetCalls = (store.set as jest.Mock).mock.calls.filter(
      (call) => call[0] === locationAtom
    );
    expect(locationSetCalls).toHaveLength(0);
  });

  it('自動モードが有効で位置情報更新が開始されている場合、停止する', async () => {
    setupAtomMocks(
      { stations: [], selectedDirection: 'OUTBOUND' },
      { autoModeEnabled: true }
    );

    (Location.hasStartedLocationUpdatesAsync as jest.Mock).mockResolvedValue(
      true
    );

    renderHook(() => useSimulationMode(), {
      wrapper: ({ children }) => <Provider>{children}</Provider>,
    });

    await waitFor(
      () => {
        expect(Location.stopLocationUpdatesAsync).toHaveBeenCalledTimes(1);
      },
      { timeout: 3000 }
    );
  });

  describe('開始駅の決定（resolveStartIndex）', () => {
    it.each([0, null])(
      '開始駅と同じ位置では海抜高度が未取得になるときだけ書き込む（変更前 %s）',
      (mslAltitude) => {
        const station = mockStation(1, 1, 35.681, 139.767);
        setupAtomMocks(
          { station, stations: [station], selectedDirection: 'INBOUND' },
          { autoModeEnabled: true }
        );
        const location = mockLocationObject(35.681, 139.767);
        seedStore(locationAtom, {
          ...location,
          coords: {
            ...location.coords,
            accuracy: null,
            speed: null,
            mslAltitude,
          },
        });

        renderHook(useSimulationMode);

        expect(store.get(locationAtom)?.coords.mslAltitude).toBeNull();
        const writes = (store.set as jest.Mock).mock.calls.filter(
          ([atom]) => atom === locationAtom
        );
        expect(writes).toHaveLength(mslAltitude === null ? 0 : 1);
      }
    );

    it('currentStationが対象路線に含まれる場合、その駅から開始する', () => {
      const stations = [
        mockStation(1, 1, 35.681, 139.767),
        mockStation(2, 2, 35.691, 139.777),
        mockStation(3, 3, 35.701, 139.787),
      ];

      setupAtomMocks(
        {
          station: stations[1],
          stations,
          selectedDirection: 'OUTBOUND',
        },
        { autoModeEnabled: true }
      );

      seedStore(locationAtom, mockLocationObject(35.691, 139.777));

      renderHook(() => useSimulationMode(), {
        wrapper: ({ children }) => <Provider>{children}</Provider>,
      });

      // OUTBOUNDなのでreverse → [3,2,1]の順。station[1](id=2)のインデックスは1
      const locationSetCalls = (store.set as jest.Mock).mock.calls.filter(
        (call) => call[0] === locationAtom
      );
      expect(locationSetCalls.length).toBeGreaterThan(0);

      const initialSetCall = locationSetCalls[0][1];
      expect(initialSetCall.coords.latitude).toBe(stations[1].latitude);
      expect(initialSetCall.coords.longitude).toBe(stations[1].longitude);
    });

    it('currentStationが対象路線に含まれない場合、座標から最寄り停車駅を探す', () => {
      const stations = [
        mockStation(1, 1, 35.681, 139.767),
        mockStation(2, 2, 35.691, 139.777),
        mockStation(3, 3, 35.701, 139.787),
      ];

      // 別路線の駅（id=99）で、座標的にはstations[2]に最も近い
      const otherLineStation = mockStation(99, 99, 35.7, 139.786, 9999);

      setupAtomMocks(
        {
          station: otherLineStation,
          stations,
          selectedDirection: 'INBOUND',
        },
        { autoModeEnabled: true }
      );

      seedStore(locationAtom, mockLocationObject(35.7, 139.786));

      renderHook(() => useSimulationMode(), {
        wrapper: ({ children }) => <Provider>{children}</Provider>,
      });

      const locationSetCalls = (store.set as jest.Mock).mock.calls.filter(
        (call) => call[0] === locationAtom
      );
      expect(locationSetCalls.length).toBeGreaterThan(0);

      // INBOUND → 駅順はそのまま [1,2,3]。座標的にstations[2]が最寄り
      const initialSetCall = locationSetCalls[0][1];
      expect(initialSetCall.coords.latitude).toBe(stations[2].latitude);
      expect(initialSetCall.coords.longitude).toBe(stations[2].longitude);
    });

    it('currentStationがnullの場合、先頭の駅から開始する', () => {
      const stations = [
        mockStation(1, 1, 35.681, 139.767),
        mockStation(2, 2, 35.691, 139.777),
      ];

      setupAtomMocks(
        {
          station: null,
          stations,
          selectedDirection: 'OUTBOUND',
        },
        { autoModeEnabled: true }
      );

      seedStore(locationAtom, mockLocationObject(35.681, 139.767));

      renderHook(() => useSimulationMode(), {
        wrapper: ({ children }) => <Provider>{children}</Provider>,
      });

      const locationSetCalls = (store.set as jest.Mock).mock.calls.filter(
        (call) => call[0] === locationAtom
      );
      expect(locationSetCalls.length).toBeGreaterThan(0);

      // OUTBOUNDなのでreverse → [2,1]。nullフォールバックで先頭=stations[1](id=2)
      const initialSetCall = locationSetCalls[0][1];
      expect(initialSetCall.coords.latitude).toBe(stations[1].latitude);
      expect(initialSetCall.coords.longitude).toBe(stations[1].longitude);
    });

    it('currentStationが通過駅の場合、座標から最寄り停車駅を選ぶ', () => {
      const stations = [
        mockStation(1, 1, 35.681, 139.767),
        mockPassStation(2, 2, 35.699, 139.786), // 通過駅（currentStation、station 3に近い座標）
        mockStation(3, 3, 35.701, 139.787),
      ];

      setupAtomMocks(
        {
          station: stations[1], // 通過駅を現在駅として設定
          stations,
          selectedDirection: 'INBOUND',
        },
        { autoModeEnabled: true }
      );

      seedStore(locationAtom, mockLocationObject(35.699, 139.786));

      renderHook(() => useSimulationMode(), {
        wrapper: ({ children }) => <Provider>{children}</Provider>,
      });

      const locationSetCalls = (store.set as jest.Mock).mock.calls.filter(
        (call) => call[0] === locationAtom
      );
      expect(locationSetCalls.length).toBeGreaterThan(0);

      // 通過駅(id=2)はdirectIndexで見つかるがgetIsPassでスキップされ、
      // 座標フォールバックで最寄り停車駅のstations[2](id=3)が選ばれる
      const initialSetCall = locationSetCalls[0][1];
      expect(initialSetCall.coords.latitude).toBe(stations[2].latitude);
      expect(initialSetCall.coords.longitude).toBe(stations[2].longitude);
    });

    it('フォールバックで通過駅をスキップして最寄り停車駅を選ぶ', () => {
      const stations = [
        mockStation(1, 1, 35.681, 139.767),
        mockPassStation(2, 2, 35.7, 139.786), // 通過駅（座標的に最も近い）
        mockStation(3, 3, 35.701, 139.787),
      ];

      // 別路線の駅、座標的にはpassStation(id=2)に最も近い
      const otherLineStation = mockStation(99, 99, 35.7, 139.786, 9999);

      setupAtomMocks(
        {
          station: otherLineStation,
          stations,
          selectedDirection: 'INBOUND',
        },
        { autoModeEnabled: true }
      );

      seedStore(locationAtom, mockLocationObject(35.7, 139.786));

      renderHook(() => useSimulationMode(), {
        wrapper: ({ children }) => <Provider>{children}</Provider>,
      });

      const locationSetCalls = (store.set as jest.Mock).mock.calls.filter(
        (call) => call[0] === locationAtom
      );
      expect(locationSetCalls.length).toBeGreaterThan(0);

      // 通過駅(id=2)はスキップされ、停車駅のうち最寄りのstations[2](id=3)が選ばれる
      const initialSetCall = locationSetCalls[0][1];
      expect(initialSetCall.coords.latitude).toBe(stations[2].latitude);
      expect(initialSetCall.coords.longitude).toBe(stations[2].longitude);
    });
  });

  describe('シミュレーション進行', () => {
    it('全ての位置更新がstore.setを使用する（setLocationを使わない）', () => {
      const stations = [
        mockStation(1, 1, 35.681, 139.767),
        mockStation(2, 2, 35.691, 139.777),
      ];

      setupAtomMocks(
        {
          station: stations[0],
          stations,
          selectedDirection: 'OUTBOUND',
        },
        { autoModeEnabled: true }
      );

      mockTrainRoute([...stations].reverse());

      seedStore(locationAtom, mockLocationObject(35.691, 139.777));

      renderHook(() => useSimulationMode(), {
        wrapper: ({ children }) => <Provider>{children}</Provider>,
      });

      jest.advanceTimersByTime(3000);

      // store.setがlocationAtomに対して呼ばれている
      const locationSetCalls = (store.set as jest.Mock).mock.calls.filter(
        (call) => call[0] === locationAtom
      );
      expect(locationSetCalls.length).toBeGreaterThan(0);
    });

    it('インターバルで位置情報が定期的に更新される', () => {
      const stations = [
        mockStation(1, 1, 35.681, 139.767),
        mockStation(2, 2, 35.691, 139.777),
      ];

      setupAtomMocks(
        {
          station: stations[0],
          stations,
          selectedDirection: 'OUTBOUND',
        },
        { autoModeEnabled: true }
      );

      mockTrainRoute([...stations].reverse());

      seedStore(locationAtom, mockLocationObject(35.681, 139.767));

      const { unmount } = renderHook(() => useSimulationMode(), {
        wrapper: ({ children }) => <Provider>{children}</Provider>,
      });

      const callsBefore = (store.set as jest.Mock).mock.calls.filter(
        (call) => call[0] === locationAtom
      ).length;

      jest.advanceTimersByTime(3000);

      const callsAfter = (store.set as jest.Mock).mock.calls.filter(
        (call) => call[0] === locationAtom
      ).length;

      // インターバルにより追加の位置更新が行われる
      expect(callsAfter).toBeGreaterThan(callsBefore);

      unmount();
    });

    it('セグメント終端で0km/hの停車を入れる', () => {
      const stations = [
        mockStation(1, 1, 35.681, 139.767),
        mockStation(2, 2, 35.691, 139.777),
      ];

      setupAtomMocks(
        {
          station: stations[0],
          stations,
          selectedDirection: 'INBOUND',
        },
        { autoModeEnabled: true }
      );

      mockTrainRoute(stations);

      jest
        .spyOn(trainSpeedModule, 'generateTrainSpeedProfile')
        .mockReturnValue([2000]);

      seedStore(locationAtom, mockLocationObject(35.681, 139.767));

      renderHook(() => useSimulationMode(), {
        wrapper: ({ children }) => <Provider>{children}</Provider>,
      });

      jest.advanceTimersByTime(3000);

      const locationSetCalls = (store.set as jest.Mock).mock.calls
        .filter((call) => call[0] === locationAtom)
        .map((call) => call[1]);

      expect(locationSetCalls.some((loc) => loc?.coords?.speed === 0)).toBe(
        true
      );
    });

    it('終点到達後は即座に折り返さず終点で停車し続ける', () => {
      // 終点の駅から開始する → 終点の駅には次の停車駅が無い → 即座に終点扱い
      const stations = [
        mockStation(1, 1, 35.691, 139.777),
        mockStation(2, 2, 35.681, 139.767),
      ];

      setupAtomMocks(
        {
          station: stations[1],
          stations,
          selectedDirection: 'INBOUND',
        },
        { autoModeEnabled: true }
      );

      mockTrainRoute(stations);

      // dwell処理内でstore.getが呼ばれる
      seedStore(locationAtom, mockLocationObject(35.681, 139.767));

      // 終点の駅の速度プロファイルは空（次の停車駅が無い）なので
      // interval tick 1: speeds=[], i(0)>=0 → dwellPending=true
      // interval tick 2以降: dwell handler → nextSegment=-1 → 終点で停車し
      //   TERMINAL_DWELL_TICKS に達するまで方面逆転せず待機し続ける。
      // 待機中は始発駅へワープせず、終点座標で speed=0 のまま留まる。
      // 位置が変わらない間は locationAtom を書かない。
      renderHook(() => useSimulationMode(), {
        wrapper: ({ children }) => <Provider>{children}</Provider>,
      });

      // 6秒分進める（待機継続中）
      jest.advanceTimersByTime(6000);

      const locationSetCalls = (store.set as jest.Mock).mock.calls
        .filter((call) => call[0] === locationAtom)
        .map((call) => call[1]);

      // 書いた位置はすべて終点座標で、始発駅へワープしない
      expect(locationSetCalls.length).toBeGreaterThan(0);
      for (const loc of locationSetCalls) {
        expect(loc.coords.latitude).toBe(stations[1].latitude);
        expect(loc.coords.longitude).toBe(stations[1].longitude);
      }
      // speed=0 を書くのは停車に入った1回だけで、同じ位置を毎秒書き直さない
      const dwellCalls = locationSetCalls.filter(
        (loc) => loc?.coords?.speed === 0
      );
      expect(dwellCalls).toHaveLength(1);
      expect(
        (store.get(locationAtom) as ReturnType<typeof mockLocationObject>)
          .coords.speed
      ).toBe(0);

      // 待機時間(60ティック)未満では方面逆転(selectedDirection書き込み)は起きない
      const directionSetCalls = (store.set as jest.Mock).mock.calls.filter(
        (call) => call[0]?.toString?.() === 'selectedDirectionAtom'
      );
      expect(directionSetCalls).toHaveLength(0);
    });

    it('終点で約1分停車したのち方面を逆転して折り返す', () => {
      const stations = [
        mockStation(1, 1, 35.681, 139.767),
        mockStation(2, 2, 35.691, 139.777),
      ];

      setupAtomMocks(
        {
          station: stations[0],
          stations,
          selectedDirection: 'INBOUND',
        },
        { autoModeEnabled: true }
      );

      mockTrainRoute(stations);

      // 1駅1ティックで終点まで到達させる
      jest
        .spyOn(trainSpeedModule, 'generateTrainSpeedProfile')
        .mockReturnValue([2000]);

      // resetFirstSpeechAtom は非ゼロの数値を入れておく。
      // 非ゼロ(3)にすることで「現在値 + 1」を読んでいることを検証できる（固定値1だと通ってしまう）。
      seedStore(resetFirstSpeechAtom, 3);
      seedStore(locationAtom, mockLocationObject(35.691, 139.777));

      renderHook(() => useSimulationMode(), {
        wrapper: ({ children }) => <Provider>{children}</Provider>,
      });

      // 終点到達 + 30秒程度の停車。まだ待機時間(約60秒)に満たないので折り返さない
      jest.advanceTimersByTime(30000);

      let directionSetCalls = (store.set as jest.Mock).mock.calls.filter(
        (call) => call[0]?.toString?.() === 'selectedDirectionAtom'
      );
      expect(directionSetCalls).toHaveLength(0);
      // 折り返す前は初回放送の再発火も起きない
      expect(
        (store.set as jest.Mock).mock.calls.filter(
          (call) => call[0]?.toString?.() === 'resetFirstSpeechAtom'
        )
      ).toHaveLength(0);

      // さらに進めて待機時間を超過させると方面(selectedDirection/selectedBound)が逆転する
      jest.advanceTimersByTime(40000);

      directionSetCalls = (store.set as jest.Mock).mock.calls.filter(
        (call) => call[0]?.toString?.() === 'selectedDirectionAtom'
      );
      expect(directionSetCalls.length).toBeGreaterThanOrEqual(1);
      // INBOUND → OUTBOUND へ逆転
      expect(directionSetCalls[0][1]).toBe('OUTBOUND');

      // 折り返し後の行き先(selectedBound)も更新される
      const boundSetCalls = (store.set as jest.Mock).mock.calls.filter(
        (call) => call[0]?.toString?.() === 'selectedBoundAtom'
      );
      expect(boundSetCalls.length).toBeGreaterThanOrEqual(1);

      // 折り返し時に初回放送(firstSpeech)が再発火する(resetFirstSpeechをインクリメント)。
      // 現在値3 + 1 = 4 が設定され、二重発火せず1回だけ呼ばれることを検証する。
      const resetFirstSpeechCalls = (store.set as jest.Mock).mock.calls.filter(
        (call) => call[0]?.toString?.() === 'resetFirstSpeechAtom'
      );
      expect(resetFirstSpeechCalls).toHaveLength(1);
      expect(resetFirstSpeechCalls[0][1]).toBe(4);
    });

    it('trainRouteの取得に失敗したら終点扱いにせず発車駅で停車し続ける', () => {
      const stations = [
        mockStation(1, 1, 35.681, 139.767),
        mockStation(2, 2, 35.691, 139.777),
        mockStation(3, 3, 35.701, 139.787),
      ];

      setupAtomMocks(
        {
          station: stations[0],
          stations,
          selectedDirection: 'INBOUND',
        },
        { autoModeEnabled: true }
      );

      (useGraphQLQuery as jest.Mock).mockReturnValue({
        data: undefined,
        loading: false,
        error: new Error('line group was not found'),
      });
      jest.spyOn(console, 'error').mockImplementation(() => {});

      seedStore(locationAtom, mockLocationObject(35.681, 139.767));

      renderHook(() => useSimulationMode(), {
        wrapper: ({ children }) => <Provider>{children}</Provider>,
      });

      // 終点の待機時間(約60秒)を超えても方面は逆転しない
      jest.advanceTimersByTime(70000);

      const directionSetCalls = (store.set as jest.Mock).mock.calls.filter(
        (call) => call[0]?.toString?.() === 'selectedDirectionAtom'
      );
      expect(directionSetCalls).toHaveLength(0);
      const boundSetCalls = (store.set as jest.Mock).mock.calls.filter(
        (call) => call[0]?.toString?.() === 'selectedBoundAtom'
      );
      expect(boundSetCalls).toHaveLength(0);

      // 発車駅の座標で speed=0 のまま留まる
      const locationSetCalls = (store.set as jest.Mock).mock.calls
        .filter((call) => call[0] === locationAtom)
        .map((call) => call[1]);
      expect(locationSetCalls.length).toBeGreaterThan(0);
      for (const loc of locationSetCalls) {
        expect(loc.coords.latitude).toBe(stations[0].latitude);
        expect(loc.coords.longitude).toBe(stations[0].longitude);
      }
      expect(locationSetCalls.at(-1)?.coords.speed).toBe(0);
    });

    it('駅リストが変わって新しいtrainRouteがまだ無い間は旧経路で走らず停車する', () => {
      const stations = [
        mockStation(1, 1, 35.681, 139.767),
        mockStation(2, 2, 35.691, 139.777),
        mockStation(3, 3, 35.701, 139.787),
      ];

      setupAtomMocks(
        { station: stations[0], stations, selectedDirection: 'INBOUND' },
        { autoModeEnabled: true }
      );
      mockTrainRoute(stations);
      jest
        .spyOn(trainSpeedModule, 'generateTrainSpeedProfile')
        .mockReturnValue(new Array(30).fill(10));
      seedStore(locationAtom, mockLocationObject(35.681, 139.767));

      const { rerender } = renderHook(() => useSimulationMode(), {
        wrapper: ({ children }) => <Provider>{children}</Provider>,
      });

      // 旧経路では走行している
      jest.advanceTimersByTime(3000);
      const isMoving = (call: unknown[]) =>
        call[0] === locationAtom &&
        ((call[1] as { coords: { speed: number | null } }).coords.speed ?? 0) >
          0;
      expect((store.set as jest.Mock).mock.calls.some(isMoving)).toBe(true);

      // 別の駅リストに変わり、新しい trainRoute はまだ届いていない
      const nextStations = [
        mockStation(11, 11, 34.702, 135.495),
        mockStation(12, 12, 34.712, 135.505),
      ];
      setupAtomMocks(
        {
          station: nextStations[0],
          stations: nextStations,
          selectedDirection: 'INBOUND',
        },
        { autoModeEnabled: true }
      );
      (useGraphQLQuery as jest.Mock).mockReturnValue({
        data: undefined,
        loading: true,
        error: undefined,
      });
      seedStore(locationAtom, mockLocationObject(34.702, 135.495));
      (store.set as jest.Mock).mockClear();

      rerender({});
      jest.advanceTimersByTime(5000);

      const locationSetCalls = (store.set as jest.Mock).mock.calls.filter(
        (call) => call[0] === locationAtom
      );
      expect(locationSetCalls.length).toBeGreaterThan(0);
      expect(locationSetCalls.some(isMoving)).toBe(false);
      // 新しい駅リストの発車駅から動かない
      for (const [, loc] of locationSetCalls) {
        expect(loc.coords.latitude).toBe(nextStations[0].latitude);
        expect(loc.coords.longitude).toBe(nextStations[0].longitude);
      }
    });

    it('ループ線では終点でも方面を逆転せず先頭に戻って周回を続ける', () => {
      (useLoopLine as jest.Mock).mockReturnValue({ isLoopLine: true });

      const stations = [
        mockStation(1, 1, 35.681, 139.767),
        mockStation(2, 2, 35.691, 139.777),
      ];

      setupAtomMocks(
        {
          station: stations[1],
          stations,
          selectedDirection: 'INBOUND',
        },
        { autoModeEnabled: true }
      );

      // ループ線 + INBOUND では進行順が reverse される（[s2, s1]）
      mockTrainRoute([stations[1], stations[0]]);

      jest
        .spyOn(trainSpeedModule, 'generateTrainSpeedProfile')
        .mockReturnValue([2000]);

      seedStore(locationAtom, mockLocationObject(35.691, 139.777));

      renderHook(() => useSimulationMode(), {
        wrapper: ({ children }) => <Provider>{children}</Provider>,
      });

      // 非ループ線なら折り返す待機時間を超過しても、ループ線では方面を逆転しない
      jest.advanceTimersByTime(70000);

      const directionSetCalls = (store.set as jest.Mock).mock.calls.filter(
        (call) => call[0]?.toString?.() === 'selectedDirectionAtom'
      );
      expect(directionSetCalls).toHaveLength(0);

      // 先頭駅（周回の始点）へ戻る位置更新が行われている
      const locationSetCalls = (store.set as jest.Mock).mock.calls
        .filter((call) => call[0] === locationAtom)
        .map((call) => call[1]);
      const backToStartCalls = locationSetCalls.filter(
        (loc) =>
          loc?.coords?.latitude === stations[1].latitude &&
          loc?.coords?.longitude === stations[1].longitude &&
          loc?.coords?.speed === 0
      );
      expect(backToStartCalls.length).toBeGreaterThanOrEqual(1);
    });

    it('速度プロファイルの終端に達したら次のセグメントに移動する', () => {
      const stations = [
        mockStation(1, 1, 35.681, 139.767),
        mockStation(2, 2, 35.682, 139.768),
        mockStation(3, 3, 35.683, 139.769),
      ];

      setupAtomMocks(
        {
          station: stations[0],
          stations,
          selectedDirection: 'OUTBOUND',
        },
        { autoModeEnabled: true }
      );

      mockTrainRoute([...stations].reverse());

      seedStore(locationAtom, mockLocationObject(35.683, 139.769));

      renderHook(() => useSimulationMode(), {
        wrapper: ({ children }) => <Provider>{children}</Provider>,
      });

      for (let i = 0; i < 10; i++) {
        jest.advanceTimersByTime(1000);
      }

      const locationSetCalls = (store.set as jest.Mock).mock.calls.filter(
        (call) => call[0] === locationAtom
      );
      expect(locationSetCalls.length).toBeGreaterThan(1);
    });
  });

  describe('駅リストの方向', () => {
    it('INBOUNDの場合、駅リストはそのまま使われる', () => {
      const stations = [
        mockStation(1, 1, 35.681, 139.767),
        mockStation(2, 2, 35.691, 139.777),
        mockStation(3, 3, 35.701, 139.787),
      ];

      setupAtomMocks(
        {
          station: stations[2],
          stations,
          selectedDirection: 'INBOUND',
        },
        { autoModeEnabled: true }
      );

      seedStore(locationAtom, mockLocationObject(35.701, 139.787));

      renderHook(() => useSimulationMode(), {
        wrapper: ({ children }) => <Provider>{children}</Provider>,
      });

      const locationSetCalls = (store.set as jest.Mock).mock.calls.filter(
        (call) => call[0] === locationAtom
      );
      expect(locationSetCalls.length).toBeGreaterThan(0);

      const initialSetCall = locationSetCalls[0][1];
      expect(initialSetCall.coords.latitude).toBe(stations[2].latitude);
      expect(initialSetCall.coords.longitude).toBe(stations[2].longitude);
    });
  });

  describe('速度プロファイル生成（trainRouteクエリへの委譲）', () => {
    it('通過駅を除外して速度プロファイルを生成する', () => {
      const stations = [
        mockStation(1, 1, 35.681, 139.767),
        mockPassStation(2, 2, 35.691, 139.777),
        mockStation(3, 3, 35.701, 139.787),
      ];

      setupAtomMocks(
        {
          station: stations[0],
          stations,
          selectedDirection: 'INBOUND',
        },
        { autoModeEnabled: false }
      );

      mockTrainRoute(stations);

      const generateSpy = jest.spyOn(
        trainSpeedModule,
        'generateTrainSpeedProfile'
      );

      renderHook(() => useSimulationMode(), {
        wrapper: ({ children }) => <Provider>{children}</Provider>,
      });

      // 通過駅(id=2)は除外され、station 1→3 の1セグメントのみ生成
      expect(generateSpy).toHaveBeenCalledTimes(1);
    });

    it('緯度・経度が未定義の駅は速度プロファイル生成から除外される', () => {
      const stations = [
        mockStation(1, 1, 35.681, 139.767),
        {
          ...mockStation(2, 2, 0, 0),
          latitude: undefined,
          longitude: undefined,
        },
        mockStation(3, 3, 35.701, 139.787),
        mockStation(4, 4, 35.711, 139.797),
      ];

      setupAtomMocks(
        {
          station: stations[2],
          stations,
          selectedDirection: 'OUTBOUND',
        },
        { autoModeEnabled: true }
      );

      mockTrainRoute([...stations].reverse());

      const generateSpy = jest.spyOn(
        trainSpeedModule,
        'generateTrainSpeedProfile'
      );

      seedStore(locationAtom, mockLocationObject(35.701, 139.787));

      renderHook(() => useSimulationMode(), {
        wrapper: ({ children }) => <Provider>{children}</Provider>,
      });

      // station 2は座標未定義のためスキップ。有効なのは station 3→4 の1セグメント
      expect(generateSpy).toHaveBeenCalledTimes(1);
      const callArgs = generateSpy.mock.calls[0][0];
      expect(callArgs.distance).toBeGreaterThan(0);
    });

    it('駅リストが非同期に変わったら速度プロファイルを再計算する', () => {
      const generateSpy = jest.spyOn(
        trainSpeedModule,
        'generateTrainSpeedProfile'
      );

      // 初回レンダー: 空の駅リスト
      setupAtomMocks(
        { station: null, stations: [], selectedDirection: 'INBOUND' },
        { autoModeEnabled: true }
      );

      const { rerender } = renderHook(() => useSimulationMode(), {
        wrapper: ({ children }) => <Provider>{children}</Provider>,
      });

      // 駅が空なのでプロファイル生成は呼ばれない
      expect(generateSpy).not.toHaveBeenCalled();

      // 再レンダー: 駅リストとtrainRouteのデータが到着
      const stations = [
        mockStation(1, 1, 35.681, 139.767),
        mockStation(2, 2, 35.691, 139.777),
      ];

      setupAtomMocks(
        { station: stations[0], stations, selectedDirection: 'INBOUND' },
        { autoModeEnabled: true }
      );

      mockTrainRoute(stations);

      seedStore(locationAtom, mockLocationObject(35.681, 139.767));

      rerender({});

      // 駅とtrainRouteのデータが到着したのでプロファイル生成が呼ばれる
      expect(generateSpy).toHaveBeenCalled();
    });

    it('trainType.groupIdがlineGroupIdとしてクエリに渡される', () => {
      const stations = [
        mockStation(1, 1, 35.681, 139.767),
        mockStation(2, 2, 35.691, 139.777),
      ];

      setupAtomMocks(
        { station: stations[0], stations, selectedDirection: 'OUTBOUND' },
        { autoModeEnabled: true }
      );

      jest
        .spyOn(useCurrentTrainTypeModule, 'useCurrentTrainType')
        .mockReturnValue({
          id: 1,
          groupId: 42,
          // biome-ignore lint/suspicious/noExplicitAny: 部分的なモック戻り値
        } as any);

      renderHook(() => useSimulationMode(), {
        wrapper: ({ children }) => <Provider>{children}</Provider>,
      });

      expect(useGraphQLQuery).toHaveBeenCalledWith(
        GET_ESTIMATED_TRAIN_ROUTE,
        expect.objectContaining({
          variables: expect.objectContaining({
            fromStationId: stations[1].id,
            toStationId: stations[0].id,
            lineGroupId: 42,
          }),
        })
      );
    });

    // 経路検索の乗換経路は系統ごとの駅をつないだ駅リストなので、1 系統を前提にした
    // trainRoute ではなく区間(legs)を渡して引く
    it('乗換経路では区間を渡して trainRoute を引き、1 系統の問い合わせはしない', () => {
      const OEDO = 99301;
      const SAIKYO = 11321;
      const withTrainType = (station: Station, groupId: number): Station => ({
        ...station,
        trainType: { groupId } as Station['trainType'],
      });
      const stations = [
        withTrainType(mockStation(9930138, 9930138, 35.76, 139.63, OEDO), 7),
        withTrainType(mockStation(9930100, 1130225, 35.69, 139.69, OEDO), 7),
        // 乗換駅の新宿は大江戸線と埼京線の駅として 2 回並ぶ
        withTrainType(mockStation(9930128, 1130208, 35.69, 139.7, OEDO), 7),
        withTrainType(mockStation(1132104, 1130208, 35.69, 139.7, SAIKYO), 170),
        withTrainType(
          mockStation(1132103, 1130205, 35.658, 139.701, SAIKYO),
          170
        ),
      ];

      setupAtomMocks(
        { station: stations[0], stations, selectedDirection: 'INBOUND' },
        { autoModeEnabled: true }
      );

      renderHook(() => useSimulationMode(), {
        wrapper: ({ children }) => <Provider>{children}</Provider>,
      });

      expect(useGraphQLQuery).toHaveBeenCalledWith(
        GET_ESTIMATED_CONNECTED_TRAIN_ROUTE,
        expect.objectContaining({
          variables: {
            fromStationId: 9930138,
            toStationId: 1132103,
            legs: [
              { lineGroupId: 7, fromStationId: 9930138, toStationId: 9930128 },
              {
                lineGroupId: 170,
                fromStationId: 1132104,
                toStationId: 1132103,
              },
            ],
          },
          skip: false,
        })
      );
      expect(useGraphQLQuery).toHaveBeenCalledWith(
        GET_ESTIMATED_TRAIN_ROUTE,
        expect.objectContaining({ skip: true })
      );
    });

    describe.each(['Estimated', 'Legacy'] as const)(
      '系統84の直通（%s）',
      (model) => {
        it.each([
          ['INBOUND', '中野', '落合'],
          ['OUTBOUND', '西船橋', '原木中山'],
        ] as const)('%sで%sから%sへ走行して停車する', (direction, from, to) => {
          // 両方の接続駅とその前後だけを抜き出す。座標・距離・時刻はテスト用。
          const names = [
            '高円寺',
            '中野',
            '中野',
            '落合',
            '原木中山',
            '西船橋',
            '西船橋',
            '東海神',
          ];
          const stations = names.map((name, i) => ({
            ...mockStation(
              i + 1,
              names.indexOf(name) + 1,
              35,
              139 + names.indexOf(name) / 100
            ),
            name,
            trainType: { groupId: 84 } as Station['trainType'],
          }));
          const walk =
            direction === 'INBOUND' ? stations : stations.slice().reverse();
          const start = walk.find((s) => s.name === from);
          const next = walk.find((s) => s.name === to);
          if (start?.longitude == null || next?.longitude == null)
            throw new Error('テスト区間の座標がありません');
          setupAtomMocks(
            { station: start, stations, selectedDirection: direction },
            { autoModeEnabled: true }
          );
          const estimated = model === 'Estimated';
          (useAutoModeEstimatedEnabled as jest.Mock).mockReturnValue(estimated);
          let minutes = 0;
          mockTrainRoute(walk, {
            trackDistances: walk.map((s, i) =>
              s.name === walk[i - 1]?.name || i === 0 ? 0 : 300
            ),
            timings: estimated
              ? walk.map((s, i) => {
                  if (i && s.name !== walk[i - 1].name) minutes++;
                  const arrival = minutes;
                  if (s.name !== walk[i + 1]?.name) minutes += 0.25;
                  return [arrival, minutes];
                })
              : undefined,
          });
          // Legacy の走行時間を固定して、2 ティックで次駅に着くことを検証する。
          if (!estimated)
            jest
              .spyOn(trainSpeedModule, 'generateTrainSpeedProfile')
              .mockReturnValue([150, 150]);
          renderHook(useSimulationMode);
          jest.advanceTimersByTime(1000);
          const first = store.get(locationAtom)?.coords.longitude;
          expect(first).toBeGreaterThan(
            Math.min(start.longitude, next.longitude)
          );
          expect(first).toBeLessThan(Math.max(start.longitude, next.longitude));
          jest.advanceTimersByTime(estimated ? 59000 : 1000);
          expect(store.get(locationAtom)?.coords.longitude).toBeCloseTo(
            next.longitude,
            10
          );
          jest.advanceTimersByTime(estimated ? 15000 : 2000);
          expect(store.get(locationAtom)?.coords.longitude).toBeCloseTo(
            next.longitude,
            10
          );
        });
      }
    );

    it.each([
      ['単一系統の直通', 84, GET_TRAIN_ROUTE],
      ['通常の乗換経路', 85, GET_CONNECTED_TRAIN_ROUTE],
    ] as const)(
      '%sで接続駅の直後に通過駅があれば次の停車駅まで距離を積算する',
      (_, secondGroup, query) => {
        const stations = [1, 2, 2, 3, 4].map((groupId, i) => ({
          ...mockStation(i + 1, groupId, 35, 139 + groupId / 100),
          stopCondition: i === 3 ? StopCondition.Not : StopCondition.All,
          trainType:
            i === 3
              ? null
              : ({ groupId: i < 2 ? 84 : secondGroup } as Station['trainType']),
        }));
        setupAtomMocks(
          { stations, selectedDirection: 'INBOUND' },
          { autoModeEnabled: true }
        );
        (useAutoModeEstimatedEnabled as jest.Mock).mockReturnValue(false);
        mockTrainRoute(stations, { trackDistances: [0, 300, 0, 400, 500] });
        const result = (useGraphQLQuery as jest.Mock)();
        (useGraphQLQuery as jest.Mock).mockImplementation((doc, { skip }) =>
          doc === query && !skip ? result : { data: undefined }
        );
        const generate = jest.spyOn(
          trainSpeedModule,
          'generateTrainSpeedProfile'
        );
        renderHook(useSimulationMode);
        expect(generate.mock.calls.map(([args]) => args.distance)).toEqual([
          300, 900,
        ]);
      }
    );

    describe('乗換経路の区間ごとの走行区間', () => {
      const OEDO = 99301;
      const SAIKYO = 11321;
      const withTrainType = (station: Station, groupId: number): Station => ({
        ...station,
        trainType: { groupId } as Station['trainType'],
      });
      // 光が丘・都庁前・新宿(大江戸線) → 新宿・渋谷(埼京線)。乗換駅の新宿は直通運転の
      // 系統と同じく両方の路線の駅として 2 回並ぶ
      const joinedStations = () => [
        withTrainType(mockStation(9930138, 9930138, 35.76, 139.63, OEDO), 7),
        withTrainType(mockStation(9930100, 1130225, 35.69, 139.69, OEDO), 7),
        withTrainType(mockStation(9930128, 1130208, 35.69, 139.7, OEDO), 7),
        withTrainType(mockStation(1132104, 1130208, 35.69, 139.7, SAIKYO), 170),
        withTrainType(
          mockStation(1132103, 1130205, 35.658, 139.701, SAIKYO),
          170
        ),
      ];
      const segment = (
        groupId: number,
        distanceFromPrevious: number,
        maxSpeed: number,
        trackDistanceFromPrevious: number | null = null
      ) => ({
        __typename: 'TrainRouteSegment' as const,
        station: { groupId, trackDistanceFromPrevious },
        distanceFromPrevious,
        maxAcceleration: 1,
        maxDeceleration: 1,
        maxSpeed,
      });
      // legs を渡した trainRoute(model: Estimated)にだけ応答する。API は乗換駅を両方の区間に含めるので、
      // 新宿は大江戸線の到着(2000m)と埼京線の起点(0m)の 2 回現れる
      const mockConnectedTrainRoute = (
        segments: ReturnType<typeof segment>[]
      ) =>
        (useGraphQLQuery as jest.Mock).mockImplementation((document) =>
          document === GET_ESTIMATED_CONNECTED_TRAIN_ROUTE
            ? {
                data: {
                  trainRoute: { __typename: 'TrainRouteResponse', segments },
                },
                loading: false,
                error: undefined,
              }
            : { data: undefined, loading: false, error: undefined }
        );

      it('区間を渡した trainRoute から、乗換駅の重複を除いて速度プロファイルを作る', () => {
        const stations = joinedStations();
        setupAtomMocks(
          { station: stations[0], stations, selectedDirection: 'INBOUND' },
          { autoModeEnabled: false }
        );
        mockConnectedTrainRoute([
          segment(9930138, 0, 10),
          segment(1130225, 1000, 10),
          segment(1130208, 2000, 20),
          segment(1130208, 0, 99),
          segment(1130205, 3000, 30),
        ]);
        const generateSpy = jest.spyOn(
          trainSpeedModule,
          'generateTrainSpeedProfile'
        );

        renderHook(() => useSimulationMode(), {
          wrapper: ({ children }) => <Provider>{children}</Provider>,
        });

        expect(generateSpy.mock.calls.map(([args]) => args.maxSpeed)).toEqual([
          10, 20, 30,
        ]);
        expect(generateSpy.mock.calls.map(([args]) => args.distance)).toEqual([
          1000, 2000, 3000,
        ]);
      });

      it('乗換駅は到着する側の区間の線路の長さを使い、線路の長さが無い区間は直線距離で代える', () => {
        const stations = joinedStations();
        setupAtomMocks(
          { station: stations[0], stations, selectedDirection: 'INBOUND' },
          { autoModeEnabled: false }
        );
        // 都庁前は線路の長さが無い。API は区間の先頭(埼京線の新宿)を null で返す
        mockConnectedTrainRoute([
          segment(9930138, 0, 10),
          segment(1130225, 1000, 10),
          segment(1130208, 2000, 20, 2100),
          segment(1130208, 0, 99),
          segment(1130205, 3000, 30, 3300),
        ]);
        const generateSpy = jest.spyOn(
          trainSpeedModule,
          'generateTrainSpeedProfile'
        );

        renderHook(() => useSimulationMode(), {
          wrapper: ({ children }) => <Provider>{children}</Provider>,
        });

        expect(generateSpy.mock.calls.map(([args]) => args.distance)).toEqual([
          1000, 2100, 3300,
        ]);
      });

      it('区間を渡した trainRoute を駅リストと突き合わせられなければ速度プロファイルを作らない', () => {
        const stations = joinedStations();
        setupAtomMocks(
          { station: stations[0], stations, selectedDirection: 'INBOUND' },
          { autoModeEnabled: false }
        );
        // 都庁前が欠けている
        mockConnectedTrainRoute([
          segment(9930138, 0, 10),
          segment(1130208, 2000, 20),
          segment(1130208, 0, 99),
          segment(1130205, 3000, 30),
        ]);
        const generateSpy = jest.spyOn(
          trainSpeedModule,
          'generateTrainSpeedProfile'
        );

        renderHook(() => useSimulationMode(), {
          wrapper: ({ children }) => <Provider>{children}</Provider>,
        });

        expect(generateSpy).not.toHaveBeenCalled();
      });

      // オートモードが終点で折り返すと OUTBOUND になる。区間を逆順にして引き直せないと
      // 走行区間が来ず、折り返しの待機が解けずに止まったままになる
      it('末尾から進むときは区間を逆順にして trainRoute を引く', () => {
        const stations = joinedStations();
        setupAtomMocks(
          { station: stations[4], stations, selectedDirection: 'OUTBOUND' },
          { autoModeEnabled: true }
        );

        renderHook(() => useSimulationMode(), {
          wrapper: ({ children }) => <Provider>{children}</Provider>,
        });

        expect(useGraphQLQuery).toHaveBeenCalledWith(
          GET_ESTIMATED_CONNECTED_TRAIN_ROUTE,
          expect.objectContaining({
            variables: {
              fromStationId: 1132103,
              toStationId: 9930138,
              legs: [
                {
                  lineGroupId: 170,
                  fromStationId: 1132103,
                  toStationId: 1132104,
                },
                {
                  lineGroupId: 7,
                  fromStationId: 9930128,
                  toStationId: 9930138,
                },
              ],
            },
            skip: false,
          })
        );
      });
    });

    it('trainRouteが返す最高速度・加減速度がそのままgenerateTrainSpeedProfileに渡される', () => {
      const stations = [
        mockStation(1, 1, 35.681, 139.767),
        mockStation(2, 2, 35.691, 139.777),
      ];

      setupAtomMocks(
        { station: stations[0], stations, selectedDirection: 'OUTBOUND' },
        { autoModeEnabled: false }
      );

      mockTrainRoute([...stations].reverse(), {
        maxSpeed: 99,
        accel: 2,
        decel: 3,
      });

      const generateSpy = jest.spyOn(
        trainSpeedModule,
        'generateTrainSpeedProfile'
      );

      renderHook(() => useSimulationMode(), {
        wrapper: ({ children }) => <Provider>{children}</Provider>,
      });

      expect(generateSpy).toHaveBeenCalledWith(
        expect.objectContaining({ maxSpeed: 99, accel: 2, decel: 3 })
      );
    });

    it('線路の長さがあればそれを、無ければ直線距離を走行距離にする', () => {
      const stations = [
        mockStation(1, 1, 35.681, 139.767),
        mockStation(2, 2, 35.691, 139.777),
        mockStation(3, 3, 35.701, 139.787),
      ];

      setupAtomMocks(
        { station: stations[0], stations, selectedDirection: 'INBOUND' },
        { autoModeEnabled: false }
      );

      mockTrainRoute(stations, { trackDistances: [null, 1600, null] });

      const generateSpy = jest.spyOn(
        trainSpeedModule,
        'generateTrainSpeedProfile'
      );

      renderHook(() => useSimulationMode(), {
        wrapper: ({ children }) => <Provider>{children}</Provider>,
      });

      expect(generateSpy.mock.calls.map(([args]) => args.distance)).toEqual([
        1600,
        getDistance(
          { latitude: 35.691, longitude: 139.777 },
          { latitude: 35.701, longitude: 139.787 }
        ),
      ]);
    });
  });

  describe('重複する駅IDの処理', () => {
    /**
     * 駅リスト構成:
     *   index 0: A (id=10)
     *   index 1: B (id=20) ← 1回目
     *   index 2: C (id=30)
     *   index 3: D (id=20, groupId=60) ← 同じid=20の2回目
     *   index 4: E (id=50)
     *
     * dropEitherJunctionStation は隣接groupIdの重複のみ除去するため、
     * 非隣接の同一IDは残る。trainRouteのsegmentsは駅IDではなく配列位置で
     * 対応付けられるため、同一IDの重複があっても位置がずれない。
     */
    const duplicateIdStations = () => [
      mockStation(10, 10, 35.0, 139.0),
      mockStation(20, 20, 35.05, 139.05),
      mockStation(30, 30, 35.1, 139.1),
      mockStation(20, 60, 35.2, 139.2),
      mockStation(50, 50, 35.25, 139.25),
    ];

    it('重複する駅IDがある場合に速度プロファイルが正しい距離で生成される', () => {
      const stations = duplicateIdStations();

      setupAtomMocks(
        { station: stations[0], stations, selectedDirection: 'INBOUND' },
        { autoModeEnabled: false }
      );

      mockTrainRoute(stations);

      const generateSpy = jest.spyOn(
        trainSpeedModule,
        'generateTrainSpeedProfile'
      );

      renderHook(() => useSimulationMode(), {
        wrapper: ({ children }) => <Provider>{children}</Provider>,
      });

      // 4つの停車駅セグメント: A→B, B→C, C→D, D→E
      expect(generateSpy).toHaveBeenCalledTimes(4);

      // D→E (4番目) の距離がD→E直線距離と同程度（約7km）であること
      // バグ時は id=20 のルックアップが B(index=1) を指してしまい
      // betweenNextStation に C,D を含むジグザグ経路（約35km）になる
      const deDistance = generateSpy.mock.calls[3][0].distance;
      expect(deDistance).toBeLessThan(10000);
      expect(deDistance).toBeGreaterThan(3000);
    });

    it('重複する駅IDがある場合でもシミュレーションが正しく前進する', () => {
      const stations = duplicateIdStations();

      setupAtomMocks(
        {
          station: stations[2], // C(id=30)から開始
          stations,
          selectedDirection: 'INBOUND',
        },
        { autoModeEnabled: true }
      );

      mockTrainRoute(stations);

      jest
        .spyOn(trainSpeedModule, 'generateTrainSpeedProfile')
        .mockReturnValue([2000]);

      seedStore(locationAtom, mockLocationObject(35.1, 139.1));

      renderHook(() => useSimulationMode(), {
        wrapper: ({ children }) => <Provider>{children}</Provider>,
      });

      // 4秒分進める:
      // tick 1: C→Dステップ (lat ≈ 35.2)
      // tick 2: dwellPending
      // tick 3: dwell処理 → D→Eセグメントへ移動
      // tick 4: D→Eステップ (lat ≈ 35.25)
      jest.advanceTimersByTime(4000);

      const locationSetCalls = (store.set as jest.Mock).mock.calls
        .filter((call) => call[0] === locationAtom)
        .map((call) => call[1]);

      // 実際の移動を伴うstep呼び出し（speed > 0）を抽出
      const steppingCalls = locationSetCalls.filter(
        (loc) => typeof loc?.coords?.speed === 'number' && loc.coords.speed > 0
      );

      // C→D(tick1) と D→E(tick4) の2回、D以降の緯度(>= 35.15)に到達するはず
      // バグ時は id=20 のルックアップが B を指してしまい D→Eステップが
      // B→C区間(lat ≈ 35.05〜35.1)を通り、1回しか >= 35.15 にならない
      const callsBeyondMidpoint = steppingCalls.filter(
        (loc) => loc.coords.latitude >= 35.15
      );
      expect(callsBeyondMidpoint.length).toBeGreaterThanOrEqual(2);
    });

    it('同一駅オブジェクトが再登場する場合でも終端まで前進する', () => {
      const stationA = mockStation(10, 10, 35.0, 139.0);
      const stationB = mockStation(20, 20, 35.05, 139.05);
      const stationC = mockStation(30, 30, 35.1, 139.1);
      const stationD = mockStation(50, 50, 35.25, 139.25);
      const stations = [
        stationA,
        stationB,
        stationC,
        stationB, // 同一参照を再利用
        stationD,
      ];

      setupAtomMocks(
        {
          station: stationC,
          stations,
          selectedDirection: 'INBOUND',
        },
        { autoModeEnabled: true }
      );

      mockTrainRoute(stations);

      jest
        .spyOn(trainSpeedModule, 'generateTrainSpeedProfile')
        .mockReturnValue([2000]);

      seedStore(locationAtom, mockLocationObject(35.1, 139.1));

      renderHook(() => useSimulationMode(), {
        wrapper: ({ children }) => <Provider>{children}</Provider>,
      });

      // tick 1: C→(2回目の)B
      // tick 2: dwellPending
      // tick 3: dwell処理でDセグメントへ移動
      // tick 4: B→D で緯度が大きく前進する
      jest.advanceTimersByTime(4000);

      const locationSetCalls = (store.set as jest.Mock).mock.calls
        .filter((call) => call[0] === locationAtom)
        .map((call) => call[1]);
      const steppingCalls = locationSetCalls.filter(
        (loc) => typeof loc?.coords?.speed === 'number' && loc.coords.speed > 0
      );
      const reachedTerminalSide = steppingCalls.some(
        (loc) => loc.coords.latitude >= 35.2
      );

      expect(reachedTerminalSide).toBe(true);
    });

    it('重複IDの駅間に通過駅がある場合も正しいウェイポイントが使用される', () => {
      const stations = [
        mockStation(10, 10, 35.0, 139.0),
        mockStation(20, 20, 35.05, 139.05),
        mockStation(30, 30, 35.1, 139.1), // C
        mockPassStation(40, 40, 35.1, 139.2), // 通過駅（東にオフセット）
        mockStation(20, 60, 35.2, 139.1), // D (id=20, same as B)
        mockStation(50, 50, 35.25, 139.15),
      ];

      setupAtomMocks(
        { station: stations[0], stations, selectedDirection: 'INBOUND' },
        { autoModeEnabled: false }
      );

      mockTrainRoute(stations);

      const generateSpy = jest.spyOn(
        trainSpeedModule,
        'generateTrainSpeedProfile'
      );

      renderHook(() => useSimulationMode(), {
        wrapper: ({ children }) => <Provider>{children}</Provider>,
      });

      // C→D (3番目) の距離が通過駅経由の経路距離であること
      // 直線 C(35.1,139.1)→D(35.2,139.1) ≈ 11km
      // 経路 C→pass(35.1,139.2)→D ≈ 9km + 14km ≈ 23km
      // バグ時は id=20 のルックアップが B(index=1) を指してしまい、
      // 通過駅ウェイポイントの距離が失われる
      const cdDistance = generateSpy.mock.calls[2][0].distance;
      expect(cdDistance).toBeGreaterThan(15000);
    });
  });

  describe('到着時間推定の見込みに合わせた走行', () => {
    // 東京駅から北へ約 2.1km・約 2.2km の 3 駅
    const timedStations = () => [
      mockStation(1, 1, 35.681, 139.767),
      mockStation(2, 2, 35.7, 139.767),
      mockStation(3, 3, 35.72, 139.767),
    ];

    // 各駅に初めて書いた時刻(始点を出てからの秒)と、そこを離れた時刻
    const stationVisits = (stations: Station[]) => {
      const writes = (store.set as jest.Mock).mock.calls
        .filter((call) => call[0] === locationAtom)
        .map((call) => call[1] as ReturnType<typeof mockLocationObject>);
      return stations.map((station) => {
        const at = (loc: ReturnType<typeof mockLocationObject>) =>
          loc.coords.latitude === station.latitude &&
          loc.coords.longitude === station.longitude;
        const first = writes.findIndex(at);
        const left = writes.findIndex((loc, i) => i > first && !at(loc));
        const seconds = (i: number) =>
          i < 0 ? null : (writes[i].timestamp - 100000) / 1000;
        return { arrivedSec: seconds(first), leftSec: seconds(left) };
      });
    };

    it('停車駅には見込みの到着時刻に着き、推定の停車時間だけ止まる', () => {
      const stations = timedStations();
      setupAtomMocks(
        { station: stations[0], stations, selectedDirection: 'INBOUND' },
        { autoModeEnabled: true }
      );
      // 2 分で次の駅、30 秒停車、さらに 2.5 分で終点
      mockTrainRoute(stations, {
        accel: 0.7,
        decel: 0.9,
        timings: [
          [0, 0],
          [2, 2.5],
          [5, 5],
        ],
      });

      renderHook(() => useSimulationMode(), {
        wrapper: ({ children }) => <Provider>{children}</Provider>,
      });
      jest.advanceTimersByTime(320 * 1000);

      const [, second, terminal] = stationVisits(stations);
      expect(second.arrivedSec).toBe(120);
      // 停車した 30 秒の次のティックで動き出す
      expect(second.leftSec).toBe(151);
      expect(terminal.arrivedSec).toBe(300);
    });

    it('推定が通過扱いの駅に停まるときは下限だけ止まり、終点の時刻はずらさない', () => {
      const stations = timedStations();
      setupAtomMocks(
        { station: stations[0], stations, selectedDirection: 'INBOUND' },
        { autoModeEnabled: true }
      );
      // 2 駅目の到着と出発が同じ(推定では通過)
      mockTrainRoute(stations, {
        accel: 0.7,
        decel: 0.9,
        timings: [
          [0, 0],
          [2, 2],
          [5, 5],
        ],
      });

      renderHook(() => useSimulationMode(), {
        wrapper: ({ children }) => <Provider>{children}</Provider>,
      });
      jest.advanceTimersByTime(320 * 1000);

      const [, second, terminal] = stationVisits(stations);
      expect(second.arrivedSec).toBe(120);
      expect(second.leftSec).toBe(123);
      expect(terminal.arrivedSec).toBe(300);
    });

    it('乗換経路では、乗換駅の到着から次の区間の出発までをその駅での停車にする', () => {
      const OEDO = 99301;
      const SAIKYO = 11321;
      const withTrainType = (station: Station, groupId: number): Station => ({
        ...station,
        trainType: { groupId } as Station['trainType'],
      });
      const stations = [
        withTrainType(mockStation(9930138, 9930138, 35.76, 139.63, OEDO), 7),
        withTrainType(mockStation(9930100, 1130225, 35.69, 139.69, OEDO), 7),
        withTrainType(mockStation(9930128, 1130208, 35.69, 139.7, OEDO), 7),
        withTrainType(mockStation(1132104, 1130208, 35.69, 139.7, SAIKYO), 170),
        withTrainType(
          mockStation(1132103, 1130205, 35.658, 139.701, SAIKYO),
          170
        ),
      ];
      setupAtomMocks(
        { station: stations[0], stations, selectedDirection: 'INBOUND' },
        { autoModeEnabled: true }
      );
      const segment = (
        groupId: number,
        distanceFromPrevious: number,
        [arrival, departure]: [number, number]
      ) => ({
        __typename: 'TrainRouteSegment' as const,
        station: { groupId, trackDistanceFromPrevious: null },
        distanceFromPrevious,
        maxAcceleration: 1,
        maxDeceleration: 1,
        maxSpeed: 30,
        arrivalCumulativeMinutes: arrival,
        departureCumulativeMinutes: departure,
      });
      // 新宿は大江戸線の降車(5 分着)と埼京線の乗車(8 分着・10 分発)の 2 行。
      // 着いてから 10 分の発車まで、徒歩と待ち時間のぶん新宿に止まる
      const segments = [
        segment(9930138, 0, [0, 0]),
        segment(1130225, 1000, [2, 2.5]),
        segment(1130208, 2000, [5, 5]),
        segment(1130208, 0, [8, 10]),
        segment(1130205, 3000, [13, 13]),
      ];
      (useGraphQLQuery as jest.Mock).mockImplementation((document) =>
        document === GET_ESTIMATED_CONNECTED_TRAIN_ROUTE
          ? {
              data: {
                trainRoute: { __typename: 'TrainRouteResponse', segments },
              },
              loading: false,
              error: undefined,
            }
          : { data: undefined, loading: false, error: undefined }
      );

      renderHook(() => useSimulationMode(), {
        wrapper: ({ children }) => <Provider>{children}</Provider>,
      });
      jest.advanceTimersByTime(800 * 1000);

      const [, tochomae, shinjuku, , shibuya] = stationVisits(stations);
      expect(tochomae.arrivedSec).toBe(120);
      expect(shinjuku.arrivedSec).toBe(300);
      expect(shinjuku.leftSec).toBe(601);
      expect(shibuya.arrivedSec).toBe(780);
    });

    it('乗換経路でも、model: Estimated の問い合わせがエラーなら従来の問い合わせに戻す', () => {
      const withTrainType = (station: Station, groupId: number): Station => ({
        ...station,
        trainType: { groupId } as Station['trainType'],
      });
      const stations = [
        withTrainType(mockStation(9930138, 9930138, 35.76, 139.63, 99301), 7),
        withTrainType(mockStation(9930128, 1130208, 35.69, 139.7, 99301), 7),
        withTrainType(mockStation(1132104, 1130208, 35.69, 139.7, 11321), 170),
        withTrainType(
          mockStation(1132103, 1130205, 35.658, 139.701, 11321),
          170
        ),
      ];
      setupAtomMocks(
        { station: stations[0], stations, selectedDirection: 'INBOUND' },
        { autoModeEnabled: true }
      );
      (useGraphQLQuery as jest.Mock).mockImplementation((document) =>
        document === GET_ESTIMATED_CONNECTED_TRAIN_ROUTE
          ? {
              data: undefined,
              loading: false,
              error: new Error('Unknown argument "model"'),
            }
          : { data: undefined, loading: false, error: undefined }
      );
      jest.spyOn(console, 'warn').mockImplementation(() => {});

      renderHook(() => useSimulationMode(), {
        wrapper: ({ children }) => <Provider>{children}</Provider>,
      });

      expect(useGraphQLQuery).toHaveBeenCalledWith(
        GET_CONNECTED_TRAIN_ROUTE,
        expect.objectContaining({ skip: false })
      );
      expect(useGraphQLQuery).toHaveBeenCalledWith(
        GET_TRAIN_ROUTE,
        expect.objectContaining({ skip: true })
      );
    });

    it('auto_mode_estimated_enabled が false なら、model: Estimated を引かずに従来の値で走る', () => {
      (useAutoModeEstimatedEnabled as jest.Mock).mockReturnValue(false);
      const stations = timedStations();
      setupAtomMocks(
        { station: stations[0], stations, selectedDirection: 'INBOUND' },
        { autoModeEnabled: true }
      );
      // 従来の問い合わせは見込みのフィールドを選ばないので、区間の最高速度だけが返る
      mockTrainRoute(stations, { accel: 0.7, decel: 0.9 });
      const generateSpy = jest.spyOn(
        trainSpeedModule,
        'generateTrainSpeedProfile'
      );

      renderHook(() => useSimulationMode(), {
        wrapper: ({ children }) => <Provider>{children}</Provider>,
      });

      expect(useGraphQLQuery).toHaveBeenCalledWith(
        GET_ESTIMATED_TRAIN_ROUTE,
        expect.objectContaining({ skip: true })
      );
      expect(useGraphQLQuery).toHaveBeenCalledWith(
        GET_TRAIN_ROUTE,
        expect.objectContaining({ skip: false })
      );
      // 見込みではなく区間の最高速度で速度プロファイルを作る
      expect(generateSpy).toHaveBeenCalledWith(
        expect.objectContaining({ maxSpeed: 30 })
      );
    });

    it('auto_mode_estimated_enabled が false なら、乗換経路も従来の問い合わせで引く', () => {
      (useAutoModeEstimatedEnabled as jest.Mock).mockReturnValue(false);
      const withTrainType = (station: Station, groupId: number): Station => ({
        ...station,
        trainType: { groupId } as Station['trainType'],
      });
      const stations = [
        withTrainType(mockStation(9930138, 9930138, 35.76, 139.63, 99301), 7),
        withTrainType(mockStation(9930128, 1130208, 35.69, 139.7, 99301), 7),
        withTrainType(mockStation(1132104, 1130208, 35.69, 139.7, 11321), 170),
        withTrainType(
          mockStation(1132103, 1130205, 35.658, 139.701, 11321),
          170
        ),
      ];
      setupAtomMocks(
        { station: stations[0], stations, selectedDirection: 'INBOUND' },
        { autoModeEnabled: true }
      );

      renderHook(() => useSimulationMode(), {
        wrapper: ({ children }) => <Provider>{children}</Provider>,
      });

      expect(useGraphQLQuery).toHaveBeenCalledWith(
        GET_ESTIMATED_CONNECTED_TRAIN_ROUTE,
        expect.objectContaining({ skip: true })
      );
      expect(useGraphQLQuery).toHaveBeenCalledWith(
        GET_CONNECTED_TRAIN_ROUTE,
        expect.objectContaining({ skip: false })
      );
    });

    it('model: Estimated の問い合わせがエラーなら、従来の問い合わせの値で走る', () => {
      const stations = timedStations();
      setupAtomMocks(
        { station: stations[0], stations, selectedDirection: 'INBOUND' },
        { autoModeEnabled: true }
      );
      mockTrainRoute(stations);
      const legacyResult = (useGraphQLQuery as jest.Mock)();
      (useGraphQLQuery as jest.Mock).mockReset();
      (useGraphQLQuery as jest.Mock).mockImplementation((document) =>
        document === GET_ESTIMATED_TRAIN_ROUTE
          ? {
              data: undefined,
              loading: false,
              error: new Error('Unknown argument "model"'),
            }
          : document === GET_TRAIN_ROUTE
            ? legacyResult
            : { data: undefined, loading: false, error: undefined }
      );
      const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
      const error = jest.spyOn(console, 'error').mockImplementation(() => {});
      const generateSpy = jest.spyOn(
        trainSpeedModule,
        'generateTrainSpeedProfile'
      );

      renderHook(() => useSimulationMode(), {
        wrapper: ({ children }) => <Provider>{children}</Provider>,
      });

      expect(useGraphQLQuery).toHaveBeenCalledWith(
        GET_TRAIN_ROUTE,
        expect.objectContaining({ skip: false })
      );
      // 従来の値(区間の最高速度)で速度プロファイルを作る
      expect(generateSpy).toHaveBeenCalledWith(
        expect.not.objectContaining({ enableRandomCoast: false })
      );
      expect(generateSpy).toHaveBeenCalledWith(
        expect.objectContaining({ maxSpeed: 30 })
      );
      expect(warn).toHaveBeenCalled();
      expect(error).not.toHaveBeenCalled();
    });
  });
});
