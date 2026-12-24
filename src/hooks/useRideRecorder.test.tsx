import { act, renderHook } from '@testing-library/react-native';
import { Provider as JotaiProvider } from 'jotai';
import { createStore } from 'jotai/vanilla';
import type { ReactNode } from 'react';
import { StopCondition } from '~/@types/graphql';
import {
  appendRideStop,
  insertRideSession,
  updateRideStopDeparture,
} from '~/lib/rideLog';
import {
  rememberTrackDistances,
  resetTrackDistancesForTesting,
} from '~/lib/trackDistances';
import { autoModeEnabledAtom } from '~/store/atoms/navigation';
import {
  arrivedAtom,
  selectedDirectionAtom,
  stationAtom,
  stationsAtom,
} from '~/store/atoms/station';
import { getRideDistanceMeters } from '~/utils/rideDistance';
import {
  createLine,
  createStation,
  createStationNumber,
} from '~/utils/test/factories';
import { useRideRecorder } from './useRideRecorder';

jest.mock('expo-crypto', () => ({
  randomUUID: jest.fn(() => 'session-1'),
}));

// 共有キューは実装と同じく1本の列に並べる(書き込みの順序をテストで再現するため)
let mockMutationQueue: Promise<void> = Promise.resolve();
jest.mock('~/lib/rideLog', () => ({
  insertRideSession: jest.fn(() => Promise.resolve()),
  appendRideStop: jest.fn(() => Promise.resolve()),
  updateRideStopDeparture: jest.fn(() => Promise.resolve()),
  enqueueRideLogMutation: jest.fn((task: () => Promise<void>) => {
    const result = mockMutationQueue.then(task);
    mockMutationQueue = result.catch(() => undefined);
    return result;
  }),
}));

jest.mock('./useCurrentLine', () => ({
  useCurrentLine: () => mockLine,
}));
jest.mock('./useCurrentTrainType', () => ({
  useCurrentTrainType: () => null,
}));
let mockEtaStops: {
  stationId: number;
  stationGroupId: number;
  cumulativeMinutes: number | null;
  departureCumulativeMinutes: number | null;
}[] = [];
jest.mock('./useEstimateArrivalTimesRoute', () => ({
  useEstimateArrivalTimesRoute: () => ({
    route: mockEtaStops.length ? { id: 1, stops: mockEtaStops } : null,
  }),
}));
jest.mock('./useLoopLine', () => ({
  useLoopLine: () => ({ isLoopLine: false }),
}));

const mockLine = createLine(11, { nameShort: '中央線快速', color: '#F15A22' });

const at = (id: number, lon: number, pass = false) =>
  createStation(id, {
    latitude: 35.68,
    longitude: lon,
    stopCondition: pass ? StopCondition.Not : StopCondition.All,
    line: { id: 11, nameShort: '中央線快速', color: '#F15A22' },
    prefectureId: 13,
  });

const a = at(1, 139.7);
const b = at(2, 139.711, true);
const c = at(3, 139.722);
const d = at(4, 139.733);
const e = at(5, 139.744);
const stations = [a, b, c, d, e];

// 書き込みキューは Promise を数段つなぐので、何周か回して流し切る
const flush = async () => {
  await act(async () => {
    for (let i = 0; i < 10; i++) {
      await Promise.resolve();
    }
  });
};

const setup = () => {
  const store = createStore();
  store.set(stationsAtom, stations);
  store.set(stationAtom, a);
  store.set(arrivedAtom, true);
  store.set(selectedDirectionAtom, 'INBOUND');
  const wrapper = ({ children }: { children: ReactNode }) => (
    <JotaiProvider store={store}>{children}</JotaiProvider>
  );
  const hook = renderHook(() => useRideRecorder(), { wrapper });
  return { store, hook };
};

let now = 1_000;
const tick = (ms: number) => {
  now += ms;
};

describe('useRideRecorder', () => {
  beforeEach(() => {
    mockEtaStops = [];
    now = 1_000;
    jest.spyOn(Date, 'now').mockImplementation(() => now);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    jest.clearAllMocks();
  });

  it('駅番号の並び順にかかわらず、検出した駅の路線に対応する番号を保存する', async () => {
    const { store } = setup();
    const station = createStation(3, {
      ...c,
      line: {
        ...c.line,
        lineSymbols: [
          {
            __typename: 'LineSymbol',
            symbol: 'JC',
            shape: 'SQUARE',
            color: '#F15A22',
          },
        ],
      },
      stationNumbers: [
        createStationNumber('M', 'M-08'),
        createStationNumber('JC', 'JC-05', { lineSymbolShape: 'SQUARE' }),
      ],
    });
    act(() => store.set(stationAtom, station));
    await flush();
    const [, stops] = jest.mocked(insertRideSession).mock.calls[0];
    expect(stops[0].stationNumber).toBeNull();
    expect(stops[1]).toMatchObject({
      lineSymbol: 'JC',
      stationNumber: 'JC-05',
      lineSymbolShape: 'SQUARE',
      lineColor: '#F15A22',
    });

    act(() =>
      store.set(stationAtom, {
        ...d,
        line: station.line,
        stationNumbers: [createStationNumber('M', 'M-09')],
      })
    );
    await flush();
    const [, next] = jest.mocked(appendRideStop).mock.calls[0];
    expect(next.stationNumber).toBeNull();
  });

  it('出発駅にいるだけでは何も書かない', async () => {
    const { store } = setup();
    tick(60_000);
    act(() => store.set(arrivedAtom, false));
    act(() => store.set(arrivedAtom, true));
    await flush();
    expect(insertRideSession).not.toHaveBeenCalled();
  });

  it('通過駅しか検出していない間は確定しない', async () => {
    const { store } = setup();
    act(() => store.set(arrivedAtom, false));
    act(() => store.set(stationAtom, b));
    await flush();
    expect(insertRideSession).not.toHaveBeenCalled();
  });

  it('次の駅に到着したら、溜めていた駅とまとめてセッションを書く', async () => {
    const { store } = setup();
    tick(10_000);
    const departedAt = now;
    act(() => store.set(arrivedAtom, false));
    tick(60_000);
    const passedAt = now;
    act(() => store.set(stationAtom, b));
    tick(60_000);
    const arrivedAt = now;
    act(() => {
      store.set(stationAtom, c);
      store.set(arrivedAtom, true);
    });
    await flush();

    expect(insertRideSession).toHaveBeenCalledTimes(1);
    const [session, stops] = (insertRideSession as jest.Mock).mock.calls[0];
    expect(session).toEqual({
      id: 'session-1',
      startedAt: departedAt,
      endedAt: arrivedAt,
      lineId: 11,
      lineName: '中央線快速',
      lineColor: '#F15A22',
      trainTypeId: null,
      direction: 'INBOUND',
    });
    expect(
      stops.map((s: { stationId: number; kind: string }) => [
        s.stationId,
        s.kind,
      ])
    ).toEqual([
      [1, 'arrived'],
      [2, 'passed'],
      [3, 'arrived'],
    ]);
    expect(stops[0]).toMatchObject({
      seq: 0,
      arrivedAt: null,
      departedAt,
      distanceFromPrevious: 0,
    });
    expect(stops[1]).toMatchObject({
      seq: 1,
      arrivedAt: passedAt,
      distanceFromPrevious: getRideDistanceMeters(stations, a, b, false),
    });
    expect(stops[2]).toMatchObject({
      seq: 2,
      arrivedAt,
      distanceFromPrevious: getRideDistanceMeters(stations, b, c, false),
    });
  });

  it('確定後は駅を検出するたびに追記し、発車時刻を書き足す', async () => {
    const { store } = setup();
    act(() => store.set(arrivedAtom, false));
    act(() => {
      store.set(stationAtom, c);
      store.set(arrivedAtom, true);
    });
    await flush();
    expect(insertRideSession).toHaveBeenCalledTimes(1);

    tick(30_000);
    const departedAt = now;
    act(() => store.set(arrivedAtom, false));
    await flush();
    expect(updateRideStopDeparture).toHaveBeenCalledWith(
      'session-1',
      1,
      departedAt
    );

    tick(60_000);
    act(() => {
      store.set(stationAtom, d);
      store.set(arrivedAtom, true);
    });
    await flush();
    expect(appendRideStop).toHaveBeenCalledWith(
      'session-1',
      expect.objectContaining({
        seq: 2,
        stationId: 4,
        kind: 'arrived',
        arrivedAt: now,
        distanceFromPrevious: getRideDistanceMeters(stations, c, d, false),
      })
    );
  });

  it('セッションの書き込みに失敗したら、次の発車で溜めた駅ごと書き直し、以降は追記する', async () => {
    const consoleErrorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => {});
    (insertRideSession as jest.Mock).mockRejectedValueOnce(new Error('db'));
    const { store } = setup();
    act(() => store.set(arrivedAtom, false));
    act(() => {
      store.set(stationAtom, c);
      store.set(arrivedAtom, true);
    });
    await flush();
    expect(insertRideSession).toHaveBeenCalledTimes(1);

    tick(30_000);
    const departedAt = now;
    act(() => store.set(arrivedAtom, false));
    await flush();
    expect(insertRideSession).toHaveBeenCalledTimes(2);
    const [, retried] = (insertRideSession as jest.Mock).mock.calls[1];
    expect(retried.map((s: { stationId: number }) => s.stationId)).toEqual([
      1, 3,
    ]);
    // 書き直しの時点で分かっている発車時刻は、駅の行に含めて書く
    expect(retried[1].departedAt).toBe(departedAt);
    expect(updateRideStopDeparture).not.toHaveBeenCalled();

    act(() => {
      store.set(stationAtom, d);
      store.set(arrivedAtom, true);
    });
    await flush();
    expect(appendRideStop).toHaveBeenCalledWith(
      'session-1',
      expect.objectContaining({ seq: 2, stationId: 4 })
    );
    consoleErrorSpy.mockRestore();
  });

  it('最初の書き込み中に着いた駅も、書き込みが失敗したら書き直しに含める', async () => {
    const consoleErrorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => {});
    let rejectFirst: (err: Error) => void = () => {};
    (insertRideSession as jest.Mock).mockImplementationOnce(
      () =>
        new Promise<void>((_, reject) => {
          rejectFirst = reject;
        })
    );
    const { store } = setup();
    act(() => store.set(arrivedAtom, false));
    act(() => {
      store.set(stationAtom, c);
      store.set(arrivedAtom, true);
    });
    await flush();
    // 最初の書き込みが終わる前に次の駅へ着く
    act(() => store.set(arrivedAtom, false));
    act(() => {
      store.set(stationAtom, d);
      store.set(arrivedAtom, true);
    });
    await flush();
    expect(insertRideSession).toHaveBeenCalledTimes(1);

    await act(async () => {
      rejectFirst(new Error('db'));
    });
    await flush();

    // 失敗したセッションへの追記ではなく、着いた駅まで含めて書き直す
    expect(appendRideStop).not.toHaveBeenCalled();
    expect(insertRideSession).toHaveBeenCalledTimes(2);
    const [, retried] = (insertRideSession as jest.Mock).mock.calls[1];
    expect(retried.map((s: { stationId: number }) => s.stationId)).toEqual([
      1, 3, 4,
    ]);
    consoleErrorSpy.mockRestore();
  });

  it('最後の到着で書き込みに失敗しても、画面を抜けるときに書き直す', async () => {
    const consoleErrorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => {});
    (insertRideSession as jest.Mock).mockRejectedValueOnce(new Error('db'));
    const { store, hook } = setup();
    act(() => store.set(arrivedAtom, false));
    act(() => {
      store.set(stationAtom, c);
      store.set(arrivedAtom, true);
    });
    await flush();
    expect(insertRideSession).toHaveBeenCalledTimes(1);

    hook.unmount();
    await flush();
    expect(insertRideSession).toHaveBeenCalledTimes(2);
    const [, retried] = (insertRideSession as jest.Mock).mock.calls[1];
    expect(retried.map((s: { stationId: number }) => s.stationId)).toEqual([
      1, 3,
    ]);
    consoleErrorSpy.mockRestore();
  });

  it('書き込みが済んでいれば、画面を抜けても書き直さない', async () => {
    const { store, hook } = setup();
    act(() => store.set(arrivedAtom, false));
    act(() => {
      store.set(stationAtom, c);
      store.set(arrivedAtom, true);
    });
    await flush();
    hook.unmount();
    await flush();
    expect(insertRideSession).toHaveBeenCalledTimes(1);
    expect(appendRideStop).not.toHaveBeenCalled();
  });

  it('途中の駅を取りこぼしても、あいだの駅をたどった距離で記録する', async () => {
    const { store } = setup();
    act(() => store.set(arrivedAtom, false));
    act(() => {
      store.set(stationAtom, e);
      store.set(arrivedAtom, true);
    });
    await flush();
    const [, stops] = (insertRideSession as jest.Mock).mock.calls[0];
    expect(stops[1].distanceFromPrevious).toBe(
      getRideDistanceMeters(stations, a, e, false)
    );
  });

  it('駅の座標と、取りこぼした駅も含めてたどった駅の座標を記録する', async () => {
    const { store } = setup();
    act(() => store.set(arrivedAtom, false));
    act(() => {
      store.set(stationAtom, e);
      store.set(arrivedAtom, true);
    });
    await flush();
    const [, stops] = (insertRideSession as jest.Mock).mock.calls[0];
    expect(stops[0]).toMatchObject({
      latitude: 35.68,
      longitude: 139.7,
      pathFromPrevious: [],
    });
    // a と e のあいだにある b・c・d を、進んだ順に持つ
    expect(stops[1]).toMatchObject({
      latitude: 35.68,
      longitude: 139.744,
      pathFromPrevious: [
        { latitude: 35.68, longitude: 139.711 },
        { latitude: 35.68, longitude: 139.722 },
        { latitude: 35.68, longitude: 139.733 },
      ],
    });
  });

  it('駅の都道府県を記録し、1〜47 の外の値は記録しない', async () => {
    const outside = createStation(9, {
      latitude: 35.68,
      longitude: 139.755,
      stopCondition: StopCondition.All,
      line: { id: 11, nameShort: '中央線快速', color: '#F15A22' },
      prefectureId: 99,
    });
    const { store } = setup();
    act(() => store.set(arrivedAtom, false));
    act(() => {
      store.set(stationAtom, c);
      store.set(arrivedAtom, true);
    });
    act(() => store.set(arrivedAtom, false));
    act(() => {
      store.set(stationAtom, outside);
      store.set(arrivedAtom, true);
    });
    await flush();
    // 書き込み待ちのあいだに検出した駅はセッションの書き込みにまとめて入るので、
    // セッションと追記の両方から書いた駅を集める
    const [, inserted] = (insertRideSession as jest.Mock).mock.calls[0];
    const appended = (appendRideStop as jest.Mock).mock.calls.map(
      ([, stop]) => stop
    );
    const written = [...inserted, ...appended];
    expect(written.map((stop) => [stop.stationId, stop.prefectureId])).toEqual([
      [1, 13],
      [3, 13],
      [9, null],
    ]);
  });

  it('線路の長さを知っている区間は、線路の長さで記録する', async () => {
    rememberTrackDistances([
      { id: 1, trackDistanceFromPrevious: null },
      { id: 2, trackDistanceFromPrevious: 1200 },
      { id: 3, trackDistanceFromPrevious: 1300 },
    ]);
    const { store } = setup();
    act(() => store.set(arrivedAtom, false));
    act(() => {
      store.set(stationAtom, c);
      store.set(arrivedAtom, true);
    });
    await flush();
    const [, stops] = (insertRideSession as jest.Mock).mock.calls[0];
    expect(stops[1]).toMatchObject({
      stationId: 3,
      distanceFromPrevious: 1200 + 1300,
      distanceSource: 'track',
    });
    resetTrackDistancesForTesting();
  });

  describe('ETA 上の所要時間', () => {
    const etaStop = (
      id: number,
      cumulativeMinutes: number | null,
      departureCumulativeMinutes: number | null = cumulativeMinutes
    ) => ({
      stationId: id,
      stationGroupId: id,
      cumulativeMinutes,
      departureCumulativeMinutes,
    });

    it('出発駅は発車から、それ以外は到着(通過)から次の駅までを記録する', async () => {
      // 出発駅は 0.5 分に発車、駅3には 2.0 分に着いて 2.5 分に発車する
      mockEtaStops = [
        etaStop(1, 0, 0.5),
        etaStop(2, 1.5),
        etaStop(3, 2.0, 2.5),
        etaStop(4, 4.0),
      ];
      const { store } = setup();
      act(() => store.set(arrivedAtom, false));
      act(() => store.set(stationAtom, b));
      act(() => {
        store.set(stationAtom, c);
        store.set(arrivedAtom, true);
      });
      await flush();
      expect(
        (insertRideSession as jest.Mock).mock.calls[0][1].map(
          (s: { etaMinutesFromPrevious: number | null }) =>
            s.etaMinutesFromPrevious
        )
      ).toEqual([null, 1.0, 0.5]);

      act(() => store.set(arrivedAtom, false));
      act(() => {
        store.set(stationAtom, d);
        store.set(arrivedAtom, true);
      });
      await flush();
      // 駅3の停車時間を含めて、到着から数える
      expect(appendRideStop).toHaveBeenCalledWith(
        'session-1',
        expect.objectContaining({ stationId: 4, etaMinutesFromPrevious: 2.0 })
      );
    });

    it('ETA を引けない駅は null にし、次の駅は前に引けた駅から数える', async () => {
      mockEtaStops = [etaStop(1, 0, 0.5), etaStop(2, null), etaStop(3, 3.0)];
      const { store } = setup();
      act(() => store.set(arrivedAtom, false));
      act(() => store.set(stationAtom, b));
      act(() => {
        store.set(stationAtom, c);
        store.set(arrivedAtom, true);
      });
      await flush();
      expect(
        (insertRideSession as jest.Mock).mock.calls[0][1].map(
          (s: { etaMinutesFromPrevious: number | null }) =>
            s.etaMinutesFromPrevious
        )
      ).toEqual([null, null, 2.5]);
    });
  });

  describe('直通運転の接続駅', () => {
    // 接続駅 c は、駅リストに前の路線の駅(c)と次の路線の駅(c2)として2回並ぶ
    const nextLine = { id: 22, nameShort: '総武線', color: '#FFD400' };
    const c2 = createStation(30, {
      groupId: c.groupId,
      latitude: c.latitude,
      longitude: c.longitude,
      stopCondition: StopCondition.All,
      line: nextLine,
      prefectureId: 13,
    });
    const d2 = createStation(40, {
      latitude: 35.68,
      longitude: 139.733,
      stopCondition: StopCondition.All,
      line: nextLine,
      prefectureId: 13,
    });
    const throughStations = [a, b, c, c2, d2];

    it('前の路線の駅と次の路線の駅を行き来しても、同じ駅を2度書かない', async () => {
      const { store } = setup();
      act(() => store.set(stationsAtom, throughStations));
      act(() => store.set(arrivedAtom, false));
      act(() => {
        store.set(stationAtom, c);
        store.set(arrivedAtom, true);
      });
      act(() => store.set(stationAtom, c2));
      act(() => store.set(stationAtom, c));
      act(() => store.set(stationAtom, c2));
      await flush();
      expect(insertRideSession).toHaveBeenCalledTimes(1);
      expect(
        (insertRideSession as jest.Mock).mock.calls[0][1].map(
          (s: { stationId: number }) => s.stationId
        )
      ).toEqual([1, 3]);
      expect(appendRideStop).not.toHaveBeenCalled();

      act(() => store.set(arrivedAtom, false));
      act(() => {
        store.set(stationAtom, d2);
        store.set(arrivedAtom, true);
      });
      await flush();
      expect(appendRideStop).toHaveBeenCalledTimes(1);
      expect(appendRideStop).toHaveBeenCalledWith(
        'session-1',
        expect.objectContaining({
          seq: 2,
          stationId: 40,
          lineId: 22,
          distanceFromPrevious: getRideDistanceMeters(
            throughStations,
            c2,
            d2,
            false
          ),
        })
      );
    });

    it('出発駅で前の路線の駅と次の路線の駅を行き来しても、乗車を確定しない', async () => {
      const a2 = createStation(10, {
        groupId: a.groupId,
        latitude: a.latitude,
        longitude: a.longitude,
        stopCondition: StopCondition.All,
        line: nextLine,
        prefectureId: 13,
      });
      const { store } = setup();
      act(() => store.set(stationsAtom, [a, a2, b, c]));
      act(() => store.set(stationAtom, a2));
      act(() => store.set(stationAtom, a));
      await flush();
      expect(insertRideSession).not.toHaveBeenCalled();
    });
  });

  it('オートモードを一度でも有効にしたら、画面を抜けるまで記録しない', async () => {
    const { store } = setup();
    act(() => store.set(autoModeEnabledAtom, true));
    act(() => store.set(stationAtom, c));
    act(() => store.set(autoModeEnabledAtom, false));
    act(() => {
      store.set(stationAtom, d);
      store.set(arrivedAtom, true);
    });
    await flush();
    expect(insertRideSession).not.toHaveBeenCalled();
    expect(appendRideStop).not.toHaveBeenCalled();
  });
});
