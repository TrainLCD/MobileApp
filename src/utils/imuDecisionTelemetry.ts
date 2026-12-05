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
      fixAgeMs: measurement(decision.fixAgeMs),
      fixAccuracyMeters: measurement(decision.fixAccuracy),
    };
    const body = JSON.stringify({
      query:
        'mutation SendImuArrivalDecision($input: ImuArrivalDecisionInput!) { sendImuArrivalDecision(input: $input) { eventId } }',
      variables: { input },
    });
    for (let attempt = 0; attempt < 2 && enabled(); attempt++) {
      try {
        const response = await fetch(`${baseUrl}/graphql`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body,
        });
        if (response.status < 500) return;
      } catch {
        // A lost response can follow a successful write. Retry with the same ID.
      }
    }
  };
  setTimeout(() => {
    void send().catch(() => {});
  }, 0);
};
