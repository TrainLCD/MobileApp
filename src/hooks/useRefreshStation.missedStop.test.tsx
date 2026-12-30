import { act, render, renderHook } from '@testing-library/react-native';
import type { LocationObject } from 'expo-location';
import { createStore, Provider } from 'jotai';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';
import { StopCondition, TransportType } from '~/@types/graphql';
import Header from '~/components/Header';
import * as remoteConfig from '~/lib/remoteConfig';
import { APP_THEME } from '~/models/Theme';
import { store as appStore } from '~/store';
import { etaAnchorAtom, etaStopsAtom } from '~/store/atoms/etaFallback';
import { applyImuArrivalWithReasonAtom } from '~/store/atoms/imuArrival';
import { locationAtom, setLocation } from '~/store/atoms/location';
import {
  enabledLanguagesAtom,
  firstStopAtom,
  headerStateAtom,
  stationForHeaderAtom,
} from '~/store/atoms/navigation';
import {
  activeImuDepartureAtom,
  ambiguousImuStopAtom,
  approachingAtom,
  arrivedAtom,
  displayApproachingAtom,
  displayArrivedAtom,
  lastGpsRecoveryAtom,
  markImuEtaApproachAtom,
  selectedBoundAtom,
  selectedDirectionAtom,
  showImuDepartureAtom,
  stationAtom,
  stationsAtom,
} from '~/store/atoms/station';
import { themePreferenceAtom } from '~/store/atoms/theme';
import tuningState from '~/store/atoms/tuning';
import { setI18nConfig } from '~/translation';
import { getTimetableService } from '~/utils/isPass';
import { updateLiveUpdate } from '~/utils/native/android/liveUpdateModule';
import { updateLiveActivity } from '~/utils/native/ios/liveActivityModule';
import { createStation, createStationNumber } from '~/utils/test/factories';
import { useDisplayNextStation } from './useDisplayNextStation';
import { useEtaAnchor } from './useEtaAnchor';
import { useRefreshStation } from './useRefreshStation';
import { useStoppingState } from './useStoppingState';
import { useTransitionHeaderState } from './useTransitionHeaderState';
import { useUpdateLiveActivities } from './useUpdateLiveActivities';

jest.mock('~/utils/native/ios/liveActivityModule', () => ({
  startLiveActivity: jest.fn(),
  updateLiveActivity: jest.fn(),
  stopLiveActivity: jest.fn(),
}));
jest.mock('~/utils/native/android/liveUpdateModule', () => ({
  startLiveUpdate: jest.fn(),
  updateLiveUpdate: jest.fn(),
  stopLiveUpdate: jest.fn(),
}));

jest.mock('~/hooks', () => ({
  ...jest.requireActual('./useHeaderCommonData'),
  ...jest.requireActual('./useNumbering'),
  ...jest.requireActual('./useLandscapeWindowDimensions'),
  ...jest.requireActual('./useLowPowerLayout'),
  ...jest.requireActual('./useTransferLines'),
  ...jest.requireActual('./useEstimatedMinutesByStationId'),
  useEstimateArrivalTimes: () => ({ route: null }),
}));

beforeEach(() => {
  jest.useFakeTimers();
});
afterEach(() => {
  jest.useRealTimers();
});

const setup = ({
  missedLatitude = 35.00635,
  missedHolidayStop = false,
  extraRouteStation = false,
  departureAgeMs = 300_000,
  junction = false,
  transferWalk = false,
  junctionPass = false,
  timetablePassAtExit = false,
  priorPlatform = false,
  priorNerimaPlatform = false,
  sharedStore = false,
  sharedTimetableId = false,
  viaHolidayStop = false,
  repeatedStop = false,
  returnToMissedStop = false,
  passBeforeReturn = false,
  returnServed = false,
  duplicateTransfer = false,
  viaPass = false,
  passInTimetable = true,
  passCondition = StopCondition.Not,
  junctionArrivalOnIncoming = false,
  loop = false,
  stopCondition = StopCondition.All,
} = {}) => {
  const stop = (id: number, latitude: number) =>
    createStation(id, {
      latitude,
      name: `駅${id}`,
      stationNumbers: [createStationNumber('T', `T${id}`)],
      longitude: 139,
      line: { id: loop ? 11302 : 1, transportType: TransportType.Rail },
    });
  const kasugacho = stop(37, 35.02);
  const toshimaen = stop(36, missedLatitude);
  if (missedHolidayStop) toshimaen.stopCondition = StopCondition.Holiday;
  const nerima = {
    ...stop(35, 35),
    stopCondition: junctionArrivalOnIncoming
      ? StopCondition.Not
      : stopCondition,
  };
  const junctionExit = {
    ...nerima,
    id: 45,
    latitude: transferWalk
      ? 34.997
      : junctionPass || timetablePassAtExit
        ? nerima.latitude
        : 34.9999,
    stopCondition: junctionArrivalOnIncoming
      ? StopCondition.All
      : junctionPass
        ? StopCondition.Not
        : nerima.stopCondition,
  };
  const shinEgota = stop(34, 34.986);
  const timetable = [
    ...(priorNerimaPlatform
      ? [{ station: { ...nerima, id: 90, latitude: 35.05 }, seconds: -100 }]
      : []),
    ...(priorPlatform
      ? [{ station: { ...shinEgota, id: 90, latitude: 35.05 }, seconds: -100 }]
      : []),
    { station: kasugacho, seconds: 0 },
    { station: toshimaen, seconds: 100 },
    ...(viaHolidayStop || repeatedStop
      ? [
          {
            station: {
              ...stop(40, 35.04),
              stopCondition:
                repeatedStop && !returnServed
                  ? StopCondition.All
                  : StopCondition.Holiday,
            },
            seconds: 150,
          },
        ]
      : []),
    { station: nerima, seconds: 220 },
    ...(junction || junctionPass || transferWalk
      ? [{ station: junctionExit, seconds: transferWalk ? 400 : 220 }]
      : []),
    ...(passBeforeReturn
      ? [
          {
            station: { ...toshimaen, stopCondition: StopCondition.Not },
            seconds: 250,
          },
        ]
      : []),
    ...(viaPass
      ? [
          {
            station: { ...stop(38, 34.989), stopCondition: passCondition },
            seconds: 300,
          },
        ]
      : []),
    ...(returnToMissedStop ? [{ station: toshimaen, seconds: 360 }] : []),
    { station: shinEgota, seconds: transferWalk ? 550 : 400 },
    ...(repeatedStop
      ? [
          {
            station: {
              ...stop(40, 35.04),
              stopCondition: returnServed
                ? StopCondition.All
                : StopCondition.Holiday,
            },
            seconds: 600,
          },
        ]
      : []),
  ];
  if (loop) timetable.unshift(...timetable.splice(-1));
  const direction = loop ? 'INBOUND' : 'OUTBOUND';
  const stations = timetable.map(({ station }) => station).reverse();
  // 路線の駅一覧にはあるが、乗車中の列車のダイヤにはない駅。
  if (extraRouteStation)
    stations.splice(stations.length - 1, 0, stop(99, 35.016));
  const stops = timetable
    .filter(({ station }) => passInTimetable || station.id !== 38)
    .map(({ station, seconds }) => ({
      stationId: station.id,
      stationGroupId: station.groupId,
      stopsHere:
        !(timetablePassAtExit && station === junctionExit) &&
        !(passBeforeReturn && seconds === 250),
      departureCumulativeMinutes:
        (seconds + (missedHolidayStop && station === toshimaen ? 60 : 0)) / 60,
      cumulativeMinutes:
        junctionArrivalOnIncoming && station === junctionExit
          ? null
          : seconds / 60,
    }));
  if (sharedTimetableId) stops[stops.length - 1].stationId = stops[0].stationId;
  if (duplicateTransfer) stops.push({ ...stops[stops.length - 1] });
  const store = sharedStore ? appStore : createStore();
  if (sharedStore)
    store.set(
      etaStopsAtom,
      stops.flatMap(({ stationId, cumulativeMinutes }) =>
        stationId == null || cumulativeMinutes == null
          ? []
          : [
              {
                stationId,
                cumulativeMinutes,
                departureCumulativeMinutes: cumulativeMinutes,
              },
            ]
      )
    );
  store.set(stationsAtom, stations);
  store.set(stationAtom, kasugacho);
  store.set(selectedBoundAtom, shinEgota);
  store.set(selectedDirectionAtom, direction);
  const departureTime = Date.now() - departureAgeMs;
  store.set(showImuDepartureAtom, {
    stations,
    direction,
    bound: shinEgota,
    leg: {
      fromId: 37,
      toId: 36,
      etaSeconds: 100,
      distanceM: null,
      missingPairs: [],
    },
    etaDeparture: { observedAtMs: departureTime, clockMs: 0 },
    etaRoute: {
      stops,
      service: getTimetableService(stops, stations, false),
      targetIndex: timetable.findIndex(({ station }) => station === toshimaen),
    },
  });
  const departure = store.get(activeImuDepartureAtom);
  if (!departure) throw new Error('Expected an active ETA leg');
  store.set(markImuEtaApproachAtom, departure);
  store.set(headerStateAtom, 'ARRIVING');
  const { result } = renderHook(
    () => {
      useRefreshStation();
      useEtaAnchor();
      useTransitionHeaderState();
      return useDisplayNextStation();
    },
    { wrapper: ({ children }) => <Provider store={store}>{children}</Provider> }
  );
  expect(store.get(displayApproachingAtom)).toBe(true);
  expect(result.current).toBe(toshimaen);

  const receive = (
    latitude: number,
    accuracy: number | null,
    timestamp: number,
    longitude = 139,
    deliveredAt = timestamp
  ) => {
    jest.setSystemTime(deliveredAt);
    act(() =>
      store.set(locationAtom, {
        timestamp,
        coords: { latitude, longitude, accuracy, speed: -1 },
      } as LocationObject)
    );
  };
  return {
    store,
    result,
    receive,
    departureTime,
    kasugacho,
    toshimaen,
    nerima,
    junctionExit,
    shinEgota,
  };
};

it.each([APP_THEME.LED, APP_THEME.LOW_POWER])(
  '%sでは駅名保留中も通常の次駅案内を続け、新しい測位で到着案内に戻る',
  (theme) => {
    setI18nConfig();
    const { store, receive, kasugacho, toshimaen, nerima } = setup({
      extraRouteStation: true,
    });
    act(() => {
      store.set(themePreferenceAtom, theme);
      store.set(tuningState, (previous) => ({
        ...previous,
        devOverlayEnabled: false,
      }));
      store.set(firstStopAtom, false);
      store.set(enabledLanguagesAtom, ['EN']);
      store.set(headerStateAtom, 'ARRIVING_EN');
    });
    const screen = render(
      <Provider store={store}>
        <SafeAreaInsetsContext.Provider
          value={{ top: 0, right: 0, bottom: 0, left: 0 }}
        >
          <Header />
        </SafeAreaInsetsContext.Provider>
      </Provider>
    );
    expect(screen.getAllByText('Soon').length).toBeGreaterThan(0);
    const departure = store.get(activeImuDepartureAtom);
    if (!departure) throw new Error('Missing departure');
    act(() => {
      store.set(applyImuArrivalWithReasonAtom, departure, 222);
    });
    expect(store.get(ambiguousImuStopAtom)).toBe(true);
    expect(store.get(stationAtom)).toBe(kasugacho);
    expect(screen.queryByText('Soon')).toBeNull();
    expect(screen.queryByText(/停車駅を確認中|Waiting to identify/)).toBeNull();
    expect(screen.getByText('Next')).toBeTruthy();
    expect(screen.getByText(`Station${toshimaen.id}`)).toHaveStyle({
      color: theme === APP_THEME.LED ? 'orange' : '#FFFFFF',
    });
    expect(
      screen.getByText(theme === APP_THEME.LED ? '(T36)' : 'T36')
    ).toBeTruthy();
    receive(Number(nerima.latitude), 12, Date.now() + 1000);
    expect(store.get(ambiguousImuStopAtom)).toBe(false);
    expect(store.get(headerStateAtom)).toBe('CURRENT_EN');
    expect(screen.getByText(`Station${nerima.id}`)).toBeTruthy();
    expect(screen.queryByText('Next')).toBeNull();
  }
);

it('停車駅を保留中はライブ表示にも発車時の次駅を渡し、復帰後は現在駅を更新する', () => {
  const { store, receive, nerima, result } = setup();
  renderHook(useUpdateLiveActivities, {
    wrapper: ({ children }) => <Provider store={store}>{children}</Provider>,
  });
  const departure = store.get(activeImuDepartureAtom);
  if (!departure) throw new Error('Missing departure');
  act(() => {
    store.set(applyImuArrivalWithReasonAtom, departure, 222);
  });
  expect(result.current).toBeUndefined();
  for (const update of [updateLiveActivity, updateLiveUpdate]) {
    expect(update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        approaching: false,
        stopped: false,
        nextStationNumber: 'T36',
        nextStationName: expect.stringMatching(/^(駅|Station)36$/),
        lineSymbol: 'T',
      })
    );
  }
  receive(Number(nerima.latitude), 12, Date.now() + 1000);
  expect(updateLiveActivity).toHaveBeenLastCalledWith(
    expect.objectContaining({
      stopped: true,
      stationNumber: 'T35',
      nextStationNumber: 'T34',
      isNextLastStop: true,
    })
  );
});

it('駅名を保留し、停車前の後着測位を無視して新しい測位で復帰する', () => {
  const { store, result, receive, nerima, kasugacho } = setup();
  const departure = store.get(activeImuDepartureAtom);
  if (!departure) throw new Error('Missing departure');
  const stopTime = Date.now();
  act(() => {
    expect(
      store.set(applyImuArrivalWithReasonAtom, departure, 222).holdReason
    ).toBe('ambiguous-stop');
  });
  expect(result.current).toBeUndefined();
  receive(Number(nerima.latitude), 12, stopTime - 1, 139, stopTime + 100);
  expect(store.get(stationAtom)).toBe(kasugacho);
  expect(result.current).toBeUndefined();
  receive(Number(nerima.latitude), 12, stopTime + 200);
  expect(store.get(stationAtom)).toBe(nerima);
  expect(result.current).toBeDefined();
});

it('停車後の新しい測位で発車駅を再確認した場合も駅名案内を再開する', () => {
  const { store, result, receive, kasugacho } = setup();
  const departure = store.get(activeImuDepartureAtom);
  if (!departure) throw new Error('Missing departure');
  act(() => {
    store.set(arrivedAtom, true);
    store.set(applyImuArrivalWithReasonAtom, departure, 222);
  });
  expect(result.current).toBeUndefined();
  receive(Number(kasugacho.latitude), 12, Date.now() + 1000);
  expect(store.get(ambiguousImuStopAtom)).toBe(false);
  expect(store.get(stationAtom)).toBe(kasugacho);
  expect(result.current).toBeDefined();
});

it('200m未満でも二つの停車駅を含む新しい測位では駅名を保留する', () => {
  const { store, result, receive } = setup({ missedLatitude: 35.0012 });
  const departure = store.get(activeImuDepartureAtom);
  if (!departure) throw new Error('Missing departure');
  act(() => {
    store.set(locationAtom, {
      timestamp: Date.now(),
      coords: { latitude: 35.0006, longitude: 139, accuracy: 120 },
    } as LocationObject);
    expect(
      store.set(applyImuArrivalWithReasonAtom, departure, 222).holdReason
    ).toBe('fresh-location');
  });
  expect(result.current).toBeUndefined();
  receive(35.0006, 120, Date.now() + 1000);
  expect(result.current).toBeUndefined();
  receive(35, 15, Date.now() + 1000);
  expect(store.get(ambiguousImuStopAtom)).toBe(false);
});

it('後続駅の到着見込み時刻から、単発の測位で接近案内を終える', () => {
  const {
    store,
    result,
    receive,
    departureTime,
    kasugacho,
    toshimaen,
    nerima,
    shinEgota,
  } = setup();
  receive(35.00168, 1414, departureTime + 100_001);
  expect(store.get(stationAtom)).toBe(kasugacho);
  receive(35.00168, 1414, departureTime + 219_999);
  expect(store.get(stationAtom)).toBe(kasugacho);
  receive(35.0032, 1414, departureTime + 220_000);
  expect(store.get(stationAtom)).toBe(kasugacho);
  receive(35.00168, 1850, departureTime + 221_000);
  expect(store.get(stationAtom)).toBe(kasugacho);
  expect(result.current).toBe(toshimaen);

  // Match the reported distances (187 m to Nerima, 519 m to Toshimaen).
  receive(35.00168, 1414, departureTime + 222_000);
  expect(store.get(stationAtom)).toBe(nerima);
  expect(store.get(stationForHeaderAtom)).toBe(nerima);
  expect(store.get(displayArrivedAtom)).toBe(true);
  expect(store.get(displayApproachingAtom)).toBe(false);
  expect(result.current).toBe(shinEgota);
});

it('練馬への復帰後は曖昧な測位を保留し、駅を区別できる測位から更新する', () => {
  const {
    store,
    result,
    receive,
    departureTime,
    nerima,
    toshimaen,
    shinEgota,
  } = setup();
  const recoveredAt = departureTime + 220_000;
  receive(35.00168, 1414, recoveredAt);
  const anchor = {
    stationId: nerima.id,
    kind: 'AT_STATION',
    observedAtMs: recoveredAt,
  };
  expect(store.get(etaAnchorAtom)).toEqual(anchor);

  receive(35.00635, 1414, recoveredAt + 31_000);
  act(() => jest.advanceTimersByTime(5_000));
  expect(store.get(stationAtom)).toBe(nerima);
  expect(store.get(stationForHeaderAtom)).toBe(nerima);
  expect(store.get(displayArrivedAtom)).toBe(true);
  expect(result.current).toBe(shinEgota);
  expect(store.get(etaAnchorAtom)).toEqual(anchor);

  receive(35.00635, 30, recoveredAt + 40_000);
  expect(store.get(stationAtom)).toBe(toshimaen);
  expect(store.get(stationForHeaderAtom)).toBe(toshimaen);
  expect(store.get(etaAnchorAtom)?.stationId).toBe(toshimaen.id);
});

it('駅間の粗い測位で到着圏を出ても、取りこぼした駅へ巻き戻さない', () => {
  const { store, receive, departureTime, nerima } = setup();
  receive(35.00168, 1414, departureTime + 220_000);
  receive(35.0031, 1414, departureTime + 250_000, 139.004);
  expect(store.get(displayArrivedAtom)).toBe(false);
  receive(35.00635, 1414, departureTime + 281_000);
  expect(store.get(stationAtom)).toBe(nerima);
});

it('復帰した駅から再発車して次駅に着いたら復帰元の記録を終了する', () => {
  const { store, receive, departureTime, nerima, shinEgota } = setup();
  receive(35.00168, 1414, departureTime + 220_000);
  expect(store.get(lastGpsRecoveryAtom)?.arrived).toBe(nerima);
  act(() => {
    expect(
      store.set(showImuDepartureAtom, {
        stations: store.get(stationsAtom),
        direction: 'OUTBOUND',
        bound: shinEgota,
        leg: {
          fromId: 35,
          toId: 34,
          etaSeconds: 180,
          distanceM: null,
          missingPairs: [],
        },
      })
    ).toBe(true);
  });
  receive(34.986, 30, departureTime + 400_000);
  expect(store.get(stationAtom)).toBe(shinEgota);
  expect(store.get(lastGpsRecoveryAtom)).toBeNull();
});

it('復帰後に3駅を含む測位でも、中心が前方の停車駅なら案内を進める', () => {
  const { store, receive, departureTime, nerima, shinEgota } = setup();
  receive(35.00168, 1414, departureTime + 220_000);
  expect(store.get(stationAtom)).toBe(nerima);
  receive(34.986, 2500, departureTime + 400_000);
  expect(store.get(stationAtom)).toBe(shinEgota);
  expect(store.get(etaAnchorAtom)?.stationId).toBe(shinEgota.id);
});

it('再発車しても保留した測位を再適用せず、新しい測位で次の駅へ進む', () => {
  const { store, receive, departureTime, nerima, shinEgota } = setup();
  receive(35.00168, 1414, departureTime + 220_000);
  receive(35.00635, 1414, departureTime + 251_000);
  expect(store.get(stationAtom)).toBe(nerima);
  act(() => {
    store.set(showImuDepartureAtom, {
      stations: store.get(stationsAtom),
      direction: 'OUTBOUND',
      bound: shinEgota,
      leg: {
        fromId: 35,
        toId: 34,
        etaSeconds: null,
        distanceM: null,
        missingPairs: [],
      },
    });
  });
  expect(store.get(stationAtom)).toBe(nerima);
  expect(store.get(activeImuDepartureAtom)?.target).toBe(shinEgota);
  expect(store.get(etaAnchorAtom)?.stationId).toBe(nerima.id);
  receive(35.00636, 1414, departureTime + 261_000);
  expect(store.get(activeImuDepartureAtom)?.target).toBe(shinEgota);
  expect(store.get(stationAtom)).toBe(nerima);
  // The next distinct fix can be timestamped earlier after a wall-clock correction.
  receive(34.986, 30, departureTime - 1_000_000);
  expect(store.get(stationAtom)).toBe(shinEgota);
});

it('2駅前が最寄りの測位と精度不明の後方測位を保留する', () => {
  const { store, receive, departureTime, nerima } = setup();
  receive(35.00168, 1414, departureTime + 220_000);
  for (const [latitude, accuracy, elapsed] of [
    [35.02, 2500, 251_000],
    [35.00635, null, 282_000],
  ] as const) {
    receive(latitude, accuracy, departureTime + elapsed);
    expect(store.get(stationAtom)).toBe(nerima);
    expect(store.get(stationForHeaderAtom)).toBe(nerima);
    expect(store.get(etaAnchorAtom)?.stationId).toBe(nerima.id);
  }
});

it('駅間が短い区間では200 m未満でも両駅を含む測位を保留する', () => {
  const { store, receive, departureTime, nerima, toshimaen } = setup({
    missedLatitude: 35.0026,
  });
  receive(34.9985, 500, departureTime + 220_000);
  expect(store.get(stationAtom)).toBe(nerima);
  receive(35.0017, 199, departureTime + 251_000);
  expect(store.get(stationAtom)).toBe(nerima);
  receive(35.0026, 30, departureTime + 282_000);
  expect(store.get(stationAtom)).toBe(toshimaen);
});

it('乗換先ホームでの測位は、徒歩乗換を含む到着予定時刻から案内に使う', () => {
  const { store, receive, departureTime, kasugacho, junctionExit } = setup({
    transferWalk: true,
  });
  receive(34.997, 1100, departureTime + 399_999);
  expect(store.get(stationAtom)).toBe(kasugacho);
  expect(store.get(displayApproachingAtom)).toBe(true);
  expect(store.get(stationForHeaderAtom)).not.toBe(junctionExit);
  receive(34.997, 1100, departureTime + 400_000);
  expect(store.get(stationAtom)).toBe(junctionExit);
  expect(store.get(stationForHeaderAtom)).toBe(junctionExit);
  expect(store.get(etaAnchorAtom)?.stationId).toBe(junctionExit.id);
});

it('同一接続駅の路線別IDに切り替わっても後方への巻き戻しを防ぐ', () => {
  const { store, receive, departureTime, nerima, junctionExit } = setup({
    junction: true,
  });
  receive(35.00168, 1414, departureTime + 220_000);
  expect(store.get(stationAtom)).toBe(nerima);
  receive(34.9999, 30, departureTime + 251_000);
  expect(store.get(stationAtom)).toBe(junctionExit);
  receive(35.00635, 1414, departureTime + 282_000);
  expect(store.get(stationForHeaderAtom)).toBe(junctionExit);
  expect(store.get(etaAnchorAtom)?.stationId).toBe(junctionExit.id);
});

it.each([
  ['2026-12-03T09:00:00Z', StopCondition.Holiday, false],
  ['2026-12-06T09:00:00Z', StopCondition.Holiday, true],
  ['2026-12-06T09:00:00Z', StopCondition.Weekday, false],
] as const)(
  '乗車日の停車条件に従って復帰する (%s, %s)',
  (date, stopCondition, stopsToday) => {
    jest.setSystemTime(new Date(date));
    const { store, receive, departureTime, nerima, kasugacho } = setup({
      stopCondition,
    });
    receive(35.00168, 1414, departureTime + 220_000);
    expect(store.get(stationAtom)).toBe(stopsToday ? nerima : kasugacho);
    expect(store.get(displayApproachingAtom)).toBe(!stopsToday);
  }
);

it.each([
  ['2026-12-03T09:00:00Z', true],
  ['2026-12-06T09:00:00Z', false],
] as const)(
  '途中の休日停車駅を実際に通過する日だけ後続駅に復帰する (%s)',
  (date, canRecover) => {
    jest.setSystemTime(new Date(date));
    const { store, receive, departureTime, nerima, kasugacho } = setup({
      viaHolidayStop: true,
    });
    receive(35.00168, 1414, departureTime + 220_000);
    expect(store.get(stationAtom)).toBe(canRecover ? nerima : kasugacho);
  }
);

it('日をまたいで届いた休日の測位で当日の途中停車駅を飛ばさない', () => {
  jest.setSystemTime(new Date('2026-12-06T23:59:00Z'));
  const { store, receive, departureTime, kasugacho } = setup({
    viaHolidayStop: true,
  });
  receive(
    35.00168,
    1414,
    departureTime + 220_000,
    139,
    Date.parse('2026-12-07T00:00:10Z')
  );
  expect(store.get(stationAtom)).toBe(kasugacho);
});

it('離れた別ホームの過去の訪問は、練馬の到着圏にいる測位を保留しない', () => {
  const { store, receive, departureTime, nerima } = setup({
    priorNerimaPlatform: true,
  });
  receive(35.00168, 1414, departureTime + 220000);
  expect(store.get(lastGpsRecoveryAtom)?.arrived).toBe(nerima);
  receive(35.00635, 1414, departureTime + 251000);
  expect(store.get(stationAtom)).toBe(nerima);
});

it('休日に観測した休日停車駅は翌日の配信でも到着・表示・ETAの観測を記録する', () => {
  jest.setSystemTime(new Date('2026-12-07T00:00:59Z'));
  const { store, receive, departureTime, nerima } = setup({
    stopCondition: StopCondition.Holiday,
  });
  receive(
    35.00168,
    1414,
    departureTime + 220000,
    139,
    Date.parse('2026-12-07T00:00:05Z')
  );
  expect(store.get(lastGpsRecoveryAtom)?.arrived).toBe(nerima);
  expect(store.get(stationForHeaderAtom)).toBe(nerima);
  expect(store.get(headerStateAtom)).toMatch(/^CURRENT/);
  expect(store.get(etaAnchorAtom)?.stationId).toBe(nerima.id);
});

it('環状線の継ぎ目でETAの測位フィルターを通って次駅に進む', () => {
  const enabled = jest
    .spyOn(remoteConfig, 'isEtaAssistEnabled')
    .mockReturnValue(true);
  try {
    const { store, receive, departureTime, nerima, shinEgota } = setup({
      loop: true,
      sharedStore: true,
    });
    receive(35.00168, 1414, departureTime + 220000);
    expect(store.get(lastGpsRecoveryAtom)?.arrived).toBe(nerima);
    act(() => {
      expect(
        setLocation({
          timestamp: departureTime + 400000,
          coords: { latitude: 34.986, longitude: 139, accuracy: 30, speed: -1 },
        } as LocationObject)
      ).toBe('accepted');
    });
    expect(store.get(stationAtom)).toBe(shinEgota);
  } finally {
    enabled.mockRestore();
  }
});

it('環状線の時刻表末尾で復帰した後は先頭の次駅へ進む', () => {
  const { store, result, receive, departureTime, nerima, shinEgota } = setup({
    loop: true,
  });
  receive(35.00168, 1414, departureTime + 220_000);
  expect(store.get(stationAtom)).toBe(nerima);
  expect(result.current).toBe(shinEgota);
  receive(34.986, 1800, departureTime + 400_000);
  expect(store.get(stationAtom)).toBe(shinEgota);
});

it('同じ駅IDの別の訪問が休日停車でも手前の毎日停車する駅を飛ばさない', () => {
  jest.setSystemTime(new Date('2026-12-03T09:00:00Z'));
  const { store, receive, departureTime, kasugacho } = setup({
    repeatedStop: true,
  });
  receive(35.00168, 1414, departureTime + 220_000);
  expect(store.get(stationAtom)).toBe(kasugacho);
});

it.each([false, true])(
  '平日の通過と同じ駅での帰路の停車を区別する（接続駅重複 %s）',
  (duplicateTransfer) => {
    jest.setSystemTime(new Date('2026-12-03T09:00:00Z'));
    const { store, receive, departureTime, nerima } = setup({
      repeatedStop: true,
      returnServed: true,
      duplicateTransfer,
    });
    receive(35.00168, 1414, departureTime + 220_000);
    expect(store.get(stationAtom)).toBe(nerima);
  }
);

it('復帰後に通過駅まで進んでもヘッダーを取りこぼした駅へ戻さない', () => {
  const { store, receive, departureTime, nerima } = setup({ viaPass: true });
  receive(35.00168, 1200, departureTime + 220_000);
  expect(store.get(stationAtom)).toBe(nerima);
  receive(34.989, 30, departureTime + 300_000);
  expect(store.get(stationAtom)?.id).toBe(38);
  receive(35.00635, 1414, departureTime + 340_000);
  expect(store.get(stationAtom)?.id).toBe(38);
  expect(store.get(stationForHeaderAtom)).toBe(nerima);
  const anchor = store.get(etaAnchorAtom);
  receive(35, 1414, departureTime + 360_000);
  expect(store.get(stationAtom)?.id).toBe(38);
  expect(store.get(etaAnchorAtom)).toEqual(anchor);
  receive(35, 30, departureTime + 380_000);
  expect(store.get(stationAtom)).toBe(nerima);
});

it('環状線で後ろの駅を示す測位を保留した間も、接近表示に前方の駅を出す', () => {
  const { store, receive, result, departureTime, nerima, shinEgota } = setup({
    loop: true,
  });
  receive(35.00168, 1414, departureTime + 220_000);
  receive(34.9815, 100, departureTime + 251_000);
  expect(store.get(displayApproachingAtom)).toBe(true);
  expect(result.current).toBe(shinEgota);
  receive(35.00635, 1414, departureTime + 300_000);
  expect(store.get(stationAtom)).toBe(nerima);
  expect(result.current).toBe(shinEgota);
});

it('接続駅の同一座標に通過扱いの駅IDがあっても停車する駅IDで到着する', () => {
  const { store, receive, departureTime, nerima } = setup({
    junctionPass: true,
  });
  receive(35.00168, 1414, departureTime + 220_000);
  expect(store.get(stationAtom)).toBe(nerima);
  expect(store.get(stationForHeaderAtom)).toBe(nerima);
  expect(store.get(etaAnchorAtom)?.stationId).toBe(nerima.id);
  expect(store.get(headerStateAtom)).toMatch(/^CURRENT/);
  act(() => jest.advanceTimersByTime(5_000));
  expect(store.get(headerStateAtom)).toMatch(/^CURRENT/);
});

it.each([true, false])(
  '後続ホームの路線別IDを特定できれば、手前の別ホームの駅グループ一致で保留しない（時刻表ID共通 %s）',
  (sharedTimetableId) => {
    const { store, receive, departureTime, nerima, shinEgota } = setup({
      priorPlatform: true,
      sharedTimetableId,
    });
    receive(35.00168, 1414, departureTime + 220_000);
    expect(store.get(stationAtom)).toBe(nerima);
    receive(34.986, 1800, departureTime + 400_000);
    expect(store.get(stationAtom)).toBe(shinEgota);
  }
);

it('時刻表にない前方の通過駅を、後方の駅への巻き戻りに数えない', () => {
  const { store, receive, departureTime, nerima } = setup({
    viaPass: true,
    passInTimetable: false,
  });
  receive(35.00168, 1200, departureTime + 220_000);
  expect(store.get(stationAtom)).toBe(nerima);
  receive(34.989, 1300, departureTime + 300_000);
  expect(store.get(stationAtom)?.id).toBe(38);
  receive(35, 1414, departureTime + 310_000);
  expect(store.get(stationAtom)?.id).toBe(38);
});

it('日曜に通過した平日停車駅の測位が月曜に届いても巻き戻りを防ぐ', () => {
  jest.setSystemTime(new Date('2026-12-07T00:00:00Z'));
  const { store, receive, departureTime, nerima } = setup({
    viaPass: true,
    passCondition: StopCondition.Weekday,
  });
  receive(35.00168, 1200, departureTime + 220_000);
  expect(store.get(stationAtom)).toBe(nerima);
  receive(34.989, 30, departureTime + 299_000, 139, departureTime + 301_000);
  expect(store.get(stationAtom)?.id).toBe(38);
  receive(35, 1414, departureTime + 309_000);
  expect(store.get(stationAtom)?.id).toBe(38);
});

it('接続駅の入線側の到着時刻を使い、停車する出発側ホームへ復帰する', () => {
  const { store, receive, departureTime, junctionExit } = setup({
    junctionPass: true,
    junctionArrivalOnIncoming: true,
  });
  receive(35.00168, 1414, departureTime + 220_000);
  expect(store.get(stationAtom)).toBe(junctionExit);
});
it.each([30, 1414])(
  '休日停車駅で日をまたいでも到着表示を維持する（精度 %s m）',
  (accuracy) => {
    jest.setSystemTime(new Date('2026-12-07T00:00:59Z'));
    const { store, receive, departureTime, nerima, junctionExit } = setup({
      junction: true,
      stopCondition: StopCondition.Holiday,
    });
    const monday = Date.parse('2026-12-07T00:00:05Z');
    receive(35.00168, accuracy, departureTime + 220_000, 139, monday);
    expect(store.get(stationAtom)).toBe(nerima);
    expect(store.get(etaAnchorAtom)?.stationId).toBe(nerima.id);
    expect(store.get(headerStateAtom)).toMatch(/^CURRENT/);
    receive(34.9999, 30, departureTime + 251_000, 139, monday + 2_000);
    expect(store.get(stationAtom)).toBe(junctionExit);
    receive(34.9999, 30, monday + 30_000);
    act(() => jest.advanceTimersByTime(10_000));
    expect(store.get(displayArrivedAtom)).toBe(true);
    expect(store.get(headerStateAtom)).toMatch(/^CURRENT/);
  }
);

it('接続駅のホームが同じ座標でも、時刻表が停車を指定した駅IDで案内する', () => {
  const { store, receive, nerima, departureTime } = setup({
    junction: true,
    timetablePassAtExit: true,
  });
  receive(35.00168, 1414, departureTime + 220_000);
  expect(store.get(stationAtom)).toBe(nerima);
  expect(store.get(stationForHeaderAtom)).toBe(nerima);
  receive(35, 30, departureTime + 250_000);
  expect(store.get(etaAnchorAtom)?.stationId).toBe(nerima.id);
  expect(store.get(headerStateAtom)).toMatch(/^CURRENT/);
});

it('日曜深夜に到着予定の豊島園の停車時間を含めて、翌日の練馬到着を判定する', () => {
  jest.setSystemTime(new Date('2026-12-06T23:57:00Z'));
  const { store, receive, departureTime, kasugacho, nerima } = setup({
    missedHolidayStop: true,
    departureAgeMs: 0,
  });
  // Departure 23:57; target arrival 23:58:40; following arrival 00:00:40.
  receive(35.00168, 1414, departureTime + 219_999);
  expect(store.get(stationAtom)).toBe(kasugacho);
  receive(35.00168, 1414, departureTime + 220_000);
  expect(store.get(stationAtom)).toBe(nerima);
});

it('日曜の接近測位が月曜に届いても案内と読み上げの状態はARRIVINGになる', () => {
  jest.setSystemTime(new Date('2026-12-07T00:00:05Z'));
  const store = createStore();
  const stations = [1, 2, 3].map((id) =>
    createStation(id, {
      latitude: 35 + 0.01 * id,
      longitude: 139,
      stopCondition: id === 2 ? StopCondition.Holiday : StopCondition.All,
    })
  );
  store.set(stationsAtom, stations);
  store.set(stationAtom, stations[0]);
  store.set(selectedBoundAtom, stations[2]);
  store.set(selectedDirectionAtom, 'INBOUND');
  store.set(approachingAtom, true);
  store.set(arrivedAtom, false);
  store.set(locationAtom, {
    timestamp: Date.parse('2026-12-06T23:59:55Z'),
    coords: { latitude: 35.018, longitude: 139, accuracy: 30 },
  } as LocationObject);
  const { result } = renderHook(
    () => [useDisplayNextStation()?.id, useStoppingState()],
    { wrapper: ({ children }) => <Provider store={store}>{children}</Provider> }
  );
  expect(result.current).toEqual([2, 'ARRIVING']);
});

it('後続駅の到着時刻だけが再取得で変わった場合も、新しい時刻まで復帰を待つ', () => {
  const { store, receive, departureTime, kasugacho, nerima } = setup();
  const departure = store.get(activeImuDepartureAtom);
  if (!departure?.etaRoute) throw new Error('Expected an active timetable');
  const { stops: originalStops, targetIndex } = departure.etaRoute;
  const stops = originalStops.map((s) =>
    s.stationId === nerima.id
      ? {
          ...s,
          cumulativeMinutes: 280 / 60,
          departureCumulativeMinutes: 280 / 60,
        }
      : s
  );
  act(() => {
    expect(
      store.set(showImuDepartureAtom, {
        ...departure,
        etaRoute: {
          stops,
          targetIndex,
          service: getTimetableService(stops, departure.stations, false),
        },
      })
    ).toBe(true);
  });
  receive(35.00168, 1414, departureTime + 230_000);
  expect(store.get(stationAtom)).toBe(kasugacho);
  receive(35.00168, 1414, departureTime + 280_000);
  expect(store.get(stationAtom)).toBe(nerima);
});

it('復帰した次の停車が折返しなら、到着可能な時刻から戻り方向の測位を受理する', () => {
  const { store, receive, departureTime, toshimaen, nerima } = setup({
    returnToMissedStop: true,
  });
  receive(35.00168, 1414, departureTime + 220_000);
  expect(store.get(stationAtom)).toBe(nerima);
  receive(35.00635, 800, departureTime + 359_999);
  expect(store.get(stationAtom)).toBe(nerima);
  receive(35.00635, 800, departureTime + 360_001);
  expect(store.get(stationAtom)).toBe(toshimaen);
});

it('折返し前に同じホームを一度通過しても再停車の予定時刻から到着を記録する', () => {
  const { store, receive, departureTime, nerima, toshimaen } = setup({
    returnToMissedStop: true,
    passBeforeReturn: true,
    viaPass: true,
  });
  receive(35.00168, 1200, departureTime + 220_000);
  expect(store.get(stationAtom)).toBe(nerima);
  receive(34.989, 30, departureTime + 300_000);
  expect(store.get(stationAtom)?.id).toBe(38);
  receive(35.00635, 2000, departureTime + 359_999);
  expect(store.get(stationAtom)?.id).toBe(38);
  receive(35.00635, 2000, departureTime + 360_001);
  expect(store.get(stationAtom)).toBe(toshimaen);
  expect(store.get(etaAnchorAtom)?.stationId).toBe(toshimaen.id);
});

it('次の停車駅も含む測位点が先の駅へ飛んでも、接近先と現在駅を進めない', () => {
  const route = ['練馬', '豊島園', '練馬春日町', '光が丘'].map((name, i) =>
    createStation(i + 1, {
      name,
      latitude: [30, 30.00625, 30.018, 30.03][i],
      longitude: 10,
      line: { transportType: TransportType.Rail },
    })
  );
  const store = createStore();
  const [origin, target, following, bound] = route;
  store.set(stationsAtom, route);
  store.set(stationAtom, origin);
  store.set(selectedBoundAtom, bound);
  store.set(selectedDirectionAtom, 'INBOUND');
  const { result } = renderHook(
    () => {
      useRefreshStation();
      return useDisplayNextStation();
    },
    {
      wrapper: ({ children }) => <Provider store={store}>{children}</Provider>,
    }
  );
  const receive = (latitude: number, accuracy: number) =>
    act(() => {
      jest.advanceTimersByTime(10000);
      store.set(locationAtom, {
        timestamp: Date.now(),
        coords: { latitude, longitude: 10, accuracy, speed: -1 },
      } as LocationObject);
    });
  receive(30, 30);
  receive(30.0151, 2000);
  expect(store.get(stationAtom)).toBe(origin);
  expect(result.current?.id).toBe(target.id);
  expect(store.get(displayApproachingAtom)).toBe(false);
  receive(Number(following.latitude), 25);
  expect(store.get(stationAtom)).toBe(following);
});
