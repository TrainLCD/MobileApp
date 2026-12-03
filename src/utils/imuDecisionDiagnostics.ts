import type { StopTrialObservation, StopTrialPhase } from '~/lib/imuStopTrial';

type Decision = {
  originId: number | null;
  targetId: number | null;
  source: 'sensor' | 'recording';
  sensorMs: number;
  phase: StopTrialPhase;
  outcome:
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

const historyLimit = 40;
const recent: (Decision & { atMs: number })[] = [];

// Keep transitions and their first outcome, without filling the buffer on
// every repeated stop decision while the same arrival is held.
export const recordImuDecision = (decision: Decision) => {
  const last = recent.at(-1);
  if (
    last &&
    last.originId === decision.originId &&
    last.targetId === decision.targetId &&
    last.phase === decision.phase &&
    last.outcome === decision.outcome &&
    last.source === decision.source &&
    last.sensorMs <= decision.sensorMs
  )
    return;
  recent.push({ ...decision, atMs: Date.now() });
  if (recent.length > historyLimit) recent.shift();
};

export const getImuDecisionDiagnostics = () => ({
  scope: 'js-runtime' as const,
  historyLimit,
  recent: recent.slice(),
});
