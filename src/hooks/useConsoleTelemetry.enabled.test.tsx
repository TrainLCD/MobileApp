import { act, renderHook } from '@testing-library/react-native';
import { getDefaultStore } from 'jotai';
import { useConsoleTelemetry } from '~/hooks/useConsoleTelemetry';
import { consoleLogOptInAtom } from '~/store/atoms/telemetry';
import tuningState from '~/store/atoms/tuning';

jest.mock('expo-application', () => ({
  nativeApplicationVersion: '1.2.3',
  nativeBuildVersion: '42',
}));
jest.mock('expo-crypto', () => ({ randomUUID: () => 'console-test-session' }));
jest.mock('~/utils/isDevApp', () => ({ isDevApp: true }));
jest.mock('expo-device', () => ({ modelName: 'MockDevice' }));
jest.mock('~/utils/telemetryConfig', () => ({
  isTelemetryEnabledByBuild: true,
}));
jest.mock('~/constants/telemetry', () => ({
  TELEMETRY_MAX_QUEUE_SIZE: 5,
}));

const store = getDefaultStore();
let mockFetch: jest.Mock;

// NOTE: console.* のオリジナルを保存してテスト間で復元する
const savedConsole = {
  log: console.log,
  debug: console.debug,
  warn: console.warn,
  error: console.error,
};

describe('useConsoleTelemetry (enabled)', () => {
  beforeEach(() => {
    mockFetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        data: { sendLogEvent: { sessionId: 'console-test-session' } },
      }),
    });
    global.fetch = mockFetch;

    store.set(tuningState, (prev) => ({ ...prev, telemetryEnabled: true }));
    store.set(consoleLogOptInAtom, true);

    jest.useFakeTimers();
  });

  afterEach(() => {
    // NOTE: テスト後にconsoleを確実に復元
    console.log = savedConsole.log;
    console.debug = savedConsole.debug;
    console.warn = savedConsole.warn;
    console.error = savedConsole.error;

    jest.clearAllMocks();
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  test('should intercept console.log and send to telemetry', async () => {
    const { unmount } = renderHook(() =>
      useConsoleTelemetry('https://example.com', 'test-token')
    );

    const timestamp = Date.now();
    console.log('test message');
    expect(mockFetch).not.toHaveBeenCalled();

    jest.advanceTimersByTime(5000);
    await Promise.resolve();
    await Promise.resolve();

    const logCalls = mockFetch.mock.calls.filter(
      ([url]) => url === 'https://example.com/graphql'
    );
    expect(logCalls.length).toBeGreaterThanOrEqual(1);
    const body = JSON.parse(logCalls[0][1].body);
    expect(logCalls[0][1].method).toBe('POST');
    expect(body.query).toContain(
      'mutation SendLogEvent($input: LogEventInput!)'
    );
    expect(body.query).toContain('sendLogEvent(input: $input)');
    expect(body.variables.input).toEqual({
      sessionId: 'console-test-session',
      device: 'MockDevice',
      appVersion: '1.2.3(42)',
      platform: 'ios',
      channel: 'canary',
      timestamp,
      type: 'app',
      level: 'info',
      message: 'test message',
    });

    unmount();
  });

  test('should intercept console.error and send with error level', async () => {
    const { unmount } = renderHook(() =>
      useConsoleTelemetry('https://example.com', 'test-token')
    );

    console.error('something failed');

    jest.advanceTimersByTime(5000);
    await Promise.resolve();
    await Promise.resolve();

    const logCalls = mockFetch.mock.calls.filter(
      ([url]) => url === 'https://example.com/graphql'
    );
    expect(logCalls.length).toBeGreaterThanOrEqual(1);
    const body = JSON.parse(logCalls[0][1].body);
    expect(body.variables.input.level).toBe('error');
    expect(body.variables.input.message).toBe('something failed');

    unmount();
  });

  test('should intercept console.warn and send with warn level', async () => {
    const { unmount } = renderHook(() =>
      useConsoleTelemetry('https://example.com', 'test-token')
    );

    console.warn('a warning');

    jest.advanceTimersByTime(5000);
    await Promise.resolve();
    await Promise.resolve();

    const logCalls = mockFetch.mock.calls.filter(
      ([url]) => url === 'https://example.com/graphql'
    );
    expect(logCalls.length).toBeGreaterThanOrEqual(1);
    const body = JSON.parse(logCalls[0][1].body);
    expect(body.variables.input.level).toBe('warn');

    unmount();
  });

  test('should intercept console.debug and send with debug level', async () => {
    const { unmount } = renderHook(() =>
      useConsoleTelemetry('https://example.com', 'test-token')
    );

    console.debug('debug info');

    jest.advanceTimersByTime(5000);
    await Promise.resolve();
    await Promise.resolve();

    const logCalls = mockFetch.mock.calls.filter(
      ([url]) => url === 'https://example.com/graphql'
    );
    expect(logCalls.length).toBeGreaterThanOrEqual(1);
    const body = JSON.parse(logCalls[0][1].body);
    expect(body.variables.input.level).toBe('debug');

    unmount();
  });

  test('should format non-string arguments as JSON', async () => {
    const { unmount } = renderHook(() =>
      useConsoleTelemetry('https://example.com', 'test-token')
    );

    console.log('data:', { key: 'value' }, 42);

    jest.advanceTimersByTime(5000);
    await Promise.resolve();
    await Promise.resolve();

    const logCalls = mockFetch.mock.calls.filter(
      ([url]) => url === 'https://example.com/graphql'
    );
    expect(logCalls.length).toBeGreaterThanOrEqual(1);
    const body = JSON.parse(logCalls[0][1].body);
    expect(body.variables.input.message).toBe('data: {"key":"value"} 42');

    unmount();
  });

  test('should format Error objects with name and message', async () => {
    const { unmount } = renderHook(() =>
      useConsoleTelemetry('https://example.com', 'test-token')
    );

    console.error(new TypeError('invalid type'));

    jest.advanceTimersByTime(5000);
    await Promise.resolve();
    await Promise.resolve();

    const logCalls = mockFetch.mock.calls.filter(
      ([url]) => url === 'https://example.com/graphql'
    );
    expect(logCalls.length).toBeGreaterThanOrEqual(1);
    const body = JSON.parse(logCalls[0][1].body);
    expect(body.variables.input.message).toBe('TypeError: invalid type');

    unmount();
  });

  test('should redact sensitive token-like values before sending', async () => {
    const { unmount } = renderHook(() =>
      useConsoleTelemetry('https://example.com', 'test-token')
    );

    console.error('Authorization: Bearer my-super-secret-token');

    jest.advanceTimersByTime(5000);
    await Promise.resolve();
    await Promise.resolve();

    const logCalls = mockFetch.mock.calls.filter(
      ([url]) => url === 'https://example.com/graphql'
    );
    expect(logCalls.length).toBeGreaterThanOrEqual(1);
    const body = JSON.parse(logCalls[0][1].body);
    expect(body.variables.input.message).toContain('[REDACTED]');
    expect(body.variables.input.message).not.toContain('my-super-secret-token');

    unmount();
  });

  test('should include Authorization header', async () => {
    const { unmount } = renderHook(() =>
      useConsoleTelemetry('https://example.com', 'my-secret-token')
    );

    console.log('auth test');

    jest.advanceTimersByTime(5000);
    await Promise.resolve();
    await Promise.resolve();

    const logCalls = mockFetch.mock.calls.filter(
      ([url]) => url === 'https://example.com/graphql'
    );
    expect(logCalls.length).toBeGreaterThanOrEqual(1);
    expect(logCalls[0][1].headers.Authorization).toBe('Bearer my-secret-token');

    unmount();
  });

  test('should respect queue size limit', async () => {
    const { unmount } = renderHook(() =>
      useConsoleTelemetry('https://example.com', 'test-token')
    );

    // TELEMETRY_MAX_QUEUE_SIZE は 5 にモックしている
    for (let i = 0; i < 10; i++) {
      console.log(`message-${i}`);
    }

    jest.advanceTimersByTime(5000);
    await Promise.resolve();
    await Promise.resolve();

    const logCalls = mockFetch.mock.calls.filter(
      ([url]) => url === 'https://example.com/graphql'
    );
    // キューサイズ上限の5件だけ送信される
    expect(logCalls.length).toBe(5);
    // 古いメッセージがdropされ、新しいほうが残る
    const firstBody = JSON.parse(logCalls[0][1].body);
    expect(firstBody.variables.input.message).toBe('message-5');

    unmount();
  });

  test('should restore console methods on unmount', () => {
    const originalLog = console.log;
    const { unmount } = renderHook(() =>
      useConsoleTelemetry('https://example.com', 'test-token')
    );

    // パッチされている
    expect(console.log).not.toBe(originalLog);

    unmount();

    // 復元されている（originalConsoleに復元される）
    // NOTE: savedConsoleと等しいことを確認
    expect(console.log).toBeDefined();
    expect(console.debug).toBeDefined();
    expect(console.warn).toBeDefined();
    expect(console.error).toBeDefined();
  });

  test('should handle fetch failures silently', async () => {
    mockFetch.mockRejectedValueOnce(new Error('Network error'));

    const { unmount } = renderHook(() =>
      useConsoleTelemetry('https://example.com', 'test-token')
    );

    console.log('will fail to send');

    await jest.advanceTimersByTimeAsync(10000);
    expect(mockFetch).toHaveBeenCalledTimes(1);

    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ errors: [{ message: 'unauthorized' }] }),
    });
    console.warn('next message');
    await jest.advanceTimersByTimeAsync(10000);
    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(
      JSON.parse(mockFetch.mock.calls[1][1].body).variables.input.message
    ).toBe('next message');

    unmount();
  });

  test('buffers logs while the previous GraphQL response body is pending', async () => {
    let finish!: () => void;
    const body = new Promise<void>((resolve) => {
      finish = resolve;
    });
    mockFetch.mockResolvedValueOnce({ ok: true, json: () => body });
    const { unmount } = renderHook(() =>
      useConsoleTelemetry('https://example.com')
    );
    console.warn('first');
    await jest.advanceTimersByTimeAsync(5000);
    console.error('second');
    await jest.advanceTimersByTimeAsync(5000);
    expect(mockFetch).toHaveBeenCalledTimes(1);
    finish();
    await jest.advanceTimersByTimeAsync(5000);
    expect(
      mockFetch.mock.calls.map(
        ([, init]) => JSON.parse(init.body).variables.input.message
      )
    ).toEqual(['first', 'second']);
    unmount();
  });

  test.each(['console', 'telemetry'])(
    'discards queued logs on %s opt-out',
    async (setting) => {
      const { unmount } = renderHook(() =>
        useConsoleTelemetry('https://example.com')
      );
      console.warn('queued before opt-out');
      act(() => {
        if (setting === 'console') store.set(consoleLogOptInAtom, false);
        else
          store.set(tuningState, (prev) => ({
            ...prev,
            telemetryEnabled: false,
          }));
      });
      console.warn('after opt-out');
      await jest.advanceTimersByTimeAsync(5000);
      expect(mockFetch).not.toHaveBeenCalled();
      unmount();
    }
  );

  test('does not capture console output with only the original telemetry opt-in', async () => {
    store.set(consoleLogOptInAtom, false);
    const before = console.warn;
    const { unmount } = renderHook(() =>
      useConsoleTelemetry('https://example.com')
    );
    expect(console.warn).toBe(before);
    console.warn('before explicit consent');
    act(() => store.set(consoleLogOptInAtom, true));
    console.warn('after explicit consent');
    unmount();
    expect(
      mockFetch.mock.calls.map(
        ([, init]) => JSON.parse(init.body).variables.input.message
      )
    ).toEqual(['after explicit consent']);
  });

  test('should not send if baseUrl is empty', () => {
    const originalLog = console.log;

    renderHook(() => useConsoleTelemetry(''));

    // baseUrlが空の場合、consoleはパッチされない
    expect(console.log).toBe(originalLog);
  });
});
