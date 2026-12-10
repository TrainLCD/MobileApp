import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import {
  act,
  fireEvent,
  render,
  renderHook,
} from '@testing-library/react-native';
import { createStore, Provider } from 'jotai';
import { AppState } from 'react-native';
import { LineType, TransportType } from '~/@types/graphql';
import { EnabledImuArrival } from '~/components/DevImuArrival';
import { ImuShadowPanel } from '~/components/ImuShadowPanel';
import { useManualCurrentStation } from '~/hooks/useManualCurrentStation';
import { BarometerWindow } from '~/lib/barometerWindow';
import { ImuStopTrial } from '~/lib/imuStopTrial';
import {
  barometerObservationAtom,
  barometerWindowAtom,
  imuMagneticGuidanceAtom,
  imuRecordingActiveAtom,
  imuShadowEnabledAtom,
  recordedRidePhaseAtom,
} from '~/store/atoms/imuShadow';
import { selectedLineAtom } from '~/store/atoms/line';
import { locationAtom } from '~/store/atoms/location';
import { stationForHeaderAtom } from '~/store/atoms/navigation';
import {
  displayArrivedAtom,
  selectedBoundAtom,
  selectedDirectionAtom,
  stationAtom,
  stationsAtom,
} from '~/store/atoms/station';
import { setI18nConfig } from '~/translation';
import * as appVariant from '~/utils/isDevApp';
import { createLine, createStation } from '~/utils/test/factories';
import { HeaderCycle } from '../../scripts/imu-replay-header';
import { scoreStops } from './score-subway-stops.cjs';

let mockRoute;
let mockStoredOrder;
const mockFields = new Set();
const mockMotion = new Set();
jest.mock('@react-navigation/native', () => ({ useIsFocused: () => true }));
jest.mock('~/hooks/useEstimateArrivalTimesRoute', () => ({
  useEstimateArrivalTimesRoute: () => ({
    route: mockRoute,
    travelsInStoredOrder: mockStoredOrder,
  }),
}));
jest.mock('~/lib/imuShadowSensor', () => ({
  ...jest.requireActual('~/lib/imuShadowSensor'),
  subscribeImuTrialField: async (receive) => {
    mockFields.add(receive);
    return {
      remove: () => {
        mockFields.delete(receive);
      },
    };
  },
  loadImuShadowSensor: async () => ({
    requestPermissionsAsync: async () => ({ granted: true }),
    getPermissionsAsync: async () => ({ granted: true }),
    isAvailableAsync: async () => true,
    setUpdateInterval: () => {},
    addListener: (fn) => {
      mockMotion.add(fn);
      return { remove: () => mockMotion.delete(fn) };
    },
  }),
}));
jest.mock('~/utils/rideObservation', () => ({ observeRide: () => {} }));
jest.mock('~/utils/exportImuShadow', () => ({ exportImuShadow: jest.fn() }));
jest.mock('expo-battery', () => ({
  getBatteryLevelAsync: async () => 1,
  getBatteryStateAsync: async () => 1,
}));
jest.mock('~/components/Typography', () => ({
  __esModule: true,
  default: jest.requireActual('react-native').Text,
}));

it('replays a ride through the recording panel and station guidance', async () => {
  const ride = JSON.parse(gunzipSync(readFileSync(globalThis.SUBWAY_RIDE)));
  const store = createStore();
  const stations = ride.stations.map((s) =>
    createStation(s.id, {
      ...s,
      line: {
        ...s.line,
        lineType: LineType.Subway,
        transportType: TransportType.Rail,
      },
    })
  );
  const station = (id) => {
    const found = stations.find((s) => s.id === id);
    if (!found) throw Error('Unknown station ' + id);
    return found;
  };
  mockRoute = { stops: ride.route };
  mockStoredOrder = ride.direction === 'INBOUND';
  jest.useFakeTimers();
  const previousState = AppState.currentState;
  AppState.currentState = 'active';
  jest.replaceProperty(appVariant, 'isCanaryApp', true);
  const epoch = 60000;
  jest.setSystemTime(epoch);
  setI18nConfig();
  store.set(stationsAtom, stations);
  store.set(selectedDirectionAtom, ride.direction);
  store.set(selectedBoundAtom, station(ride.bound));
  store.set(stationAtom, station(ride.origin));
  store.set(selectedLineAtom, createLine(ride.lineId));
  store.set(imuShadowEnabledAtom, true);
  store.set(imuMagneticGuidanceAtom, true);
  store.set(barometerObservationAtom, true);
  const pressure = new BarometerWindow();
  store.set(barometerWindowAtom, pressure);
  const wrapper = ({ children }) => (
    <Provider store={store}>{children}</Provider>
  );
  const controls = renderHook(useManualCurrentStation, { wrapper });
  const headers = [];
  const onCurrent = (station) => {
    const stationId = station?.id ?? null;
    if (!headers.length || headers.at(-1).stationId !== stationId)
      headers.push({ atMs: Date.now() - epoch, stationId });
  };
  const screen = render(
    <>
      <HeaderCycle onCurrent={onCurrent} />
      <ImuShadowPanel />
      <EnabledImuArrival />
    </>,
    { wrapper }
  );
  const phases = [];
  const changes = [
    {
      ms: 0,
      station: ride.origin,
      arrived: store.get(displayArrivedAtom),
      cause: 'initial',
    },
  ];

  const current = () => ({
    station: store.get(stationAtom)?.id,
    header: store.get(stationForHeaderAtom)?.id,
    arrived: store.get(displayArrivedAtom),
  });
  const unsub = store.sub(recordedRidePhaseAtom, () => {
    const phase = store.get(recordedRidePhaseAtom)?.phase;
    if (phase && phases.at(-1)?.phase !== phase)
      phases.push({ ms: Date.now() - epoch, phase });
  });
  try {
    await act(async () => fireEvent.press(screen.getByText('Record IMU')));
    expect(store.get(imuRecordingActiveAtom)).toBe(true);
    expect(mockMotion.size).toBeGreaterThan(0);
    const counts = { motion: 0, field: 0, pressure: 0, fix: 0, correction: 0 };
    const step = jest.spyOn(ImuStopTrial.prototype, 'step');
    const field = jest.spyOn(ImuStopTrial.prototype, 'addField');
    const timeline = ride.events;
    let last = 0;
    for (const [ms, kind, ...v] of timeline) {
      act(() => jest.advanceTimersByTime(ms - last));
      last = ms;
      counts[kind]++;
      act(() => {
        switch (kind) {
          case 'motion':
            if (!mockMotion.size) throw Error('Missing motion subscription');
            for (const receive of mockMotion) receive(v[0]);
            break;
          case 'field':
            if (!mockFields.size) throw Error('Missing field subscription');
            for (const receive of mockFields)
              receive(v[0] * 1000, Math.hypot(...v.slice(1)));
            break;
          case 'pressure':
            pressure.add(v[0] * 1000, v[1]);
            break;
          case 'fix':
            store.set(locationAtom, { timestamp: Date.now(), coords: v[0] });
            break;
          case 'correction':
            controls.result.current.selectStation(station(v[0]));
            break;
          default:
            throw Error('Unknown event ' + kind);
        }
      });
      const state = current();
      if (
        !changes.length ||
        Object.keys(state).some((k) => changes.at(-1)[k] !== state[k])
      )
        changes.push({ ms, ...state, cause: kind });
    }
    expect(phases.length).toBeGreaterThan(0);
    const classification = {
      motionSteps: step.mock.calls.length,
      fieldSamples: field.mock.calls.length,
      decisions: step.mock.results.filter((r) => r.value != null).length,
    };
    expect(classification.motionSteps).toBe(counts.motion);
    expect(classification.fieldSamples).toBe(counts.field);
    const scores = scoreStops(ride, changes, headers);
    const comparisons = ride.labels.map(([ms, kind, id]) => {
      const last = ride.displays.filter((d) => d[0] <= ms).at(-1);
      return {
        ms,
        kind,
        id,
        observed: last?.[1] === 'display' ? last.slice(2) : null,
      };
    });
    process.stdout.write(
      JSON.stringify({
        counts,
        classification,
        phases,
        changes,
        headers,
        scores,
        comparisons,
        displayBreaks: ride.displays
          .filter((d) => d[1] === 'display_end')
          .map((d) => d[0]),
      }) + '\n'
    );
    const evaluated = scores.flatMap((s) => s.results);
    expect(evaluated.length).toBeGreaterThan(0);
    if (globalThis.SUBWAY_STRICT)
      expect(evaluated.every((s) => s.pass)).toBe(true);
  } finally {
    unsub();
    screen.unmount();
    controls.unmount();
    jest.restoreAllMocks();
    jest.useRealTimers();
    AppState.currentState = previousState;
  }
}, 120000);
