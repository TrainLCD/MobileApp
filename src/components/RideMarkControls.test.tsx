import { act, fireEvent, render } from '@testing-library/react-native';
import { createStore, Provider } from 'jotai';
import {
  lastActualLabelAtom,
  observationStationAtom,
  pendingCancellationsAtom,
} from '~/store/atoms/observationStation';
import { selectedBoundAtom, stationsAtom } from '~/store/atoms/station';
import tuningState from '~/store/atoms/tuning';
import { observeRide } from '~/utils/rideObservation';
import { createStation } from '~/utils/test/factories';
import { RideMarkControls } from './RideMarkControls';

jest.mock('~/utils/telemetryConfig', () => ({
  isTelemetryEnabledByBuild: true,
}));
jest.mock('~/utils/rideObservation', () => ({ observeRide: jest.fn() }));
jest.mock('~/translation', () => ({
  isJapanese: false,
  translate: (key: string) => key,
}));
jest.mock('./Button', () => require('react-native').TouchableOpacity);
test('marks both independent clock readings while guidance is open, and drops stale route selections', () => {
  const store = createStore();
  const station = createStation(9);
  const stations = [station];
  store.set(tuningState, (old) => ({ ...old, telemetryEnabled: true }));
  store.set(stationsAtom, stations);
  store.set(selectedBoundAtom, station);
  const selected = {
    station,
    stations,
    bound: station,
    direction: null,
    arrivalMarked: false,
  };
  store.set(observationStationAtom, selected);
  const ui = render(
    <Provider store={store}>
      <RideMarkControls />
    </Provider>
  );
  const taps = () =>
    ui.UNSAFE_getAllByType(require('react-native').TouchableOpacity);
  const clock = jest.spyOn(Date, 'now');
  try {
    clock.mockReturnValue(1000);
    fireEvent.press(taps()[0]);
    fireEvent.press(taps()[0]);
    clock.mockReturnValue(4500);
    fireEvent.press(taps()[1]);
    expect(
      jest
        .mocked(observeRide)
        .mock.calls.map(([, kind, at, p]) => [kind, at, p.stationId])
    ).toEqual([
      ['actual_arrival', 1000, 9],
      ['actual_departure', 4500, 9],
    ]);
    expect(store.get(observationStationAtom)).toBeNull();
    act(() => store.set(observationStationAtom, selected));
    act(() => store.set(stationsAtom, []));
    expect(store.get(observationStationAtom)).toBeNull();
  } finally {
    clock.mockRestore();
  }
});

test('undo after closing the station panel cancels only the last input once', async () => {
  jest.mocked(observeRide).mockResolvedValueOnce(true);
  const store = createStore();
  store.set(tuningState, (old) => ({ ...old, telemetryEnabled: true }));
  const cancelLocal = jest.fn();
  store.set(lastActualLabelAtom, {
    labelId: 'label/135-2',
    visitId: '1',
    stationId: 7,
    kind: 'actual_departure',
    linked: true,
    cancelLocal,
  });
  const ui = render(
    <Provider store={store}>
      <RideMarkControls />
    </Provider>
  );
  await act(async () => {
    fireEvent.press(
      ui.UNSAFE_getByType(require('react-native').TouchableOpacity)
    );
  });
  expect(cancelLocal).toHaveBeenCalledTimes(1);
  expect(observeRide).toHaveBeenLastCalledWith(
    store,
    'cancel_actual',
    expect.any(Number),
    { targetLabelId: 'label/135-2' }
  );
  expect(store.get(lastActualLabelAtom)).toBeNull();
});

test('a failed cancellation can be retried after a new departure is recorded', async () => {
  const store = createStore();
  store.set(tuningState, (old) => ({ ...old, telemetryEnabled: true }));
  const arrival = {
    labelId: 'label/123-1',
    visitId: 'first',
    stationId: 1,
    kind: 'actual_arrival' as const,
    linked: true,
  };
  const departure = {
    ...arrival,
    kind: 'actual_departure' as const,
    labelId: 'label/456-2',
  };
  store.set(lastActualLabelAtom, arrival);
  jest
    .mocked(observeRide)
    .mockResolvedValueOnce(false)
    .mockResolvedValueOnce(true);
  const ui = render(
    <Provider store={store}>
      <RideMarkControls />
    </Provider>
  );
  const buttons = () =>
    ui.UNSAFE_getAllByType(require('react-native').TouchableOpacity);
  await act(async () => {
    fireEvent.press(buttons()[0]);
  });
  expect(store.get(pendingCancellationsAtom)).toEqual([arrival.labelId]);
  act(() => store.set(lastActualLabelAtom, departure));
  await act(async () => {
    fireEvent.press(buttons()[1]);
  });
  expect(observeRide).toHaveBeenLastCalledWith(
    store,
    'cancel_actual',
    expect.any(Number),
    { targetLabelId: arrival.labelId }
  );
  expect(store.get(lastActualLabelAtom)).toBe(departure);
  expect(store.get(pendingCancellationsAtom)).toEqual([]);
});
