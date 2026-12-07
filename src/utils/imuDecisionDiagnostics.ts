import type { BarometerEvidence } from '~/lib/barometerWindow';
import type {
  StopScoreDiagnostic,
  StopTrialObservation,
  StopTrialPhase,
} from '~/lib/imuStopTrial';
import type { ImuArrivalHoldReason } from '~/store/atoms/imuArrival';

import type { ImuTelemetryEvent } from './imuDecisionTelemetry';

type Decision = {
  fixSpeedMps?: number | null;
  holdReason?: ImuArrivalHoldReason;
  barometer?: BarometerEvidence;
  originId: number | null;
  targetId: number | null;
  source: 'sensor' | 'recording';
  sensorMs: number;
  phase: StopTrialPhase;
  outcome:
    | 'classifier-comparison'
    | 'phase'
    | 'gap-reset'
    | 'before-arrival-window'
    | 'arrival-held'
    | 'arrival-applied'
    | 'distance-arrival-held'
    | 'distance-arrival-applied';
  etaSeconds: number | null;
  elapsedSeconds: number | null;
  observation: StopTrialObservation | null;
  magneticGuidance: boolean;
  fixAccuracy: number | null;
  fixAgeMs: number | null;
};

export type TimedImuDecision = Decision & {
  atMs: number;
  telemetryEvent?: ImuTelemetryEvent;
};

// Three minutes of scores at the classifier's fastest cadence, plus window events.
const scoreHistoryLimit = 420;
type MotionSubscription = {
  kind: 'subscription';
  previousSensorMs: number | null;
  stationListChanged: boolean | null;
  distanceEstimator: 'new' | 'retained' | 'interrupted' | 'no-distance';
};
type ScoreEntry = (StopScoreDiagnostic | MotionSubscription) & {
  atMs: number;
  source: Decision['source'];
};
const scores: ScoreEntry[] = [];
export const recordStopScore = (
  source: Decision['source'],
  entry: StopScoreDiagnostic | MotionSubscription
) => {
  scores.push({ ...entry, atMs: Date.now(), source });
  if (scores.length > scoreHistoryLimit) scores.shift();
};

const historyLimit = 40;
const recent: TimedImuDecision[] = [];

// Keep transitions and their first outcome, without filling the buffer on
// every repeated stop decision while the same arrival is held.
const appendDecision = (
  history: TimedImuDecision[],
  decision: TimedImuDecision
) => {
  const last = history.at(-1);
  if (
    decision.outcome !== 'classifier-comparison' &&
    last &&
    last.originId === decision.originId &&
    last.targetId === decision.targetId &&
    last.phase === decision.phase &&
    last.outcome === decision.outcome &&
    last.holdReason === decision.holdReason &&
    last.source === decision.source &&
    last.sensorMs <= decision.sensorMs
  )
    return false;
  history.push(decision);
  if (history.length > historyLimit) history.shift();
  return true;
};

export const recordImuDecision = (
  decision: Decision,
  handoffHistory?: TimedImuDecision[]
) => {
  const timed = { ...decision, atMs: Date.now() };
  const added = appendDecision(recent, timed);
  if (handoffHistory) appendDecision(handoffHistory, timed);
  return added ? timed : null;
};

export const getImuDecisionDiagnostics = () => ({
  scope: 'js-runtime' as const,
  historyLimit,
  recent: recent.slice(),
  scoreHistoryLimit,
  scores: scores.slice(),
});
