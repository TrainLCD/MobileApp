import { requireOptionalNativeModule } from 'expo';
import { motionInput } from './imuParity';
import { ImuShadowEstimator } from './imuShadow';
import type { Recording } from './imuShadowRecording';
import { ImuStopTrial, type StopTrialPhase } from './imuStopTrial';
import type { EnergyMeter } from './rideGuidance/measurements';
import { referenceEnabled } from './rideGuidance/testMode';

type Profile = {
  samples: number;
  decisions: number;
  transitions: [number, StopTrialPhase][];
  candidates: number[];
  computeMs: number;
  p95SampleMs: number;
};

// The archived schema does not retain guidance callbacks or pressure windows.
// Replay the same sensor-only subset on each side. Never forward station or GPS data.
export function profileInput(
  recording: Pick<Recording, 'legs' | 'motion' | 'stopTrial'>
) {
  if (!recording.motion.length) throw new Error('Empty IMU recording');
  return {
    legs: recording.legs.map(({ leg: { distanceM, etaSeconds } }) => ({
      distanceM,
      etaSeconds,
    })),
    motion: recording.motion.map(({ legIndex, sample }) => ({
      legIndex,
      sample: motionInput(sample),
    })),
    field: recording.stopTrial?.field ?? [],
    magnetic: recording.stopTrial?.magneticGuidanceEnabled ?? false,
  };
}

export function profileTypeScript(
  input: ReturnType<typeof profileInput>
): Profile {
  const trial = new ImuStopTrial();
  let estimator: ImuShadowEstimator | undefined;
  let current: number | undefined;
  const timings: number[] = [];
  const transitions: Profile['transitions'] = [];
  const candidates: number[] = [];
  let phase: StopTrialPhase = 'waiting';
  let candidate = false;
  let decisions = 0;
  let field = 0;
  const start = performance.now();
  for (const { legIndex, sample } of input.motion) {
    const tick = performance.now();
    if (current !== legIndex) {
      const leg = input.legs[legIndex];
      if (!leg) throw new Error('Missing recording leg');
      estimator = new ImuShadowEstimator({
        ...leg,
        fromId: 0,
        toId: 1,
        missingPairs: [],
      });
      current = legIndex;
      candidate = false;
    }
    while (
      field < input.field.length &&
      input.field[field].timeMs <= sample.timeMs
    ) {
      const { timeMs, magnitude } = input.field[field++];
      trial.addField(timeMs, magnitude);
    }
    const decision = trial.step(sample, input.magnetic);
    if (decision) {
      decisions++;
      if (phase !== decision.guardedRestart) {
        phase = decision.guardedRestart;
        transitions.push([sample.timeMs, phase]);
      }
    }
    const next = estimator?.step(sample).arrivalCandidate ?? false;
    if (next && !candidate) candidates.push(sample.timeMs);
    candidate = next;
    timings.push(performance.now() - tick);
  }
  const computeMs = performance.now() - start;
  timings.sort((a, b) => a - b);
  return {
    samples: timings.length,
    decisions,
    transitions,
    candidates,
    computeMs,
    p95SampleMs: timings[Math.ceil(timings.length * 0.95) - 1],
  };
}

let profiling = false;
export async function profileLastRide(
  engine: 'rust' | 'typescript',
  meter?: EnergyMeter
) {
  if (
    !__DEV__ ||
    profiling ||
    (engine !== 'rust' && !(referenceEnabled && engine === 'typescript'))
  )
    throw new Error('Unavailable IMU profile');
  const { getLastImuShadowRecording } =
    require('./imuShadowRecording') as typeof import('./imuShadowRecording');
  const recording = getLastImuShadowRecording();
  if (!recording || recording.mode !== 'imu' || recording.endedAtMs == null)
    throw new Error('Finish an IMU recording first');
  profiling = true;
  try {
    const { sample, interval } =
      require('./rideGuidance/measurements') as typeof import('./rideGuidance/measurements');
    const started = sample(meter);
    const start = performance.now();
    const input = profileInput(recording);
    let report: Profile;
    if (engine === 'typescript') report = profileTypeScript(input);
    else {
      const native = requireOptionalNativeModule<{
        available: boolean;
        profile(input: string): Promise<string | null>;
      }>('TrainLCDImu');
      if (!native?.available) throw new Error('Rust IMU library unavailable');
      const output = await native.profile(
        JSON.stringify({ kind: 'profile', recording: input })
      );
      if (!output) throw new Error('Native IMU replay failed');
      report = JSON.parse(output);
    }
    return {
      engine,
      ...report,
      totalMs: performance.now() - start,
      ...interval(started, sample(meter)),
    };
  } finally {
    profiling = false;
  }
}
