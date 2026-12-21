import { act, renderHook } from '@testing-library/react-native';
import { createStore, Provider } from 'jotai';
import { TransportType } from '~/@types/graphql';
import { selectedLineAtom } from '~/store/atoms/line';
import { locationAtom } from '~/store/atoms/location';
import speechState from '~/store/atoms/speech';
import {
  arrivedAtom,
  selectedBoundAtom,
  selectedDirectionAtom,
  stationAtom,
  stationsAtom,
} from '~/store/atoms/station';
import { createStation } from '~/utils/test/factories';
import type { SpeechEngine } from './tts/speechEngine';
import { useRefreshStation } from './useRefreshStation';
import { useTTS } from './useTTS';

jest.mock('expo-speech', () => ({ getAvailableVoicesAsync: async () => [] }));
jest.mock('expo-audio', () => ({ setAudioModeAsync: jest.fn() }));
const mockSpoken: string[] = [];
const mockEngine: SpeechEngine = {
  speak(request, callbacks) {
    mockSpoken.push(request.ssmlJa);
    callbacks.onSpeechStarted?.();
    callbacks.onSettled();
  },
  stop: jest.fn(),
};
jest.mock('./tts/useRemoteSpeechEngine', () => ({
  useRemoteSpeechEngine: () => mockEngine,
}));
jest.mock('~/lib/remoteConfig', () => ({
  ...jest.requireActual('~/lib/remoteConfig'),
  isRemoteTTSEnabled: () => true,
}));

it('南千住の中心を越えて停車し、発車後に三河島への接近を一度だけ読み上げる', async () => {
  jest.useFakeTimers();
  const store = createStore();
  const stops = ['北千住', '南千住', '三河島', '日暮里'].map((name, i) =>
    createStation(i + 1, {
      name,
      latitude: (i + 1) / 50,
      longitude: 0,
      line: { transportType: TransportType.Rail },
    })
  );
  const [origin, stop, , bound] = stops;
  store.set(stationsAtom, stops);
  store.set(stationAtom, origin);
  store.set(selectedDirectionAtom, 'INBOUND');
  store.set(selectedBoundAtom, bound);
  store.set(selectedLineAtom, origin.line ?? null);
  store.set(speechState, { ...store.get(speechState), enabled: true });
  const fix = async (latitude: number, speed: number) => {
    await act(async () => {
      jest.advanceTimersByTime(10000);
      store.set(locationAtom, {
        timestamp: Date.now(),
        coords: {
          latitude,
          longitude: 0,
          speed,
          accuracy: 20,
          altitude: null,
          mslAltitude: null,
          altitudeAccuracy: null,
          heading: null,
        },
      });
    });
  };
  const announcements = (name: string) =>
    mockSpoken.filter((s) => s.includes('まもなく') && s.includes(name));
  try {
    await fix(0.02, 0);
    renderHook(
      () => {
        useRefreshStation();
        useTTS();
      },
      {
        wrapper: ({ children }) => (
          <Provider store={store}>{children}</Provider>
        ),
      }
    );
    await fix(0.02, 0);
    await fix(0.02, 0);
    await fix(0.028, 14);
    await fix(0.029, 14);
    await fix(0.036, 10);
    await fix(0.03985, 5.7);
    expect(announcements('南千住')).toHaveLength(1);
    // 到着圏内で駅中心を数メートル越え、次駅側へ動いてから停車する。
    await fix(0.04004, 3.1);
    await fix(0.0401, 0.1);
    expect(store.get(arrivedAtom)).toBe(true);
    expect(store.get(stationAtom)).toBe(stop);
    expect(announcements('三河島')).toHaveLength(0);
    await fix(0.048, 12);
    expect(announcements('三河島')).toHaveLength(0);
    await fix(0.056, 9);
    await fix(0.058, 8);
    expect(announcements('三河島')).toHaveLength(1);
  } finally {
    jest.useRealTimers();
  }
});
