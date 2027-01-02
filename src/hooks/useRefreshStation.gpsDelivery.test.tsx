import { join } from 'node:path';
import { act, renderHook } from '@testing-library/react-native';
import type { LocationObject } from 'expo-location';
import { createStore, Provider } from 'jotai';
import { Platform } from 'react-native';
import { TransportType } from '~/@types/graphql';
import * as appStore from '~/store';
import { etaAnchorAtom, etaStopsAtom } from '~/store/atoms/etaFallback';
import { selectedLineAtom } from '~/store/atoms/line';
import {
  locationAccuracyOutlierAtom,
  locationAtom,
  resetLocationState,
} from '~/store/atoms/location';
import notifyState from '~/store/atoms/notify';
import {
  displayApproachingAtom,
  displayArrivedAtom,
  selectedBoundAtom,
  selectedDirectionAtom,
  stationAtom,
  stationsAtom,
} from '~/store/atoms/station';
import { setI18nConfig, translate } from '~/translation';
import { handleLocationTaskBatch } from '~/utils/handleLocationTaskBatch';
import {
  handleTrackingLocation,
  resetTrackingLocationDedup,
} from '~/utils/handleTrackingLocation';
import {
  getLocationDeliveryDiagnostics,
  resetLocationDeliveryDiagnostics,
} from '~/utils/locationDeliveryDiagnostics';
import sendNotificationAsync from '~/utils/native/ios/sensitiveNotificationMoudle';
import { createStation } from '~/utils/test/factories';
import {
  findStops,
  GPX_DIR,
  parseGpx,
  type TrackPoint,
  toLocation,
  trackDistance,
  truthAt,
} from '~/utils/test/gpxTrack';
import { useEtaAnchor } from './useEtaAnchor';
import { useRefreshStation } from './useRefreshStation';

jest.mock('~/utils/native/ios/sensitiveNotificationMoudle', () => ({
  __esModule: true,
  default: jest.fn(async () => {}),
}));
jest.mock('~/lib/remoteConfig', () => ({
  getMaxPermitAccuracy: () => 1500,
  isEtaAssistEnabled: () => true,
  getEtaFallbackArrivalConfirmMarginSec: () => 30,
}));
// Jest は iOS で定数を読み込むため、速度失効時の iOS 専用タイマーも無効にする。
jest.mock('~/constants/location', () => ({
  ...jest.requireActual('~/constants/location'),
  NEEDS_LOCATION_HEARTBEAT: false,
}));

// 生成済み GPX の最初の途中駅を基準にする。速度は直前 1 秒の移動距離から求める。
// 配信時刻と精度はテストの入力で、端末の実測値ではない。
const track = parseGpx(join(GPX_DIR, 'KeioSpecialExpress.gpx'));
const stops = findStops(track).slice(0, 5);
const arrival = stops[1].arriveAt;
function sample(track: TrackPoint[], time: number, accuracy: number) {
  const point = truthAt(track, time);
  const location = toLocation(point, accuracy);
  location.coords.speed = trackDistance(truthAt(track, point.t - 1000), point);
  return location;
}
const fix = (seconds: number, accuracy = 10) =>
  sample(track, arrival + seconds * 1000, accuracy);

// 位置の採否と通知の要求時刻を記録する。OS の提示順や画面を描画した時刻は対象外。
const originalOS = Platform.OS;
beforeAll(setI18nConfig);
beforeEach(() => {
  Platform.OS = 'android';
  jest.replaceProperty(appStore, 'store', createStore());
  resetLocationState();
  resetTrackingLocationDedup();
  resetLocationDeliveryDiagnostics();
});
afterEach(() => {
  Platform.OS = originalOS;
  jest.restoreAllMocks();
  jest.useRealTimers();
  jest.clearAllMocks();
});

function ride(
  target = 2,
  points = stops.map((s) => s.anchor),
  baseline = arrival,
  targets = [target]
) {
  const { store } = appStore;
  const route = points.map(({ lat, lon }, i) =>
    createStation(i + 1, {
      latitude: lat,
      longitude: lon,
      line: { transportType: TransportType.Rail },
    })
  );
  store.set(stationsAtom, route);
  store.set(stationAtom, route[0]);
  store.set(selectedLineAtom, route[0].line ?? null);
  store.set(selectedBoundAtom, route[route.length - 1]);
  store.set(selectedDirectionAtom, 'INBOUND');
  store.set(notifyState, {
    targetStationIds: targets,
    wrongDirectionNotifyEnabled: false,
  });

  const clock = jest.spyOn(Date, 'now').mockReturnValue(points[0].t);
  const requests: [number, string][] = [];
  jest.mocked(sendNotificationAsync).mockImplementation(async ({ body }) => {
    requests.push([(Date.now() - baseline) / 1000, body]);
  });
  renderHook(useRefreshStation, {
    wrapper: ({ children }) => <Provider store={store}>{children}</Provider>,
  });
  const watch = (location: LocationObject, received = location.timestamp) => {
    clock.mockReturnValue(received);
    act(() => {
      handleTrackingLocation(location, 'watch');
    });
  };
  const task = (received: number, ...batch: LocationObject[]) => {
    clock.mockReturnValue(received);
    act(() => {
      handleLocationTaskBatch(batch);
    });
  };
  const station = `Station${target}`;
  return {
    store,
    watch,
    task,
    requests,
    approach: translate('notificationApproaching', { station }),
    arrived: translate('notificationArrived', { station }),
  };
}

const outcomes = () =>
  getLocationDeliveryDiagnostics().recent.map((r) => r.outcome);

it('10秒ごとの watch で接近し、同じ測位の task 再配信では通知を重ねない', () => {
  const { store, watch, task, requests, approach, arrived } = ride();
  const start = (track[0].t - arrival) / 1000;
  for (let sec = start; sec < 0; sec += 10) watch(fix(sec));
  expect(store.get(displayApproachingAtom)).toBe(true);
  expect(store.get(displayArrivedAtom)).toBe(false);
  // findStops は次の 1 秒が低速になる点を停車開始とする。直前の 1 秒ではまだ走行中。
  const entering = fix(0);
  expect(entering.coords.speed).toBeGreaterThan(1.5);
  watch(entering);
  expect(store.get(displayArrivedAtom)).toBe(false);
  task(arrival + 1000, fix(-10), fix(0));
  watch(fix(10));
  expect(outcomes().slice(-4)).toEqual([
    'accepted',
    'not-selected',
    'rejectedAsDuplicate',
    'accepted',
  ]);
  expect(store.get(stationAtom)?.id).toBe(2);
  expect(requests).toEqual([
    [-90, approach],
    [10, arrived],
  ]);
});

// dev (046b81eed) と比較した通常配信の到着時刻。最初の途中駅の停車開始を
// 0秒として、途中4駅の到着状態と通知を別々に確認する。
describe.each([
  { file: 'KeioSpecialExpress', times: [10, 150, 450, 780] },
  { file: 'KatamachiRapid', times: [7, 127, 297, 487] },
  { file: 'SobuRapid', times: [2, 312, 702, 922] },
])('$file', ({ file, times }) => {
  const route = parseGpx(join(GPX_DIR, `${file}.gpx`));
  const stations = findStops(route).slice(0, 5);
  const start = stations[1].arriveAt;
  it.each([10, 300])(
    '10秒間隔で4駅分の到着時刻を維持し、停車中に次駅の接近を通知しない（精度%im）',
    (accuracy) => {
      const { store, watch, requests } = ride(
        2,
        stations.map((s) => s.anchor),
        start,
        [2, 3, 4, 5]
      );
      const arrivals: [number, number | undefined | null][] = [];
      let dwelling = true;
      for (let t = route[0].t; t <= stations[4].arriveAt + 10000; t += 10000) {
        const count = requests.length;
        watch(sample(route, t, accuracy));
        const arrived = store.get(displayArrivedAtom);
        if (arrived && !dwelling)
          arrivals.push([(t - start) / 1000, store.get(stationAtom)?.id]);
        if (arrived && dwelling) expect(requests).toHaveLength(count);
        dwelling = arrived;
      }
      expect(arrivals).toEqual(times.map((t, i) => [t, i + 2]));
      expect(requests).toHaveLength(8);
      times.forEach((time, i) => {
        const station = `Station${i + 2}`;
        expect(requests[i * 2][1]).toBe(
          translate('notificationApproaching', { station })
        );
        expect(requests[i * 2][0]).toBeLessThan(time);
        expect(requests[i * 2 + 1]).toEqual([
          time,
          translate('notificationArrived', { station }),
        ]);
      });
    }
  );
});

it.each([10000, 10001])(
  '到着圏内を高速走行中の測位は受信が遅れても到着に使わない（%i ms）',
  (delay) => {
    const { store, watch, requests, approach, arrived } = ride();
    const moving = fix(-10);
    expect(moving.coords.speed).toBeGreaterThan(1.5);
    watch(moving, moving.timestamp + delay);
    const at = (delay - 10000) / 1000;
    expect(store.get(displayArrivedAtom)).toBe(false);
    expect(requests).toEqual([[at, approach]]);
    watch(fix(10));
    expect(store.get(displayArrivedAtom)).toBe(true);
    expect(requests).toEqual([
      [at, approach],
      [10, arrived],
    ]);
  }
);

it('接近圏を含むバッチが停車後に届くと、到着だけを一度要求する', () => {
  const { store, watch, task, requests, arrived } = ride();
  watch(fix(-100));
  expect(requests).toEqual([]);
  task(arrival + 10000, fix(-40), fix(-10), fix(1));
  expect(outcomes()).toEqual([
    'accepted',
    'not-selected',
    'not-selected',
    'accepted',
  ]);
  expect(store.get(locationAtom)?.timestamp).toBe(arrival + 1000);
  expect(store.get(displayApproachingAtom)).toBe(false);
  expect(store.get(displayArrivedAtom)).toBe(true);
  expect(requests).toEqual([[10, arrived]]);
  watch(fix(11));
  expect(requests).toEqual([[10, arrived]]);
});

it('端末時計より1ms先の停車点で到着し、再配信を待たずに一度だけ通知する', () => {
  const { store, task, watch, requests, arrived } = ride();
  const stopped = fix(1);
  task(stopped.timestamp - 1, fix(-5), stopped);
  expect(store.get(locationAtom)?.timestamp).toBe(stopped.timestamp);
  expect(store.get(displayArrivedAtom)).toBe(true);
  expect(store.get(stationAtom)?.id).toBe(2);
  expect(requests).toEqual([[0.999, arrived]]);
  watch(stopped);
  expect(outcomes().at(-1)).toBe('rejectedAsDuplicate');
  expect(requests).toEqual([[0.999, arrived]]);
});

it('初回のバッチがすでに停車点を含む場合も接近を遡って送らない', () => {
  const { task, requests, arrived } = ride();
  task(arrival + 10000, fix(-40), fix(1));
  expect(requests).toEqual([[10, arrived]]);
});

it.each([4.99, 5])(
  '期限を過ぎた速度が %f m/s のとき、走行速度以上だけ到着を保留する',
  (speed) => {
    const { store, watch, requests, approach, arrived } = ride();
    const point = fix(-10);
    point.coords.speed = speed;
    watch(point, point.timestamp + 10001);
    expect(store.get(displayArrivedAtom)).toBe(speed < 5);
    expect(requests).toEqual(
      speed < 5
        ? [
            [0.001, approach],
            [0.001, arrived],
          ]
        : [[0.001, approach]]
    );
  }
);

it('末尾が精度上限を超えた場合は直前の良好な点を採用し、watch と重複させない', () => {
  const { store, watch, task, requests, approach, arrived } = ride();
  watch(fix(-100));
  task(arrival, fix(-10), fix(0, 1501));
  expect(store.get(locationAtom)?.timestamp).toBe(arrival - 10000);
  expect(store.get(locationAccuracyOutlierAtom)).toBe(false);
  expect(requests).toEqual([[0, approach]]);
  watch(fix(-10), arrival + 1000);
  watch(fix(0), arrival + 2000);
  expect(outcomes()).toEqual([
    'accepted',
    'accepted',
    'not-selected',
    'rejectedAsDuplicate',
    'accepted',
  ]);
  expect(store.get(locationAtom)?.timestamp).toBe(arrival);
  expect(store.get(displayArrivedAtom)).toBe(false);
  watch(fix(10));
  expect(store.get(locationAccuracyOutlierAtom)).toBe(false);
  expect(requests).toEqual([
    [0, approach],
    [10, arrived],
  ]);
});

it('先に watch が接近点を受理していれば末尾の精度棄却後も接近通知を繰り返さない', () => {
  const { store, watch, task, requests, approach, arrived } = ride();
  watch(fix(-100));
  watch(fix(-10));
  task(arrival, fix(-10), fix(0, 1501));
  expect(store.get(locationAtom)?.timestamp).toBe(arrival - 10000);
  expect(requests).toEqual([[-10, approach]]);
  watch(fix(10));
  expect(requests).toEqual([
    [-10, approach],
    [10, arrived],
  ]);
});

it('末尾が古い再配信なら、時刻が新しい先頭を採用して後続の watch を除外する', () => {
  const { store, watch, task, requests, approach } = ride();
  watch(fix(-100));
  task(arrival - 40000, fix(-40), fix(-100));
  expect(outcomes()).toEqual(['accepted', 'accepted', 'not-selected']);
  expect(requests).toEqual([[-40, approach]]);
  watch(fix(-40));
  expect(outcomes().at(-1)).toBe('rejectedAsDuplicate');
  expect(store.get(locationAtom)?.timestamp).toBe(arrival - 40000);
  expect(requests).toEqual([[-40, approach]]);
});

const origin = stops[0].anchor;
const shortSection = [
  origin,
  { ...origin, lat: origin.lat + 0.0027 },
  { ...origin, lat: origin.lat + 0.01 },
];

it.each([10, 300])(
  '約300mの短い駅間で前駅に停車中の通知と表示を区別する（精度%im）',
  (accuracy) => {
    const { store, watch, requests, approach, arrived } = ride(2, shortSection);
    const location = toLocation(origin, accuracy);
    location.coords.speed = 0;
    watch(location);
    expect(store.get(stationAtom)?.id).toBe(1);
    expect(store.get(displayArrivedAtom)).toBe(true);
    expect(store.get(displayApproachingAtom)).toBe(false);
    expect(requests).toEqual([]);
    // 前駅では通知済みにしない。発車後に接近し、続いて停車する。
    const moving = toLocation(
      { ...origin, lat: origin.lat + 0.0018, t: origin.t + 20000 },
      10
    );
    moving.coords.speed = 8;
    watch(moving);
    expect(store.get(displayApproachingAtom)).toBe(true);
    const stopped = toLocation({ ...shortSection[1], t: origin.t + 30000 }, 10);
    stopped.coords.speed = 0;
    watch(stopped);
    expect(store.get(stationAtom)?.id).toBe(2);
    const at = (origin.t - arrival) / 1000;
    expect(requests).toEqual([
      [at + 20, approach],
      [at + 30, arrived],
    ]);
  }
);

it('短い駅間で両駅の補正圏が重なったら、次駅を特定できるまで保留する', () => {
  const { store, watch, requests, approach, arrived } = ride(2, shortSection);
  const displaced = toLocation({ ...origin, lat: origin.lat + 0.00162 }, 300);
  displaced.coords.speed = 0;
  watch(displaced);
  expect(store.get(stationAtom)?.id).toBe(1);
  expect(store.get(displayArrivedAtom)).toBe(true);
  expect(requests).toEqual([]);
  const stopped = toLocation({ ...shortSection[1], t: origin.t + 10000 }, 10);
  stopped.coords.speed = 0;
  watch(stopped);
  const at = (stopped.timestamp - arrival) / 1000;
  expect(store.get(stationAtom)?.id).toBe(2);
  expect(requests).toEqual([
    [at, approach],
    [at, arrived],
  ]);
});

it('出発駅で保留した測位では停車時刻を記録せず、次の確かな測位で ETA を更新する', () => {
  jest.useFakeTimers();
  const { store, watch } = ride(2, shortSection);
  renderHook(useEtaAnchor, {
    wrapper: ({ children }) => <Provider store={store}>{children}</Provider>,
  });
  const displaced = toLocation({ ...origin, lat: origin.lat + 0.00162 }, 300);
  displaced.coords.speed = 0;
  watch(displaced);
  expect(store.get(displayArrivedAtom)).toBe(true);
  expect(store.get(stationAtom)?.id).toBe(1);
  expect(store.get(etaAnchorAtom)).toBeNull();
  act(() => jest.advanceTimersByTime(5000));
  expect(store.get(etaAnchorAtom)).toBeNull();

  const stopped = toLocation({ ...shortSection[1], t: origin.t + 10000 }, 10);
  stopped.coords.speed = 0;
  watch(stopped);
  expect(store.get(etaAnchorAtom)).toMatchObject({
    kind: 'AT_STATION',
    stationId: 2,
    observedAtMs: stopped.timestamp,
  });
});

it('短い駅間でも走行速度の測位では停車を引き延ばさず、その後の到着を通知する', () => {
  const { store, watch, requests, approach, arrived } = ride(2, shortSection);
  const moving = toLocation({ ...origin, lat: origin.lat + 0.00162 }, 300);
  moving.coords.speed = 5;
  watch(moving);
  expect(store.get(displayArrivedAtom)).toBe(false);
  expect(store.get(displayApproachingAtom)).toBe(true);
  const stopped = toLocation({ ...shortSection[1], t: origin.t + 10000 }, 10);
  stopped.coords.speed = 0;
  watch(stopped);
  expect(store.get(stationAtom)?.id).toBe(2);
  const at = (origin.t - arrival) / 1000;
  expect(requests).toEqual([
    [at, approach],
    [at + 10, arrived],
  ]);
});

const ahead = (seconds: number) =>
  toLocation({ ...stops[3].anchor, t: arrival + seconds * 1000 }, 10);
it('ETA未取得で速度も欠けるときは4駅目の測位を受理し、圏内で到着する', () => {
  const { watch, requests, approach, arrived } = ride(4);
  watch(ahead(0));
  expect(outcomes()).toEqual(['accepted']);
  expect(requests).toEqual([
    [0, approach],
    [0, arrived],
  ]);
});

it('ETAの許容範囲外では測位を保留し、同じ条件で90秒経過した測位で解除する', () => {
  const { store, watch, requests, approach, arrived } = ride(4);
  store.set(
    etaStopsAtom,
    stops.map((_, i) => ({
      stationId: i + 1,
      cumulativeMinutes: i * 5,
      departureCumulativeMinutes: i * 5 + 0.5,
    }))
  );
  store.set(etaAnchorAtom, {
    stationId: 1,
    kind: 'DEPARTED',
    observedAtMs: arrival - 1000,
  });

  watch(ahead(0));
  watch(ahead(89));
  expect(outcomes()).toEqual(['rejectedByEta', 'rejectedByEta']);
  expect(store.get(locationAtom)).toBeNull();
  expect(requests).toEqual([]);
  watch(ahead(90));
  expect(outcomes().at(-1)).toBe('accepted');
  expect(requests).toEqual([
    [90, approach],
    [90, arrived],
  ]);
});
