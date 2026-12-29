import { randomUUID } from 'expo-crypto';
import {
  EXPERIMENTAL_TELEMETRY_ENDPOINT_URL,
  EXPERIMENTAL_TELEMETRY_TOKEN,
} from 'react-native-dotenv';
import type { ImuArrivalHoldReason } from '~/store/atoms/imuArrival';
import type { TimedImuDecision } from './imuDecisionDiagnostics';
import { sendInteraction } from './interactionTelemetry';
import { getTelemetryEventContext } from './telemetryEvents';

const outcomes = {
  'before-arrival-window': 'BEFORE_ARRIVAL_WINDOW',
  'arrival-held': 'ARRIVAL_HELD',
  'arrival-applied': 'ARRIVAL_APPLIED',
  'distance-arrival-held': 'DISTANCE_ARRIVAL_HELD',
  'distance-arrival-applied': 'DISTANCE_ARRIVAL_APPLIED',
} as const;

const phases = {
  waiting: 'WAITING',
  running: 'RUNNING',
  stop: 'STOP',
} as const;
const transitions = {
  waiting: 'WAITING',
  running: 'RUNNING',
  stop: 'STOP_DETECTED',
} as const;
const newOutcomes = new Set<string>(['WAITING', 'RUNNING', 'GAP_RESET']);

const holdReasons = {
  'ambiguous-stop': 'AMBIGUOUS_STOP',
  moving: 'MOVING',
  'auto-mode': 'AUTO_MODE',
  'route-changed': 'ROUTE_CHANGED',
  'manual-correction': 'MANUAL_CORRECTION',
  'fresh-location': 'FRESH_LOCATION',
} satisfies Record<ImuArrivalHoldReason, string>;

// Only retry a smaller input if async-graphql rejected it before execution.
const rejectsInput = (
  result: {
    data?: unknown;
    errors: { message?: unknown; path?: unknown }[];
  },
  matches: (message: string) => boolean
) =>
  result.data == null &&
  result.errors.every(
    (error) =>
      error != null &&
      error.path == null &&
      typeof error.message === 'string' &&
      matches(error.message)
  );

const measurement = (value: number | null) =>
  value != null && Number.isFinite(value) && value >= 0 ? value : null;

// The same object follows a stop through held decisions and a confirming restart.
export type ImuTelemetryStop = { id?: string };

const createEvent = (
  decision: TimedImuDecision,
  stop: ImuTelemetryStop,
  outcome:
    | (typeof outcomes)[keyof typeof outcomes]
    | (typeof transitions)[keyof typeof transitions]
    | 'GAP_RESET'
) => {
  const { sessionId, platform, channel, appVersion } =
    getTelemetryEventContext();
  stop.id ??= randomUUID();
  // THQ stores fixAgeMs as a nullable i64 and the other measurements as floats.
  const fixAgeMs = measurement(decision.fixAgeMs);
  const obs = decision.observation;
  return {
    evidence: {
      sensorMs: decision.sensorMs,
      phase: phases[decision.phase],
      magneticGuidance: decision.magneticGuidance,
      ...(decision.barometer && { barometer: decision.barometer }),
      observation: obs
        ? {
            baseline: phases[obs.baseline],
            magnetic: phases[obs.magnetic],
            guardedRestart: phases[obs.guardedRestart],
            stopProbability: obs.stopProbability,
            magneticObserved: obs.magneticSd != null,
            magneticSd: obs.magneticSd,
            vetoEvidence: obs.magneticSd == null ? null : obs.vetoEvidence,
            guardedMagneticVeto: obs.guardedMagneticVeto ?? null,
          }
        : null,
    },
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

    holdReason: decision.holdReason ? holdReasons[decision.holdReason] : null,
    fixSpeedMps: decision.fixSpeedMps ?? null,
  };
};

export type ImuTelemetryEvent = ReturnType<typeof createEvent>;

export const scheduleImuDecision = (
  decision: TimedImuDecision,
  stop: ImuTelemetryStop,
  enabled: () => boolean,
  baseUrl = EXPERIMENTAL_TELEMETRY_ENDPOINT_URL,
  token = EXPERIMENTAL_TELEMETRY_TOKEN
) => {
  if (!enabled()) return;
  if (decision.outcome === 'classifier-comparison') {
    const obs = decision.observation;
    if (!baseUrl || !token || !obs?.assistedPhase) return;
    stop.id ??= randomUUID();
    void sendInteraction(baseUrl, token, 'barometer_stop_comparison', {
      stopId: stop.id,
      source: decision.source,
      sensorMs: decision.sensorMs,
      originId: decision.originId,
      targetId: decision.targetId,
      withoutPressure: obs.guardedRestart,
      withPressure: obs.assistedPhase,
      pressureAssistEnabled: obs.pressureAssistEnabled ?? false,
      pressureReleaseConfirmed: !!obs.pressureReleaseConfirmed,
      stopProbability: obs.stopProbability,
      magneticGuidance: decision.magneticGuidance,
      magneticVeto: obs.guardedMagneticVeto ?? null,
      ...decision.barometer,
    });
    return;
  }
  if (decision.source !== 'sensor') return;
  const outcome =
    decision.outcome === 'phase'
      ? transitions[decision.phase]
      : decision.outcome === 'gap-reset'
        ? 'GAP_RESET'
        : outcomes[decision.outcome];

  const send = async () => {
    if (!enabled() || !baseUrl || !token) return;
    const input = createEvent(decision, stop, outcome);
    decision.telemetryEvent = input;
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    const {
      holdReason: _reason,
      fixSpeedMps: _speed,
      evidence: _evidence,
      ...legacyInput
    } = input;
    let includeDiagnostics = true;
    let diagnosticInput = input;
    const requestBody = () =>
      JSON.stringify({
        query:
          'mutation SendImuArrivalDecision($input: ImuArrivalDecisionInput!) { sendImuArrivalDecision(input: $input) { eventId } }',
        variables: {
          input: includeDiagnostics ? diagnosticInput : legacyInput,
        },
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
          body: requestBody(),
        });
        failure = `http-${response.status}`;
        retry = response.status >= 500;
        if (response.status >= 200 && response.status < 300) {
          failure = 'invalid-response';
          retry = true;
          const result = await response.json();
          if (Array.isArray(result?.errors) && result.errors.length) {
            if (
              includeDiagnostics &&
              diagnosticInput.holdReason === 'AMBIGUOUS_STOP' &&
              rejectsInput(
                result,
                (message) =>
                  message ===
                  'Invalid value for argument "input.holdReason", enumeration type "ImuArrivalHoldReason" does not contain the value "AMBIGUOUS_STOP"'
              )
            ) {
              diagnosticInput = { ...diagnosticInput, holdReason: null };
              attempt--;
              continue;
            }
            if (
              includeDiagnostics &&
              diagnosticInput.evidence.barometer &&
              rejectsInput(
                result,
                (message) =>
                  message ===
                  'Invalid value for argument "input.evidence", unknown field "barometer" of type "ImuDecisionEvidenceInput"'
              )
            ) {
              const { barometer: _barometer, ...evidence } =
                diagnosticInput.evidence;
              diagnosticInput = { ...diagnosticInput, evidence };
              attempt--;
              continue;
            }
            if (
              includeDiagnostics &&
              !newOutcomes.has(outcome) &&
              rejectsInput(result, (message) =>
                /^Invalid value for argument "input", unknown field "(holdReason|fixSpeedMps|evidence)" of type "ImuArrivalDecisionInput"$/.test(
                  message
                )
              )
            ) {
              includeDiagnostics = false;
              // This request never executed. Keep the normal delivery retry budget.
              attempt--;
              continue;
            }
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
  void send().catch(() =>
    console.warn('IMU telemetry delivery failed', 'dispatch')
  );
};
