import { renderHook } from '@testing-library/react-native';
import { createStore, Provider } from 'jotai';
import { createElement, type PropsWithChildren } from 'react';
import tuningState from '~/store/atoms/tuning';
import { useTelemetryEnabled } from './useTelemetryEnabled';

let mockIsTelemetryEnabledByBuild = true;

jest.mock('~/utils/telemetryConfig', () => ({
  get isTelemetryEnabledByBuild() {
    return mockIsTelemetryEnabledByBuild;
  },
}));

describe('useTelemetryEnabled', () => {
  const renderEnabled = (telemetryEnabled = true) => {
    const store = createStore();
    store.set(tuningState, (prev) => ({ ...prev, telemetryEnabled }));
    return renderHook(() => useTelemetryEnabled(), {
      wrapper: ({ children }: PropsWithChildren) =>
        createElement(Provider, { store }, children),
    });
  };

  beforeEach(() => {
    mockIsTelemetryEnabledByBuild = true;
  });

  it('build フラグで無効化されているときは false を返す', () => {
    mockIsTelemetryEnabledByBuild = false;

    const { result } = renderEnabled();

    expect(result.current).toBe(false);
  });

  it('ユーザー設定が無効なら false を返す', () => {
    const { result } = renderEnabled(false);

    expect(result.current).toBe(false);
  });

  it('ビルド・ユーザー設定が有効なら true を返す', () => {
    const { result } = renderEnabled();

    expect(result.current).toBe(true);
  });
});
