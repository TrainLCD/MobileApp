import { renderHook } from '@testing-library/react-native';
import { createStore, Provider } from 'jotai';
import type { PropsWithChildren } from 'react';
import { imuMagneticGuidanceAtom } from '~/store/atoms/imuShadow';
import { servicePatternDetectionEnabledAtom } from '~/store/atoms/servicePatternMismatch';
import { useFeedback } from './useFeedback';

jest.mock('../lib/session', () => ({ getSessionToken: async () => 'test' }));
jest.mock('../lib/workerApi', () => ({ workerUrl: (path: string) => path }));
jest.mock('expo-crypto', () => ({ randomUUID: () => 'test-id' }));
jest.mock('expo-localization', () => ({
  getLocales: () => [{ languageTag: 'en-US' }],
}));
jest.mock('../utils/isDevApp', () => ({ isDevApp: false }));
jest.mock('../translation', () => ({
  isJapanese: false,
  translate: (key: string) => key,
}));
jest.mock('react-native-app-clip', () => ({ isClip: () => false }));

it('本番で変更した試験的機能の設定をフィードバック本文に添付する', async () => {
  const store = createStore();
  const { result } = renderHook(() => useFeedback({ uid: 'tester' }), {
    wrapper: ({ children }: PropsWithChildren) => (
      <Provider store={store}>{children}</Provider>
    ),
  });
  const fetchReport = jest
    .spyOn(global, 'fetch')
    .mockResolvedValue({ ok: true } as Response);
  try {
    store.set(servicePatternDetectionEnabledAtom, true);
    store.set(imuMagneticGuidanceAtom, true);
    await result.current.sendReport({
      reportType: 'feedback',
      description: '走行中に気づいたこと',
    });
    const payload = JSON.parse(String(fetchReport.mock.calls[0][1]?.body));
    expect(payload.data.report.description.split('\n')).toEqual([
      '走行中に気づいたこと',
      '',
      'experimentalSettings',
      'untouchableModeTitle: OFF',
      'servicePatternDetectionTitle: ON',
      'Use magnetic field for stop detection: OFF',
      'Detect train departures and stops with sensors: OFF',
      'remoteTTSOverrideTitle: auto',
    ]);
  } finally {
    fetchReport.mockRestore();
  }
});
