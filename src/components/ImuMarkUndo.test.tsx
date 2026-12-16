import { act, fireEvent, render } from '@testing-library/react-native';
import { createStore, Provider } from 'jotai';
import {
  lastActualLabelAtom,
  pendingCancellationsAtom,
} from '~/store/atoms/actualLabel';
import tuningState from '~/store/atoms/tuning';
import { observeRide } from '~/utils/rideObservation';
import { ImuMarkUndo } from './ImuMarkUndo';

jest.mock('~/utils/telemetryConfig', () => ({
  isTelemetryEnabledByBuild: true,
}));
jest.mock('~/utils/rideObservation', () => ({ observeRide: jest.fn() }));
jest.mock('~/translation', () => ({
  isJapanese: false,
  translate: (key: string) => key,
}));
jest.mock('./Button', () => require('react-native').TouchableOpacity);
afterEach(() => jest.clearAllMocks());
test('recorder undo cancels only the last input once', async () => {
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
      <ImuMarkUndo />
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
      <ImuMarkUndo />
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
