import type {
  RideCoordinate,
  RideSessionWithStops,
  RideStopRecord,
} from '~/lib/rideLog';
import {
  buildRideRoutes,
  getRideRouteRegion,
  RIDE_ROUTE_LEVELS,
} from './rideRoutes';
import { MAX_STOP_GAP_MS } from './rideStats';

const range = { start: new Date(0), end: new Date(100 * 60 * 60 * 1000) };
const MINUTE = 60 * 1000;

// 経度方向に並ぶ駅 A〜E の座標
const A = { latitude: 35.68, longitude: 139.7 };
const B = { latitude: 35.68, longitude: 139.71 };
const C = { latitude: 35.68, longitude: 139.72 };
const D = { latitude: 35.68, longitude: 139.73 };
const E = { latitude: 35.68, longitude: 139.74 };

type StopInput = {
  at: RideCoordinate | null;
  name?: string;
  path?: RideCoordinate[] | null;
  color?: string;
  minutes?: number;
  kind?: 'arrived' | 'passed';
};

const ride = (
  id: string,
  startedAt: number,
  inputs: StopInput[]
): RideSessionWithStops => {
  const stops: RideStopRecord[] = inputs.map((input, seq) => ({
    seq,
    stationId: seq + 1,
    stationGroupId: null,
    stationName: input.name ?? null,
    lineId: 11,
    lineName: '中央線快速',
    lineColor: input.color ?? '#F15A22',
    kind: input.kind ?? 'arrived',
    arrivedAt: seq === 0 ? null : startedAt + (input.minutes ?? seq) * MINUTE,
    departedAt: seq === 0 ? startedAt : null,
    distanceFromPrevious: seq === 0 ? 0 : 1000,
    distanceSource: 'haversine',
    latitude: input.at?.latitude ?? null,
    longitude: input.at?.longitude ?? null,
    pathFromPrevious: input.at ? (input.path ?? []) : null,
    prefectureId: null,
    etaMinutesFromPrevious: null,
  }));
  return {
    id,
    startedAt,
    endedAt: startedAt + inputs.length * MINUTE,
    lineId: 11,
    lineName: '中央線快速',
    lineColor: '#F15A22',
    trainTypeId: null,
    direction: 'INBOUND',
    stops,
  };
};

describe('buildRideRoutes', () => {
  it('駅番号を保存する前の乗車は、最後に駅名を記録した駅と路線から番号を補う', () => {
    const first = ride('first', 0, [
      { at: A, name: '池袋', color: '#80C241' },
      { at: B, name: '新宿' },
    ]);
    Object.assign(first.stops[0], { stationId: 1130212, lineId: 11302 });
    const last = ride('last', MINUTE, [
      { at: B, name: '新宿' },
      { at: A, name: '池袋', color: '#E60012' },
    ]);
    Object.assign(last.stops[1], {
      stationId: 2800201,
      stationGroupId: 1130212,
      lineId: 28002,
      stationNumber: null,
      lineSymbol: null,
      lineSymbolShape: null,
    });
    const endpoint = (sessions: RideSessionWithStops[]) =>
      buildRideRoutes(sessions, range).stations.find(
        (s) => s.longitude === A.longitude
      );
    expect(endpoint([first])).toMatchObject({
      lineColor: '#80C241',
      lineSymbol: 'JY',
      stationNumber: 'JY-13',
      lineSymbolShape: 'SQUARE',
    });
    expect(endpoint([first, last])).toMatchObject({
      name: '池袋',
      lineColor: '#E60012',
      lineSymbol: 'M',
      stationNumber: 'M-25',
      lineSymbolShape: 'ROUND',
    });
    expect(last.stops[1].stationNumber).toBeNull();
  });

  it.each([
    ['新宿', 1131211, 11312, 'JC', 'JC-05', 'SQUARE'],
    ['小樽', 1110301, 11103, 'S', 'S-15', 'ROUND'],
    ['ロイズタウン', 1111231, 11112, 'G', 'G-11-1', 'ROUND'],
    ['岡山', 1171301, 11713, '', '01', ''],
  ] as const)(
    '古い記録の%sに乗車時と同じ形式の駅番号を表示する',
    (name, stationId, lineId, lineSymbol, stationNumber, lineSymbolShape) => {
      const session = ride('old', 0, [
        { at: A, name: '出発駅' },
        { at: B, name },
      ]);
      Object.assign(session.stops[1], { stationId, lineId });
      expect(buildRideRoutes([session], range).stations[1]).toMatchObject({
        name,
        lineSymbol,
        stationNumber,
        lineSymbolShape,
      });
    }
  );

  it('番号を保存していれば、同梱の駅番号で置き換えない', () => {
    const session = ride('new', 0, [{ at: A, name: '新宿' }, { at: B }]);
    const saved = {
      lineSymbol: 'X',
      stationNumber: 'X-99',
      lineSymbolShape: 'ROUND',
    };
    Object.assign(session.stops[0], {
      stationId: 1130208,
      lineId: 11302,
      ...saved,
    });
    expect(buildRideRoutes([session], range).stations[0]).toMatchObject(saved);
  });

  it.each([
    ['高崎', 1131816, 11318],
    ['水道橋', 1131204, 11312],
    ['池袋', 1130212, 28002],
    ['池袋', 1130212, null],
    ['バス停', 100000001, 1000000],
  ] as const)(
    '駅と路線に合う番号がないときは駅名だけを残す (%s / %s / %s)',
    (name, stationId, lineId) => {
      const session = ride('old', 0, [{ at: A, name }, { at: B }]);
      Object.assign(session.stops[0], {
        stationId,
        lineId,
        stationNumber: null,
      });
      expect(buildRideRoutes([session], range).stations[0]).toMatchObject({
        name,
        stationNumber: null,
      });
    }
  );

  it('同じ位置では最後の駅名と同じ記録から路線色と番号を採り、以前の番号は引き継がない', () => {
    const first = ride('first', 0, [
      { at: A, name: '旧駅名' },
      { at: B, name: 'B' },
    ]);
    const last = ride('last', MINUTE, [
      { at: B, name: 'B' },
      { at: A, name: '池袋', color: '#E60012' },
    ]);
    first.stops[0].stationNumber = 'JY-13';
    const numbering = {
      lineSymbol: 'M',
      stationNumber: 'M-25',
      lineSymbolShape: 'ROUND',
    };
    Object.assign(last.stops[1], { lineId: 22, ...numbering });
    const endpoint = () =>
      buildRideRoutes([first, last], range).stations.find(
        (s) => s.longitude === A.longitude
      );
    expect(endpoint()).toMatchObject({
      name: '池袋',
      lineColor: '#E60012',
      ...numbering,
    });
    last.stops[1].stationNumber = null;
    expect(endpoint()?.stationNumber).toBeNull();
  });

  it('検出した駅のあいだを、記録時にたどった駅で埋めて1本の線にする', () => {
    const routes = buildRideRoutes(
      [
        ride('r1', 0, [
          { at: A, name: 'A' },
          { at: D, name: 'D', path: [B, C] },
        ]),
      ],
      range
    );
    expect(routes.lines).toEqual([
      { coordinates: [A, B, C, D], color: '#F15A22', level: 1 },
    ]);
    expect(routes.unmappedRideCount).toBe(0);
  });

  it('よく乗った区間ほど太さの段階を上げ、段階の変わり目で線を分ける', () => {
    const routes = buildRideRoutes(
      [
        ride('r1', 0, [{ at: A }, { at: B }, { at: C }]),
        ride('r2', 60 * MINUTE, [{ at: A }, { at: B }]),
      ],
      range
    );
    expect(routes.lines).toEqual([
      { coordinates: [A, B], color: '#F15A22', level: RIDE_ROUTE_LEVELS },
      { coordinates: [B, C], color: '#F15A22', level: 1 },
    ]);
  });

  it('逆向きに乗った区間も同じ区間として数え、2度は描かない', () => {
    const routes = buildRideRoutes(
      [
        ride('r1', 0, [{ at: A }, { at: B }]),
        ride('r2', 60 * MINUTE, [{ at: B }, { at: A }]),
      ],
      range
    );
    // 2回乗った区間なので、期間でいちばん多い回数として最も太い段階になる
    expect(routes.lines).toEqual([
      { coordinates: [A, B], color: '#F15A22', level: RIDE_ROUTE_LEVELS },
    ]);
  });

  it('駅間は到着した側の駅の路線色で描き、直通運転で色が変わるところで線を分ける', () => {
    const routes = buildRideRoutes(
      [
        ride('r1', 0, [
          { at: A },
          { at: B },
          { at: C, color: '#0079C2' },
          { at: D, color: '#0079C2' },
        ]),
      ],
      range
    );
    expect(routes.lines).toEqual([
      { coordinates: [A, B], color: '#F15A22', level: 1 },
      { coordinates: [B, C, D], color: '#0079C2', level: 1 },
    ]);
  });

  it('駅の座標を保存する前の乗車は描かず、その数を返す', () => {
    const old = ride('old', 60 * MINUTE, [{ at: null }, { at: null }]);
    const routes = buildRideRoutes(
      [
        ride('r1', 0, [{ at: A }, { at: B }]),
        {
          ...old,
          stops: old.stops.map((stop) => ({ ...stop, lineId: 22 })),
        },
      ],
      range
    );
    expect(routes.lines).toHaveLength(1);
    expect(routes.unmappedRideCount).toBe(1);
    // 描いていない乗車の路線は、描いた路線に入れない
    expect(routes.lineIds).toEqual([11]);
  });

  it('集計に数えない乗車と、期間の外に乗りはじめた乗車は描かない', () => {
    const routes = buildRideRoutes(
      [
        // 出発駅の次の駅に到着していない
        ride('passing', 0, [{ at: A }, { at: B, kind: 'passed' }]),
        ride('outside', range.end.getTime(), [{ at: A }, { at: B }]),
        // 座標が無くても、集計に数えない乗車は地図に出ない回数にも入れない
        ride('old-passing', 0, [{ at: null }, { at: null, kind: 'passed' }]),
      ],
      range
    );
    expect(routes.lines).toEqual([]);
    expect(routes.unmappedRideCount).toBe(0);
    expect(routes.bounds).toBeNull();
  });

  it('駅の検出が長く途切れたら、集計と同じくその手前までを描く', () => {
    const gapMinutes = MAX_STOP_GAP_MS / MINUTE + 10;
    const routes = buildRideRoutes(
      [
        ride('r1', 0, [
          { at: A },
          { at: B, minutes: 1 },
          { at: C, minutes: gapMinutes },
        ]),
      ],
      range
    );
    expect(routes.lines).toEqual([
      { coordinates: [A, B], color: '#F15A22', level: 1 },
    ]);
  });

  it('描いた駅を返し、線の端の駅と検出した駅の名前が分かる', () => {
    const routes = buildRideRoutes(
      [
        ride('r1', 0, [
          { at: A, name: '三鷹' },
          { at: C, name: '荻窪', path: [B] },
          { at: E, name: '新宿', path: [D] },
        ]),
      ],
      range
    );
    expect(
      routes.stations.map((s) => [s.longitude, s.name, s.isTerminal])
    ).toEqual([
      [139.7, '三鷹', true],
      [139.71, null, false],
      [139.72, '荻窪', false],
      [139.73, null, false],
      [139.74, '新宿', true],
    ]);
    expect(routes.bounds).toEqual({
      minLatitude: 35.68,
      maxLatitude: 35.68,
      minLongitude: 139.7,
      maxLongitude: 139.74,
    });
  });
});

describe('getRideRouteRegion', () => {
  it('経路の中心に、余白を足した幅で表示する。狭すぎる幅は広げる', () => {
    const region = getRideRouteRegion({
      minLatitude: 35.68,
      maxLatitude: 35.68,
      minLongitude: 139.7,
      maxLongitude: 139.8,
    });
    expect(region.latitude).toBeCloseTo(35.68);
    expect(region.longitude).toBeCloseTo(139.75);
    expect(region.longitudeDelta).toBeCloseTo(0.13);
    expect(region.latitudeDelta).toBeCloseTo(0.02);
  });
});
