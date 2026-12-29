import type { createStore } from 'jotai';
import type { HeaderStoppingState } from '~/models/HeaderTransitionState';

type Store = ReturnType<typeof createStore>;
type Trigger = 'gps' | 'imu' | 'timer' | 'manual' | 'other';
type Receipt = { trigger: Trigger; start: number; runId: string };
export type Timing = { runId: string; windowIndex: number; input?: Receipt };

type Transition = {
  timing: Timing;
  state: HeaderStoppingState;
  stationId?: number | null;
  outgoingId?: number | null;
};

type Tracking = {
  runId: string;
  windowIndex: number;
  active?: Receipt;
  fix?: { location: object; input?: Receipt };
  transition?: Transition;
  display?: Transition;
  speech?: Transition;
};
const tracking = new WeakMap<Store, Tracking>();

export function trackWindow(store: Store, runId: string, windowIndex: number) {
  const current = tracking.get(store);
  if (current?.runId === runId) current.windowIndex = windowIndex;
  else tracking.set(store, { runId, windowIndex });
}

export function stopTiming(store: Store) {
  tracking.delete(store);
}

export function received(store: Store, trigger: Trigger): Receipt | undefined {
  const current = tracking.get(store);
  if (current)
    return { runId: current.runId, trigger, start: performance.now() };
}

// Scope a receipt to synchronous writes, including writes by atom subscribers.
// Unrelated sensor callbacks must never replace the cause of a pending output.
export function withReceipt<T>(
  store: Store,
  input: Receipt | undefined,
  write: () => T
): T {
  const current = tracking.get(store);
  if (!current) return write();
  const previous = current.active;
  current.active = input?.runId === current.runId ? input : undefined;
  try {
    return write();
  } finally {
    current.active = previous;
  }
}

export function motionReceipt(store: Store) {
  const active = tracking.get(store)?.active;
  return active?.trigger === 'imu' ? active.start : undefined;
}

export function onMotion<T>(store: Store, listener: (data: T) => void) {
  return (data: T) =>
    withReceipt(store, received(store, 'imu'), () => listener(data));
}

export function acceptedLocation(store: Store, location: object | null) {
  const current = tracking.get(store);
  if (current)
    current.fix = location ? { location, input: current.active } : undefined;
}

export function fixReceipt(store: Store, location: object | null) {
  const fix = tracking.get(store)?.fix;
  return fix && fix.location === location ? fix.input : undefined;
}

export function decisionTime(
  store: Store,
  input?: Receipt
): Timing | undefined {
  const current = tracking.get(store);
  if (!current) return;
  const { runId, windowIndex } = current;
  return {
    runId,
    windowIndex,
    input: input?.runId === runId ? input : undefined,
  };
}

export function changedGuidance(
  store: Store,
  state: HeaderStoppingState,
  stationId?: number | null,
  outgoingId?: number | null
) {
  const current = tracking.get(store);
  const timing = decisionTime(store, current?.active);
  if (!current || !timing) return;
  const transition = { timing, state, stationId, outgoingId };
  current.transition = transition;
  current.speech = transition;
  current.display = transition;
}

// React can skip an intermediate commit. Never assign its latency to a
// different station, a language/layout change or a newly selected route.
export function outputTime(
  store: Store,
  stage: 'speech' | 'display' | 'transition',
  state: string,
  stationId?: number | null
) {
  const current = tracking.get(store);
  const transition = current?.[stage];
  if (!current || !transition) return;
  if (
    transition.state === state &&
    (transition.stationId == null ||
      transition.stationId === stationId ||
      (stage !== 'transition' &&
        stationId != null &&
        transition.outgoingId === stationId))
  ) {
    if (stage !== 'transition') current[stage] = undefined;
    return transition.timing;
  }
}

export function resetTransition(store: Store) {
  const current = tracking.get(store);
  if (!current) return;
  current.transition = current.display = current.speech = undefined;
  current.fix = undefined;
}

export function latency(store: Store, timing?: Timing) {
  const valid =
    timing && timing.runId === tracking.get(store)?.runId ? timing : undefined;
  const input = valid?.input;
  const ms = input ? performance.now() - input.start : null;
  return {
    runId: valid?.runId ?? null,
    windowIndex: valid?.windowIndex ?? null,
    trigger: input?.trigger ?? null,
    latencyMs: ms != null && ms >= 0 && Number.isFinite(ms) ? ms : null,
  };
}
