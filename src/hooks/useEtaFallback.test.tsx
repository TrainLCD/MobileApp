import { renderHook } from '@testing-library/react-native';
import { Provider } from 'jotai';
import type { ReactNode } from 'react';
import { StopCondition } from '~/@types/graphql';
import * as remoteConfigModule from '~/lib/remoteConfig';
import { store } from '~/store';
import { etaAnchorAtom, etaStopsAtom } from '~/store/atoms/etaFallback';
import { locationAtom, setLocation } from '~/store/atoms/location';
import {
  approachingAtom,
  arrivedAtom,
  selectedBoundAtom,
  stationAtom,
  stationsAtom,
} from '~/store/atoms/station';
import {
  getEtaPhaseNow,
  getEtaPositionNow,
  getEtaStopsAt,
} from '~/utils/etaPhaseNow';
import { isBeyondEtaProgress } from '~/utils/etaProgressBound';
import { createStation } from '~/utils/test/factories';
import { useEstimateArrivalTimesRoute } from './useEstimateArrivalTimesRoute';
import { useEtaFallback } from './useEtaFallback';

// GraphQL/env に依存する実装を読み込まないようフックごとモックする
jest.mock('./useEstimateArrivalTimesRoute', () => ({
  useEstimateArrivalTimesRoute: jest.fn(),
}));

const mockUseEstimateArrivalTimesRoute =
  useEstimateArrivalTimesRoute as jest.MockedFunction<
    typeof useEstimateArrivalTimesRoute
  >;

const wrapper = ({ children }: { children: ReactNode }) => (
  <Provider store={store}>{children}</Provider>
);

const routeStop = (
  stationId: number,
  cumulativeMinutes: number,
  departureCumulativeMinutes: number,
  stopsHere = true
) => ({
  stationId,
  stationGroupId: stationId,
  cumulativeMinutes,
  departureCumulativeMinutes,
  stopsHere,
});

// A(id1) 発 → B(id2, 到着2分/発車2.5分) → C(id3, 到着4分/発車4.5分)
const STOPS = [
  routeStop(1, 0, 0.5),
  routeStop(2, 2, 2.5),
  routeStop(3, 4, 4.5),
];
const STATIONS = [createStation(1), createStation(2), createStation(3)];

const T0 = 1_000_000;

const mockRoute = (route: unknown) => {
  mockUseEstimateArrivalTimesRoute.mockReturnValue({
    route: route as never,
    loading: false,
    error: null,
  } as never);
};

// 現在駅・到着・接近・位置の初期値。R2撤去後は ETA まわりがこれらを一切書き換えない
// ことを検証するための基準値として使う。
const BASE_LOCATION = {
  timestamp: T0,
  coords: {
    latitude: 35.0,
    longitude: 139.0,
    accuracy: 30,
    altitude: null,
    mslAltitude: null,
    altitudeAccuracy: null,
    speed: null,
    heading: null,
  },
};

describe('useEtaFallback / getEtaPhaseNow', () => {
  beforeEach(() => {
    jest.spyOn(remoteConfigModule, 'isEtaAssistEnabled').mockReturnValue(true);
    jest
      .spyOn(remoteConfigModule, 'getEtaFallbackArrivalConfirmMarginSec')
      .mockReturnValue(30);

    mockRoute({ id: 1, stops: STOPS });

    store.set(stationsAtom, STATIONS);
    store.set(selectedBoundAtom, createStation(3));
    store.set(etaAnchorAtom, {
      stationId: 1,
      kind: 'DEPARTED',
      observedAtMs: T0,
    });
    store.set(etaStopsAtom, []);
    store.set(arrivedAtom, false);
    store.set(approachingAtom, false);
    store.set(stationAtom, STATIONS[0]);
    store.set(locationAtom, BASE_LOCATION);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  it('停車駅リスト(推定フェーズの入力)を etaStopsAtom へ公開し、アンマウントで空へ戻す', () => {
    const { unmount } = renderHook(() => useEtaFallback(), { wrapper });

    expect(store.get(etaStopsAtom)).toEqual([
      {
        stationId: 1,
        routeIndex: 0,
        cumulativeMinutes: 0,
        departureCumulativeMinutes: 0.5,
      },
      {
        stationId: 2,
        routeIndex: 1,
        cumulativeMinutes: 2,
        departureCumulativeMinutes: 2.5,
      },
      {
        stationId: 3,
        routeIndex: 2,
        cumulativeMinutes: 4,
        departureCumulativeMinutes: 4.5,
      },
    ]);

    unmount();
    expect(store.get(etaStopsAtom)).toEqual([]);
  });

  it('通過駅・累積分欠損の駅は etaStopsAtom へ含めない', () => {
    mockRoute({
      id: 1,
      stops: [
        routeStop(1, 0, 0.5),
        routeStop(9, 1, 1.2, false), // 通過駅
        { stationId: 2, stationGroupId: 2, stopsHere: true }, // 累積分欠損
        routeStop(3, 4, 4.5),
      ],
    });
    renderHook(() => useEtaFallback(), { wrapper });

    expect(getEtaStopsAt(T0).map((s) => s.stationId)).toEqual([1, 3]);
  });

  it('有効・アンカーあり時に評価時点の推定フェーズを返す', () => {
    renderHook(() => useEtaFallback(), { wrapper });

    // A発車から1秒: まだB到着(2分)には遠い → RUNNING(B)
    expect(getEtaPhaseNow(T0 + 1000)).toEqual({
      kind: 'RUNNING',
      targetStationId: 2,
    });
  });

  it.each([2, 20])(
    '時刻表にないホームID %s への到着後もETAの時計が次駅まで進む',
    (platformId) => {
      mockRoute({
        stops: [STOPS[0], { ...STOPS[1], stationId: 900 }, STOPS[2]],
      });
      store.set(stationsAtom, [
        STATIONS[0],
        STATIONS[1],
        createStation(20, { groupId: 2 }),
        STATIONS[2],
      ]);
      store.set(etaAnchorAtom, {
        stationId: platformId,
        kind: 'AT_STATION',
        observedAtMs: T0,
      });
      renderHook(() => useEtaFallback(), { wrapper });
      expect(getEtaPhaseNow(T0)).toEqual({
        kind: 'DWELLING',
        stationId: platformId,
      });
      expect(getEtaPhaseNow(T0 + 60_000)).toEqual({
        kind: 'RUNNING',
        targetStationId: 3,
      });
    }
  );

  it('接続駅は1回の停車とし、入線側の到着と出発側の発車を使う', () => {
    mockRoute({
      stops: [
        STOPS[0],
        { ...routeStop(200, 2, 2), stationGroupId: 2 },
        { ...routeStop(20, 2, 4), stationGroupId: 2 },
        routeStop(3, 6, 6),
      ],
    });
    store.set(stationsAtom, [
      STATIONS[0],
      createStation(20, { groupId: 2 }),
      STATIONS[2],
    ]);
    store.set(etaAnchorAtom, {
      stationId: 20,
      kind: 'DEPARTED',
      observedAtMs: T0,
    });
    renderHook(() => useEtaFallback(), { wrapper });
    expect(getEtaStopsAt(T0)[1]).toEqual({
      stationId: 20,
      routeIndex: 1,
      cumulativeMinutes: 2,
      departureCumulativeMinutes: 4,
    });
    expect(getEtaStopsAt(T0)).toHaveLength(3);
    expect(getEtaPhaseNow(T0 + 1000)).toEqual({
      kind: 'RUNNING',
      targetStationId: 3,
    });
  });

  it('往路で通過したホームの駅IDから帰路の停車を特定する', () => {
    const rows = [
      createStation(1),
      createStation(2, { stopCondition: StopCondition.Not }),
      createStation(20, { groupId: 2 }),
      createStation(3),
      createStation(2),
      createStation(4),
    ];
    const stops = rows.map((s, i) => ({
      ...routeStop(s.id as number, i * 2, i * 2 + 0.5, i !== 1),
      stationGroupId: s.groupId,
    }));
    mockUseEstimateArrivalTimesRoute.mockReturnValue({
      route: { stops },
      travelsInStoredOrder: true,
    } as never);
    store.set(stationsAtom, rows);
    store.set(etaAnchorAtom, {
      stationId: 2,
      kind: 'DEPARTED',
      observedAtMs: T0,
    });
    renderHook(() => useEtaFallback(), { wrapper });
    expect(getEtaPositionNow(T0)?.anchorRouteIndex).toBe(4);
    expect(getEtaPhaseNow(T0)).toEqual({ kind: 'RUNNING', targetStationId: 4 });
  });

  it('日曜の往路を復元したら、月曜に同じIDに停車する帰路も残して往路から発車する', () => {
    const rows = [
      createStation(1),
      createStation(2, { stopCondition: StopCondition.Holiday }),
      createStation(3),
      createStation(2, { stopCondition: StopCondition.Weekday }),
      createStation(4),
    ];
    const stops = rows.map((s, i) =>
      routeStop(s.id as number, i * 2, i * 2 + 0.5)
    );
    mockUseEstimateArrivalTimesRoute.mockReturnValue({
      route: { stops },
      travelsInStoredOrder: true,
    } as never);
    store.set(stationsAtom, rows);
    const midnight = Date.parse('2026-12-07T00:00:02Z');
    store.set(etaAnchorAtom, {
      stationId: 2,
      kind: 'DEPARTED',
      observedAtMs: midnight,
      visitHoliday: true,
    });
    renderHook(() => useEtaFallback(), { wrapper });
    const position = getEtaPositionNow(midnight);
    expect(position?.anchorRouteIndex).toBe(1);
    expect(position?.phase).toEqual({ kind: 'RUNNING', targetStationId: 3 });
    expect(position?.stops.map((s) => s.stationId)).toEqual([1, 2, 3, 2, 4]);
    expect(getEtaPositionNow(midnight + 150_000)?.targetRouteIndex).toBe(3);
  });

  it('乗換先ホームの到着を観測したら乗換の徒歩時間を再度加えない', () => {
    mockRoute({
      stops: [
        STOPS[0],
        routeStop(2, 2, 2),
        { ...routeStop(20, 5, 6), stationGroupId: 2 },
        routeStop(3, 10, 11),
      ],
    });
    store.set(stationsAtom, [
      STATIONS[0],
      STATIONS[1],
      createStation(20, { groupId: 2 }),
      STATIONS[2],
    ]);
    renderHook(() => useEtaFallback(), { wrapper });
    expect(getEtaStopsAt(T0)).toHaveLength(3);
    for (const [id, phase] of [
      [2, 'DWELLING'],
      [20, 'RUNNING'],
    ] as const) {
      store.set(etaAnchorAtom, {
        stationId: id,
        kind: 'AT_STATION',
        observedAtMs: T0,
      });
      expect(getEtaPhaseNow(T0 + 61_000)?.kind).toBe(phase);
    }
    store.set(etaAnchorAtom, {
      stationId: 2,
      kind: 'DEPARTED',
      observedAtMs: T0,
    });
    expect(getEtaPhaseNow(T0 + 60_000)).toEqual({
      kind: 'RUNNING',
      targetStationId: 20,
    });
    expect(getEtaPhaseNow(T0 + 215_000)).toEqual({
      kind: 'DWELLING',
      stationId: 20,
    });
    expect(getEtaPhaseNow(T0 + 241_000)).toEqual({
      kind: 'RUNNING',
      targetStationId: 3,
    });
    store.set(etaAnchorAtom, {
      stationId: 20,
      kind: 'DEPARTED',
      observedAtMs: T0,
    });
    expect(getEtaPhaseNow(T0 + 1)).toEqual({
      kind: 'RUNNING',
      targetStationId: 3,
    });
  });

  it('日曜に停車した駅から月曜に発車しても、当日の次駅と測位の進行上限を求める', () => {
    const stations = [1, 2, 3, 4, 5, 6].map((id) =>
      createStation(id, {
        latitude: 35 + id * 0.01,
        longitude: 139,
        stopCondition:
          id === 1 || id === 2 ? StopCondition.Holiday : StopCondition.All,
      })
    );
    store.set(stationsAtom, stations);
    mockRoute({
      stops: stations.map((s, i) =>
        routeStop(s.id as number, i * 2, i * 2 + 0.5)
      ),
    });
    const midnight = Date.parse('2026-12-07T00:00:05Z');
    store.set(etaAnchorAtom, {
      stationId: 1,
      kind: 'DEPARTED',
      observedAtMs: midnight,
      visitHoliday: true,
    });
    renderHook(() => useEtaFallback(), { wrapper });
    expect(getEtaStopsAt(midnight).map((s) => s.stationId)).toEqual([
      3, 4, 5, 6,
    ]);
    expect(getEtaPhaseNow(midnight + 1000)).toEqual({
      kind: 'RUNNING',
      targetStationId: 3,
    });
    const location = {
      ...BASE_LOCATION,
      timestamp: midnight + 1000,
      coords: {
        ...BASE_LOCATION.coords,
        latitude: 35.06,
        longitude: 139,
        accuracy: 1500,
      },
    };
    expect(setLocation(location)).toBe('rejectedByEta');
  });

  it('路線を再取得せずに測位日の停車順を使い、未照合の時刻表の駅を残す', () => {
    mockRoute({
      stops: [
        STOPS[0],
        { ...STOPS[1], stationId: 900 },
        STOPS[2],
        routeStop(4, 6, 7),
      ],
    });
    store.set(stationsAtom, [
      STATIONS[0],
      { ...STATIONS[1], stopCondition: StopCondition.Holiday },
      STATIONS[2],
    ]);
    renderHook(() => useEtaFallback(), { wrapper });
    expect(
      getEtaStopsAt(Date.parse('2026-12-04T12:00:00Z')).map((s) => s.stationId)
    ).toEqual([1, 3, 4]);
    expect(
      getEtaStopsAt(Date.parse('2026-12-04T12:00:00Z'))[1].cumulativeMinutes
    ).toBe(3.5);
    expect(
      getEtaStopsAt(Date.parse('2026-12-05T12:00:00Z'))[2].cumulativeMinutes
    ).toBe(4);
    expect(
      getEtaStopsAt(Date.parse('2026-12-05T12:00:00Z')).map((s) => s.stationId)
    ).toEqual([1, 2, 3, 4]);
  });

  it.each([true, false])(
    '往路で通過し帰路で停車するホームを許容範囲で二重に数えない（格納順 %s）',
    (forward) => {
      const rows = [1, 2, 3, 4, 2, 5].map((id, i) =>
        createStation(id, {
          latitude: 35 + i * 0.01,
          longitude: 139,
          stopCondition: i === 1 ? StopCondition.Not : StopCondition.All,
        })
      );
      const stops = rows.map((s, i) => ({
        ...routeStop(100 + i, i * 2, i * 2 + 0.5),
        stationGroupId: s.groupId,
      }));
      const stations = forward ? rows : rows.slice().reverse();
      mockUseEstimateArrivalTimesRoute.mockReturnValue({
        route: { stops },
        travelsInStoredOrder: forward,
      } as never);
      store.set(stationsAtom, stations);
      renderHook(() => useEtaFallback(), { wrapper });
      const bounds = {
        stations,
        anchorStationId: 1,
        targetStationId: 1,
        toleranceStations: 1,
        longitude: 139,
        scheduledStops: getEtaStopsAt(T0),
      };
      expect(isBeyondEtaProgress({ ...bounds, latitude: 35.02 })).toBe(false);
      expect(isBeyondEtaProgress({ ...bounds, latitude: 35.03 })).toBe(true);
      // Only the return visit to ID 2 is served: from station 4, the first station is too far back.
      expect(
        isBeyondEtaProgress({
          ...bounds,
          anchorStationId: 4,
          targetStationId: 2,
          latitude: 35,
        })
      ).toBe(true);
    }
  );

  it('ホームIDが欠けても時刻表のIDと発着時刻を保持する', () => {
    store.set(stationsAtom, [
      STATIONS[0],
      { ...STATIONS[1], id: null },
      STATIONS[2],
    ]);
    renderHook(() => useEtaFallback(), { wrapper });
    expect(getEtaStopsAt(T0)[1]).toEqual({
      stationId: 2,
      cumulativeMinutes: 2,
      departureCumulativeMinutes: 2.5,
    });
  });
  it('同じ駅に2回停車するときも仮想時計が選んだ訪問から許容範囲を測る', () => {
    const stations = [1, 2, 3, 4, 2, 5, 6, 7].map((id) =>
      createStation(id, { latitude: 35 + id * 0.01, longitude: 139 })
    );
    const stops = stations.map((s, i) =>
      routeStop(s.id as number, i * 2, i * 2 + 0.5)
    );
    mockUseEstimateArrivalTimesRoute.mockReturnValue({
      route: { stops },
      travelsInStoredOrder: true,
    } as never);
    store.set(stationsAtom, stations);
    renderHook(() => useEtaFallback(), { wrapper });
    const pos = getEtaPositionNow(T0 + 1000);
    expect(pos?.targetRouteIndex).toBe(1);
    expect(
      isBeyondEtaProgress({
        stations,
        anchorStationId: 1,
        targetStationId: 2,
        targetRouteIndex: pos?.targetRouteIndex,
        anchorRouteIndex: pos?.anchorRouteIndex,
        scheduledStops: pos?.stops,
        toleranceStations: 1,
        latitude: 35.07,
        longitude: 139,
      })
    ).toBe(true);
  });

  it('経過に応じて DWELLING など後続フェーズも返す', () => {
    renderHook(() => useEtaFallback(), { wrapper });

    // 仮想時計 m = 発車累積0.5 + 経過分。経過2.2分 → m=2.7 → DWELLING(B)。
    expect(getEtaPhaseNow(T0 + 2.2 * 60_000)).toEqual({
      kind: 'DWELLING',
      stationId: 2,
    });
  });

  it('リモート設定が無効ならフェーズを返さない(null)', () => {
    jest.spyOn(remoteConfigModule, 'isEtaAssistEnabled').mockReturnValue(false);
    renderHook(() => useEtaFallback(), { wrapper });

    expect(getEtaPhaseNow(T0 + 1000)).toBeNull();
  });

  it('アンカーが無ければフェーズを返さない(null)', () => {
    store.set(etaAnchorAtom, null);
    renderHook(() => useEtaFallback(), { wrapper });

    expect(getEtaPhaseNow(T0 + 1000)).toBeNull();
  });

  it('停車駅リストが空ならフェーズを返さない(null)', () => {
    mockRoute(null);
    renderHook(() => useEtaFallback(), { wrapper });

    expect(getEtaPhaseNow(T0 + 1000)).toBeNull();
  });

  it('到着・接近・現在駅・位置は一切駆動しない(GPSが唯一の権威)', () => {
    renderHook(() => useEtaFallback(), { wrapper });

    // ETA上は到着帯(DWELLING)へ進む時刻でも、状態は書き換えないこと。
    expect(getEtaPhaseNow(T0 + 2.2 * 60_000)).toEqual({
      kind: 'DWELLING',
      stationId: 2,
    });
    // …到着/接近/現在駅/位置はすべて初期値のまま。
    expect(store.get(arrivedAtom)).toBe(false);
    expect(store.get(approachingAtom)).toBe(false);
    expect(store.get(stationAtom)?.id).toBe(1);
    expect(store.get(locationAtom)).toBe(BASE_LOCATION);
  });

  it('粗い測位でホーム停車中でもETAの発車・次駅到着だけでは状態を進めない', () => {
    const platformLocation = {
      ...BASE_LOCATION,
      coords: { ...BASE_LOCATION.coords, accuracy: 2356, speed: -1 },
    };
    store.set(arrivedAtom, true);
    store.set(locationAtom, platformLocation);
    store.set(etaAnchorAtom, {
      stationId: 1,
      kind: 'AT_STATION',
      observedAtMs: T0,
    });
    const { rerender } = renderHook(() => useEtaFallback(), { wrapper });
    for (const elapsedMinutes of [1, 2.2, 10]) {
      const phase = getEtaPhaseNow(T0 + elapsedMinutes * 60_000);
      expect(phase).not.toEqual({ kind: 'DWELLING', stationId: 1 });
      rerender({});
      expect(store.get(arrivedAtom)).toBe(true);
      expect(store.get(approachingAtom)).toBe(false);
      expect(store.get(stationAtom)?.id).toBe(1);
      expect(store.get(locationAtom)).toBe(platformLocation);
    }
  });
});
