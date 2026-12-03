import { StopCondition } from '~/@types/graphql';
import { buildLeg, findImuOriginIndex } from '~/lib/imuShadow';
import { createStation } from '~/utils/test/factories';
import { getTimetableService } from './isPass';

it.each([true, false])(
  '駅IDが異なる訪問にもそのホームの停車条件を使う（格納順 %s）',
  (forward) => {
    const alias = createStation(30, {
      groupId: 3,
      stopCondition: StopCondition.All,
    });
    const pass = createStation(3, {
      groupId: 3,
      stopCondition: StopCondition.Not,
    });
    const stations = [alias, createStation(4), pass];
    const stops = stations.map((s) => ({
      stationId: s.groupId,
      stationGroupId: s.groupId,
      stopsHere: true,
    }));
    const service = getTimetableService(
      stops,
      forward ? stations : stations.slice().reverse(),
      forward
    );
    expect(service.stationAt(0)).toBe(alias);
    expect(service.servesStop(stops[2], 2)).toBe(false);
    const incomplete = getTimetableService(stops, [pass], true);
    expect(incomplete.servesStop(stops[0], 0)).toBe(true);
    expect(incomplete.stationAt(0)).toBeUndefined();
  }
);

it('時刻表にない路線別IDでも、その訪問の停車駅を発車案内に引き継ぐ', () => {
  const stations = [createStation(1), createStation(30, { groupId: 3 })];
  const stops = [
    { stationId: 1, stationGroupId: 1, stopsHere: true },
    { stationId: 3, stationGroupId: 3, stopsHere: true },
  ];
  const route = getTimetableService(stops, stations, true);
  expect(buildLeg(stops, 0, () => 500, route)?.leg).toMatchObject({
    toId: 3,
    toAliases: [30],
  });
});

it('時刻表が通過側のIDにまとめた接続駅でも停車するホームへ向かう', () => {
  const served = createStation(20, {
    groupId: 2,
    stopCondition: StopCondition.All,
  });
  const pass = createStation(2, { stopCondition: StopCondition.Not });
  const stations = [createStation(1), served, pass, createStation(3)];
  const stops = [1, 2, 3].map((id) => ({
    stationId: id,
    stationGroupId: id,
    stopsHere: true,
  }));
  const service = getTimetableService(stops, stations, true);
  expect(service.stationAt(1)).toBe(served);
  expect(buildLeg(stops, 0, () => 500, service)?.nextIndex).toBe(1);
});

it('同じホームを通過して後から停車するときは発車区間を推定しない', () => {
  const pass = createStation(20, {
    groupId: 2,
    stopCondition: StopCondition.Not,
  });
  const stations = [
    pass,
    createStation(3),
    { ...pass, stopCondition: StopCondition.All },
    createStation(4),
  ];
  const stops = [200, 3, 201, 4].map((id, i) => ({
    stationId: id,
    stationGroupId: stations[i].groupId,
    stopsHere: true,
  }));
  expect(
    findImuOriginIndex(stops, 20, 2, getTimetableService(stops, stations, true))
  ).toBeNull();
});

it('アプリにない時刻表のホームには隣の通過条件を流用しない', () => {
  const stations = [
    createStation(1),
    createStation(20, { groupId: 2, stopCondition: StopCondition.Not }),
    createStation(3),
  ];
  const stops = [1, 20, 2, 3].map((id) => ({
    stationId: id,
    stationGroupId: id === 20 ? 2 : id,
    stopsHere: true,
  }));
  const service = getTimetableService(stops, stations, true);
  expect(service.servesStop(stops[1], 1)).toBe(false);
  expect(service.servesStop(stops[2], 2)).toBe(true);
  expect(buildLeg(stops, 0, () => 500, service)?.nextIndex).toBe(2);
});

it('時刻表が出発側のIDにまとめた接続駅で入線側の停車ホームも目的地になる', () => {
  const stations = [
    createStation(1),
    createStation(20, { groupId: 2 }),
    createStation(2),
    createStation(3),
  ];
  const stops = [1, 2, 3].map((id) => ({
    stationId: id,
    stationGroupId: id,
    stopsHere: true,
  }));
  expect(
    buildLeg(stops, 0, () => 500, getTimetableService(stops, stations, true))
      ?.leg
  ).toMatchObject({ toId: 2, toAliases: [20] });
});

it('時刻表では通過行にだけ載っているアプリの接続駅IDも停車する区間の別名に含める', () => {
  const stations = [
    createStation(1),
    createStation(20, { groupId: 2 }),
    createStation(3),
  ];
  const stops = [1, 2, 20, 3].map((id) => ({
    stationId: id,
    stationGroupId: id === 20 ? 2 : id,
    stopsHere: id !== 20,
  }));
  expect(
    buildLeg(stops, 0, () => 500, getTimetableService(stops, stations, true))
      ?.leg.toAliases
  ).toContain(20);
});

it.each([
  [35, null],
  [35.02, 0],
] as const)(
  '別のIDで再訪するホームの位置から発車区間を特定する (%s)',
  (latitude, expected) => {
    const origin = createStation(11, {
      groupId: 1,
      latitude: 35,
      longitude: 139,
    });
    const stations = [
      origin,
      createStation(2),
      createStation(12, {
        groupId: 1,
        latitude,
        longitude: 139,
        stopCondition: StopCondition.Not,
      }),
    ];
    const stops = stations.map((station, i) => ({
      stationId: i + 100,
      stationGroupId: station.groupId,
      stopsHere: i !== 2,
    }));
    expect(
      getTimetableService(stops, stations, true).observedOriginIndex(origin)
    ).toBe(expected);
  }
);

it('日曜に確認した休日停車駅から、月曜の次駅へ発車する', () => {
  jest.useFakeTimers().setSystemTime(new Date('2026-12-07T00:00:01Z'));
  try {
    const stations = [1, 2, 3].map((id) =>
      createStation(id, {
        stopCondition: id < 3 ? StopCondition.Holiday : StopCondition.All,
      })
    );
    const stops = stations.map((s, i) => ({
      stationId: s.id,
      stationGroupId: s.groupId,
      stopsHere: true,
      cumulativeMinutes: i * 2,
      departureCumulativeMinutes: i * 2 + 0.5,
    }));
    const service = getTimetableService(stops, stations, true);
    expect(service.observedOriginIndex(stations[0])).toBeNull();
    const origin = service.observedOriginIndex(
      stations[0],
      Date.parse('2026-12-06T23:59:59Z')
    );
    expect(origin).toBe(0);
    expect(
      buildLeg(stops, origin ?? -1, () => 500, service)?.leg
    ).toMatchObject({ toId: 3, etaSeconds: 180 });
  } finally {
    jest.useRealTimers();
  }
});
