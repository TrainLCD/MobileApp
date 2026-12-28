import { act, renderHook } from '@testing-library/react-native';
import { createStore, Provider } from 'jotai';
import { TransportType } from '~/@types/graphql';
import { selectedLineAtom } from '~/store/atoms/line';
import { locationAtom } from '~/store/atoms/location';
import {
  arrivedAtom,
  confirmedApproachingStationAtom,
  selectedBoundAtom,
  selectedDirectionAtom,
  stationAtom,
  stationsAtom,
} from '~/store/atoms/station';
import { createStation, createStationNumber } from '~/utils/test/factories';
import { toLocation } from '~/utils/test/gpxTrack';
import { useNumbering } from './useNumbering';
import { useRefreshStation } from './useRefreshStation';

// 系統165の錦糸町〜押上〜曳舟の順序を保ち、測位には合成座標を使う。
const metro = { id: 28008, transportType: TransportType.Rail };
const tobu = { id: 21002, transportType: TransportType.Rail };
const junction = { groupId: 2100203, latitude: 0.04, longitude: 0 };
const stations = [
  createStation(2800812, { latitude: 0.02, longitude: 0, line: metro }),
  createStation(2800813, {
    ...junction,
    line: metro,
    stationNumbers: [createStationNumber('Z', 'Z-14')],
  }),
  createStation(2100203, {
    ...junction,
    line: tobu,
    stationNumbers: [createStationNumber('TS', 'TS-03')],
  }),
  createStation(2100204, { latitude: 0.06, longitude: 0, line: tobu }),
];

afterEach(() => {
  jest.useRealTimers();
  jest.clearAllMocks();
});

it.each([
  ['OUTBOUND', 'TS-03', 'Z-14'],
  ['INBOUND', 'Z-14', 'TS-03'],
] as const)(
  '%s で押上に接近中は %s、到着後は %s を案内する',
  async (direction, incoming, outgoing) => {
    jest.useFakeTimers();
    const store = createStore();
    const [origin, entry, , bound] =
      direction === 'INBOUND' ? stations : [...stations].reverse();
    store.set(stationsAtom, stations);
    store.set(stationAtom, origin);
    store.set(selectedDirectionAtom, direction);
    store.set(selectedBoundAtom, bound);
    store.set(selectedLineAtom, origin.line ?? null);

    const fix = async (remaining: number, speed: number) => {
      await act(async () => {
        jest.advanceTimersByTime(10000);
        const lat =
          junction.latitude +
          (direction === 'INBOUND' ? -remaining : remaining);
        const location = toLocation({ lat, lon: 0, t: Date.now() }, 20);
        location.coords.speed = speed;
        store.set(locationAtom, location);
      });
    };
    await fix(0.02, 0);
    const { result } = renderHook(
      () => {
        useRefreshStation();
        return useNumbering()[0]?.stationNumber;
      },
      {
        wrapper: ({ children }) => (
          <Provider store={store}>{children}</Provider>
        ),
      }
    );
    await fix(0.02, 0);
    await fix(0.012, 14);
    await fix(0.011, 14);
    expect(store.get(confirmedApproachingStationAtom)).toBeNull();
    expect(result.current).toBe(incoming);
    await fix(0.004, 10);
    await fix(0.00015, 5.7);
    expect(result.current).toBe(incoming);
    expect(store.get(confirmedApproachingStationAtom)?.id).toBe(entry.id);
    await fix(0, 0);
    expect(store.get(arrivedAtom)).toBe(true);
    expect(result.current).toBe(outgoing);
  }
);
