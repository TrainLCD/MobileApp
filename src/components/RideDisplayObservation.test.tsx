import { act, render } from '@testing-library/react-native';
import { createStore, Provider } from 'jotai';
import { createMockHeaderProps } from '~/__fixtures__/headerProps';
import {
  changedGuidance,
  received,
  trackWindow,
  withReceipt,
} from '~/lib/rideGuidance/timing';
import { RunningSettingsVisibleContext } from '~/providers/RunningSettingsContext';
import tuningState from '~/store/atoms/tuning';
import { observeRide } from '~/utils/rideObservation';
import { createStation } from '~/utils/test/factories';
import { RideDisplayObservation } from './RideDisplayObservation';

jest.mock('~/utils/telemetryConfig', () => ({
  isTelemetryEnabledByBuild: true,
}));
jest.mock('~/utils/rideObservation', () => ({ observeRide: jest.fn() }));
jest.mock('~/hooks/useIsAppActive', () => ({ useIsAppActive: () => true }));
jest.mock('@react-navigation/native', () => ({ useIsFocused: () => true }));

test('records committed states during a consented ride and closes the interval under settings', () => {
  const store = createStore();
  const here = createStation(1);
  const next = createStation(2);
  const data = createMockHeaderProps({
    currentStation: here,
    displayNextStation: next,
    selectedBound: next,
  });
  const tree = (props = data, covered = false) => (
    <Provider store={store}>
      <RunningSettingsVisibleContext.Provider value={covered}>
        <RideDisplayObservation layout="landscape" data={props} />
      </RunningSettingsVisibleContext.Provider>
    </Provider>
  );
  const ui = render(tree());
  expect(observeRide).not.toHaveBeenCalled();
  act(() =>
    store.set(tuningState, (old) => ({ ...old, telemetryEnabled: true }))
  );
  ui.rerender(tree({ ...data, headerState: 'CURRENT_EN' }));
  trackWindow(store, 'run', 1);
  withReceipt(store, received(store, 'timer'), () =>
    changedGuidance(store, 'ARRIVING', 2)
  );
  trackWindow(store, 'run', 2);
  ui.rerender(tree({ ...data, headerState: 'ARRIVING' }));
  ui.rerender(
    tree({ ...data, headerState: 'CURRENT', currentStation: next }, true)
  );
  ui.rerender(tree({ ...data, headerState: 'CURRENT', currentStation: next }));
  ui.unmount();
  expect(
    jest
      .mocked(observeRide)
      .mock.calls.filter(([, kind]) => kind === 'display')
      .map((call) => call[3])
  ).toMatchObject([
    { runId: null, trigger: null, latencyMs: null },
    {
      runId: 'run',
      windowIndex: 1,
      trigger: 'timer',
      latencyMs: expect.any(Number),
    },
    { runId: null, trigger: null, latencyMs: null },
  ]);
  expect(
    jest
      .mocked(observeRide)
      .mock.calls.map(([, kind, , p]) => [kind, p.state, p.stationId])
  ).toEqual([
    ['display', 'CURRENT', 1],
    ['display', 'ARRIVING', 2],
    ['display_end', undefined, undefined],
    ['display', 'CURRENT', 2],
    ['display_end', undefined, undefined],
  ]);
});
