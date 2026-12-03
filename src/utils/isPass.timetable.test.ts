import { StopCondition } from '~/@types/graphql';
import { buildLeg } from '~/lib/imuShadow';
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
