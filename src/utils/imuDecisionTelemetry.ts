import { randomUUID } from 'expo-crypto';
import {
  EXPERIMENTAL_TELEMETRY_ENDPOINT_URL,
  EXPERIMENTAL_TELEMETRY_TOKEN,
} from 'react-native-dotenv';
import type { TimedImuDecision } from './imuDecisionDiagnostics';
import { getTelemetryEventContext } from './telemetryEvents';

const outcomes = {
  'before-arrival-window': 'BEFORE_ARRIVAL_WINDOW',
  'arrival-held': 'ARRIVAL_HELD',
  'arrival-applied': 'ARRIVAL_APPLIED',
  'distance-arrival-held': 'DISTANCE_ARRIVAL_HELD',
  'distance-arrival-applied': 'DISTANCE_ARRIVAL_APPLIED',
} as const;

const measurement = (value: number | null) =>
  value != null && Number.isFinite(value) && value >= 0 ? value : null;

// The same object follows a stop through held decisions and a confirming restart.
export type ImuTelemetryStop = { id?: string };

export const scheduleImuDecision = (
  decision: TimedImuDecision,
  stop: ImuTelemetryStop,
  enabled: () => boolean,
  baseUrl = EXPERIMENTAL_TELEMETRY_ENDPOINT_URL,
  token = EXPERIMENTAL_TELEMETRY_TOKEN
) => {
  if (decision.source !== 'sensor' || !enabled()) return;
  const outcome =
    decision.outcome === 'phase'
      ? decision.phase === 'stop' && 'STOP_DETECTED'
      : decision.outcome !== 'gap-reset' && outcomes[decision.outcome];
  if (!outcome) return;

  const send = async () => {
    if (!enabled() || !baseUrl || !token) return;
    const { sessionId, platform, channel, appVersion } =
      getTelemetryEventContext();
    stop.id ??= randomUUID();
    // THQ stores fixAgeMs as a nullable i64 and the other measurements as floats.
    const fixAgeMs = measurement(decision.fixAgeMs);
    const input = {
      eventId: randomUUID(),
      stopId: stop.id,
      sessionId,
      platform,
      channel,
      appVersion,
      outcome,
      occurredAt: new Date(decision.atMs).toISOString(),
      originStationId: measurement(decision.originId),
      targetStationId: measurement(decision.targetId),
      etaSeconds: measurement(decision.etaSeconds),
      elapsedSeconds: measurement(decision.elapsedSeconds),
      fixAgeMs:
        fixAgeMs === null || fixAgeMs >= 2 ** 63 ? null : Math.floor(fixAgeMs),
      fixAccuracyMeters: measurement(decision.fixAccuracy),
    };
    const body = JSON.stringify({
      query:
        'mutation SendImuArrivalDecision($input: ImuArrivalDecisionInput!) { sendImuArrivalDecision(input: $input) { eventId } }',
      variables: { input },
    });
    for (let attempt = 0; attempt < 2 && enabled(); attempt++) {
      let failure = 'network';
      let retry = true;
      try {
        const response = await fetch(`${baseUrl}/graphql`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body,
        });
        failure = `http-${response.status}`;
        retry = response.status >= 500;
        if (response.status >= 200 && response.status < 300) {
          failure = 'invalid-response';
          retry = true;
          const result = await response.json();
          if (Array.isArray(result?.errors) && result.errors.length) {
            const inputRejected = result.errors.some(
              (
                error: {
                  message?: unknown;
                  extensions?: { code?: string };
                } | null
              ) =>
                ['BAD_USER_INPUT', 'GRAPHQL_VALIDATION_FAILED'].includes(
                  error?.extensions?.code ?? ''
                ) ||
                (typeof error?.message === 'string' &&
                  /^(Invalid value for argument |Expected input type |Failed to parse "|negative or nonfinite value$|empty identifier$)/.test(
                    error.message
                  ))
            );
            failure = inputRejected ? 'invalid-input' : 'graphql';
            retry = !inputRejected;
          } else if (
            result &&
            !('errors' in result) &&
            result.data?.sendImuArrivalDecision?.eventId === input.eventId
          ) {
            return;
          }
        }
      } catch {
        // A lost response can follow a successful write. Retry with the same ID.
      }
      if (!retry || attempt === 1) {
        console.warn('IMU telemetry delivery failed', failure);
        return;
      }
    }
  };
  setTimeout(() => {
    void send().catch(() =>
      console.warn('IMU telemetry delivery failed', 'dispatch')
    );
  }, 0);
};
