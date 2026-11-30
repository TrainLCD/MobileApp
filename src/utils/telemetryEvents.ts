import * as Application from 'expo-application';
import * as Crypto from 'expo-crypto';
import * as Device from 'expo-device';
import { Platform } from 'react-native';
import { z } from 'zod';
import { isDevApp } from '~/utils/isDevApp';

// テレメトリ基盤のGraphQL enum Platform
export const TelemetryPlatform = z.enum(['ios', 'android', 'macos', 'unknown']);

// テレメトリ基盤がセッション単位でイベントを紐付けるためのID。
// フックは複数コンポーネントから使われるため、インスタンス毎ではなく
// アプリプロセス全体で共有し、位置情報・ログ・インタラクションを突合可能にする
let telemetrySessionId: string | null = null;
const getOrCreateSessionId = (): string => {
  if (telemetrySessionId == null) {
    telemetrySessionId = Crypto.randomUUID();
  }
  return telemetrySessionId;
};

const getTelemetryPlatform = (): z.infer<typeof TelemetryPlatform> => {
  switch (Platform.OS) {
    case 'ios':
    case 'android':
    case 'macos':
      return Platform.OS;
    default:
      return 'unknown';
  }
};

export const getTelemetryEventContext = () => ({
  sessionId: getOrCreateSessionId(),
  device: Device.modelName ?? 'unknown',
  appVersion: `${Application.nativeApplicationVersion}(${Application.nativeBuildVersion})`,
  platform: getTelemetryPlatform(),
  channel: isDevApp ? 'canary' : 'production',
});

// テレメトリ基盤のGraphQL LogEventInputに対応
const LogEventInput = z.object({
  sessionId: z.string().min(1),
  device: z.string().nullable().optional(),
  appVersion: z.string().min(1),
  platform: TelemetryPlatform,
  channel: z.enum(['production', 'canary']),
  timestamp: z.number(),
  type: z.enum(['system', 'app', 'client']),
  level: z.enum(['debug', 'info', 'warn', 'error']),
  message: z.string().min(1),
});

const SEND_LOG_EVENT_MUTATION = `
  mutation SendLogEvent($input: LogEventInput!) {
    sendLogEvent(input: $input) {
      sessionId
    }
  }
`;

const SendLogEventResponse = z
  .object({
    data: z
      .object({
        sendLogEvent: z.object({
          sessionId: z.string(),
        }),
      })
      .nullable()
      .optional(),
    errors: z.array(z.object({ message: z.string() })).optional(),
  })
  // {}のような空レスポンスを不正として弾く
  .refine((res) => res.data != null || (res.errors?.length ?? 0) > 0, {
    message: 'Either data.sendLogEvent or non-empty errors is required',
  });

export type TelemetryLog = Pick<
  z.infer<typeof LogEventInput>,
  'message' | 'level' | 'timestamp'
>;

export const sendLogEvent = async (
  baseUrl: string,
  token: string,
  log: TelemetryLog,
  diagnostics?: Pick<Console, 'warn' | 'error'>
): Promise<void> => {
  const payload = LogEventInput.safeParse({
    ...getTelemetryEventContext(),
    ...log,
    type: 'app',
  });

  if (payload.error) {
    diagnostics?.error('Invalid log payload:', payload.error);
    return;
  }

  try {
    const response = await fetch(`${baseUrl}/graphql`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        query: SEND_LOG_EVENT_MUTATION,
        variables: { input: payload.data },
      }),
    });

    if (!response.ok) {
      diagnostics?.error(
        `HTTP error: ${response.status} ${response.statusText}`
      );
      return;
    }

    let json: unknown;
    try {
      json = await response.json();
    } catch {
      diagnostics?.error('Failed to parse response JSON');
      return;
    }

    const result = SendLogEventResponse.safeParse(json);
    if (!result.success) {
      diagnostics?.error('Invalid log response:', result.error, json);
      return;
    }
    if (result.data.errors?.length) {
      diagnostics?.warn(
        'Log API error:',
        result.data.errors.map((e) => e.message).join(', ')
      );
    }
  } catch (error) {
    diagnostics?.error('Failed to send log:', error);
  }
};
