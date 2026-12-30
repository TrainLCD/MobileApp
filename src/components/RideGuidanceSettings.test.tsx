import { fireEvent, render } from '@testing-library/react-native';
import { createStore, Provider } from 'jotai';
import type React from 'react';
import { STORAGE_KEYS } from '~/constants/storage';
import { rideGuidanceAtom } from '~/lib/rideGuidance/engine';
import { storage } from '~/lib/storage';
import { RideGuidanceSettings } from './RideGuidanceSettings';
import { SelectBoundSettingListModal } from './SelectBoundSettingListModal';

jest.mock('@gorhom/portal', () => ({
  Portal: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('~/translation', () => ({
  translate: (key: string) => key,
  isJapanese: true,
}));
jest.mock('~/lib/rideGuidance/session', () => ({ configuredMode: 'rust' }));

afterEach(() => {
  storage.remove(STORAGE_KEYS.RIDE_GUIDANCE_MODE);
  jest.clearAllMocks();
});

test('compares during guidance on a Rust build, then switches back without replacing the engine', () => {
  const store = createStore();
  const onClose = jest.fn();
  const engine = store.get(rideGuidanceAtom);
  const screen = render(
    <Provider store={store}>
      <SelectBoundSettingListModal
        visible
        onClose={onClose}
        autoModeEnabled={false}
        toggleAutoModeEnabled={jest.fn()}
      >
        <RideGuidanceSettings />
      </SelectBoundSettingListModal>
    </Provider>
  );
  expect(engine.mode).toBe('rust');
  fireEvent.press(screen.getByLabelText('rideGuidanceCompare'));
  expect(engine.mode).toBe('compare');
  expect(createStore().get(rideGuidanceAtom).mode).toBe('compare');
  fireEvent.press(screen.getByLabelText('TypeScript'));
  expect(engine.mode).toBe('typescript');
  fireEvent.press(screen.getByLabelText('rideGuidanceDefault'));
  expect(engine.mode).toBe('rust');
  expect(store.get(rideGuidanceAtom)).toBe(engine);
  expect(onClose).not.toHaveBeenCalled();
});
