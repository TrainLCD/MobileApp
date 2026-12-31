import { imuDifference } from '../imuParity';
import type { Frame, Mode, RideGuidance } from './engine';
import {
  type EnergyMeter,
  interval,
  processingTimes,
  sample,
} from './measurements';
import { decide } from './reference';
import { openGuidanceSession } from './session';
import { referenceEnabled } from './testMode';
import type { Decision, History } from './types';

export type ReplayReport = ReturnType<typeof processingTimes> &
  ReturnType<typeof interval> & { mode: Exclude<Mode, 'compare'> };
type Recording = {
  finish(): void;
  clear(): void;
  report(result: ReplayReport, timestamp: number): void;
};

// Only for explicit on-device measurements. Keep coordinates in memory, never
// write them to diagnostics, logs, a file, or the network.
export function guidanceTools(
  live: RideGuidance,
  record?: () => Recording | undefined
) {
  let recording: Recording | undefined;
  let initial: History | undefined;
  let frames: Frame[] = [];
  const finish = () => {
    live.observer = undefined;
    recording?.finish();
    return frames.length;
  };
  return {
    status: () => live.status,
    switchTo(mode: Mode) {
      live.switchTo(mode);
      return live.status;
    },
    setEnergyMeter(meter?: EnergyMeter) {
      live.energyMeter = meter;
    },
    begin() {
      recording?.clear();
      recording = record?.();
      initial = undefined;
      frames = [];
      live.observer = (frame, previous) => {
        initial ??= previous;
        frames.push(frame);
        if (frame.kind === 'decision' && frame.input.action.op === 'end')
          finish();
      };
    },
    finish,
    clear() {
      recording?.clear();
      recording = undefined;
      finish();
      frames = [];
      initial = undefined;
    },
    profile(mode: Exclude<Mode, 'compare'>) {
      if (mode !== 'rust' && !(referenceEnabled && mode === 'typescript'))
        throw new Error('Select one implementation');
      if (live.observer || !initial || !frames.length)
        throw new Error('Finish recording a ride first');
      let state = initial;
      const send = mode === 'rust' ? openGuidanceSession() : null;
      send?.({ kind: 'restoreGuidance', state });
      const durations: number[] = [];
      let notices = 0;
      const started = sample(live.energyMeter);
      let queries = 0;
      for (const [index, frame] of frames.entries()) {
        const start = performance.now();
        const result =
          frame.kind === 'query'
            ? send
              ? send<unknown>({ kind: 'rideQuery', query: frame.input })
              : frame.reference()
            : send
              ? send<Decision>({
                  kind: 'guidance',
                  previous: state,
                  ...frame.input,
                })
              : decide(state, frame.input);
        const elapsed = performance.now() - start;
        durations.push(elapsed);
        const difference = imuDifference(frame.output, result);
        if (difference) {
          const op =
            frame.kind === 'query' ? frame.input.op : frame.input.action.op;
          throw new Error(`Mismatch at event ${index} (${op}): ${difference}`);
        }
        if (frame.kind === 'query') queries++;
        else {
          state = (result as Decision).state;
          notices += (result as Decision).notices.length;
        }
      }
      const end = sample(live.energyMeter);
      const result = {
        mode,
        ...processingTimes(durations, queries, notices),
        ...interval(started, end),
      };
      recording?.report(result, end.timestamp);
      return result;
    },
  };
}
