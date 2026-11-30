import { useAtomValue, useStore } from 'jotai';
import { useEffect } from 'react';
import {
  EXPERIMENTAL_TELEMETRY_ENDPOINT_URL,
  EXPERIMENTAL_TELEMETRY_TOKEN,
} from 'react-native-dotenv';
import { TELEMETRY_MAX_QUEUE_SIZE } from '~/constants/telemetry';
import { consoleTelemetryEnabledAtom } from '~/store/atoms/telemetry';
import { sanitizeTelemetryMessage } from '~/utils/sanitizeTelemetryMessage';
import { sendLogEvent, type TelemetryLog } from '~/utils/telemetryEvents';

const originalConsole = {
  log: console.log.bind(console),
  debug: console.debug.bind(console),
  warn: console.warn.bind(console),
  error: console.error.bind(console),
};

const formatArgs = (args: unknown[]): string =>
  args
    .map((arg) => {
      if (typeof arg === 'string') return arg;
      if (arg instanceof Error) return `${arg.name}: ${arg.message}`;
      try {
        return JSON.stringify(arg);
      } catch {
        return String(arg);
      }
    })
    .join(' ');

export const useConsoleTelemetry = (
  baseUrl = EXPERIMENTAL_TELEMETRY_ENDPOINT_URL,
  token = EXPERIMENTAL_TELEMETRY_TOKEN
): void => {
  const store = useStore();
  const enabled = useAtomValue(consoleTelemetryEnabledAtom);

  useEffect(() => {
    if (!enabled || !baseUrl) {
      return;
    }

    const queue: TelemetryLog[] = [];
    let isFlushing = false;
    const enqueue = (level: TelemetryLog['level'], args: unknown[]) => {
      const message = sanitizeTelemetryMessage(formatArgs(args));
      if (!message) {
        return;
      }

      if (queue.length >= TELEMETRY_MAX_QUEUE_SIZE) {
        queue.shift();
      }
      queue.push({ message, level, timestamp: Date.now() });
    };

    console.log = (...args: unknown[]) => {
      enqueue('info', args);
      originalConsole.log(...args);
    };
    console.debug = (...args: unknown[]) => {
      enqueue('debug', args);
      originalConsole.debug(...args);
    };
    console.warn = (...args: unknown[]) => {
      enqueue('warn', args);
      originalConsole.warn(...args);
    };
    console.error = (...args: unknown[]) => {
      enqueue('error', args);
      originalConsole.error(...args);
    };

    const sendQueuedLogs = async () => {
      // 設定をオフにした際にも cleanup が走るため、未送信分を送る直前に同意を確認する。
      if (!queue.length || !store.get(consoleTelemetryEnabledAtom)) return;
      const logs = queue.splice(0);
      await Promise.allSettled(
        logs.map((log) => sendLogEvent(baseUrl, token, log))
      );
    };

    // 送信中に発生したログはキューに残し、次の5秒間隔で送る。
    const intervalId = setInterval(async () => {
      if (isFlushing) return;
      isFlushing = true;
      try {
        await sendQueuedLogs();
      } finally {
        isFlushing = false;
      }
    }, 5000);

    return () => {
      console.log = originalConsole.log;
      console.debug = originalConsole.debug;
      console.warn = originalConsole.warn;
      console.error = originalConsole.error;
      clearInterval(intervalId);
      void sendQueuedLogs();
    };
  }, [enabled, baseUrl, token, store]);
};
