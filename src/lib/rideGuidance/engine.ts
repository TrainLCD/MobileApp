import type { LocationObject } from 'expo-location';
import { atom } from 'jotai';
import type { Station } from '~/@types/graphql';
import { memoizeWeak } from '~/utils/memoizeLastCalls';
import { imuDifference } from '../imuParity';
import type { EnergyMeter } from './measurements';
import { type Answers, heldAnswers, type Query, validAnswer } from './queries';
import { decide, emptyHistory } from './reference';
import { configuredMode, openGuidanceSession } from './session';
import { referenceEnabled } from './testMode';
import type {
  Action,
  Decision,
  Fix,
  GuidanceEvent,
  History,
  Input,
  Notice,
  Point,
  Stop,
} from './types';

const finite = (value: number | null | undefined) =>
  value != null && Number.isFinite(value) ? value : null;

export function point(
  s?: Pick<Station, 'latitude' | 'longitude'> | null
): Point | null {
  const latitude = finite(s?.latitude);
  const longitude = finite(s?.longitude);
  return latitude == null || longitude == null ? null : { latitude, longitude };
}

export function observation(fix?: LocationObject | null): Fix | null {
  return fix
    ? {
        point: point(fix.coords),
        timestamp: finite(fix.timestamp),
        speed: finite(fix.coords?.speed),
        accuracy: finite(fix.coords?.accuracy),
      }
    : null;
}

const positions = memoizeWeak((stations: Station[]) => {
  const slots = new Map<Station, number | null>();
  const ids = new Map<number, number | null>();
  stations.forEach((s, i) => {
    slots.set(s, slots.has(s) ? null : i);
    if (s.id != null) ids.set(s.id, ids.has(s.id) ? null : i);
  });
  return (station: Station): Stop => {
    const id = station.id ?? null;
    // A day-specific copy has a different identity. Never guess between
    // multiple occurrences of the same ID on the return journey.
    const index =
      slots.get(station) ?? (id == null ? null : (ids.get(id) ?? null));
    return { id, index };
  };
});

export function stopRef(route: Station[], station: Station): Stop;
export function stopRef(
  route: Station[],
  station?: Station | null
): Stop | null;
export function stopRef(route: Station[], station?: Station | null) {
  return station ? positions(route)(station) : null;
}

export type Mode = 'typescript' | 'compare' | 'rust';
// Only the Jest reference and replay harnesses can choose a non-native
// publisher. Device preferences and build-time overrides are not inputs.
export const buildGuidanceMode: Mode =
  referenceEnabled &&
  (configuredMode === 'compare' || configuredMode === 'typescript')
    ? configuredMode
    : 'rust';

export type RecoverySource = 'gps' | 'guidance' | 'imu';

// position.rs reserves each notification in the same update as its effect.
// Check both halves, including an empty list with a new reservation, before
// queueing anything. A route change or cancellation can edit history silently.
function validNotices(
  { notices, state }: Decision,
  { action, previous, at }: Extract<GuidanceEvent, { kind: 'guidance' }>
) {
  if (!Array.isArray(notices)) return false;
  const sent = state.notified;
  const before = previous.notified;
  if (before === sent) return notices.length === 0;
  if (
    !sent ||
    (sent.approach !== null && !Number.isSafeInteger(sent.approach)) ||
    (sent.arrival !== null && !Number.isSafeInteger(sent.arrival)) ||
    (sent.wrong !== null && !Number.isSafeInteger(sent.wrong))
  )
    return false;
  if (action.op !== 'fix' && action.op !== 'clock') return notices.length === 0;
  const g = action.guidance;
  let index = 0;
  function matches(
    kind: Notice['kind'] | null,
    target: Stop | null,
    id: number | null
  ) {
    const notice = notices[index++];
    return (
      kind != null &&
      id != null &&
      notice?.kind === kind &&
      notice.at === at &&
      target?.id === id &&
      notice.station?.id === id &&
      notice.station.index === target.index
    );
  }
  return (
    (sent.approach === before.approach ||
      matches('approach', g.etaApproach ?? action.approach, sent.approach)) &&
    (sent.arrival === before.arrival ||
      matches('arrival', g.imuArrival ?? action.station, sent.arrival)) &&
    (sent.wrong === null ||
      sent.wrong === before.wrong ||
      matches(g.warning, g.next, sent.wrong)) &&
    index === notices.length
  );
}

function validDecision(output: Decision) {
  return (
    !!output?.state?.notified &&
    Number.isSafeInteger(output.state.epoch) &&
    typeof output.state.arrived === 'boolean' &&
    typeof output.acceptFix === 'boolean' &&
    Array.isArray(output.notices) &&
    typeof output.reason === 'string'
  );
}

export type ModeChange = {
  fromMode: Mode;
  toMode: Mode;
  reason: 'manual' | 'bridge_error' | 'mismatch';
  op: Action['op'] | Query['op'] | 'imu' | null;
  mismatchField?: string;
};

// Only publish known output paths. Native object keys can contain arbitrary data.
const mismatchFields = new Set([
  'result',
  'unknown',
  'state',
  'state.epoch',
  'state.route',
  'state.route.direction',
  'state.route.bound',
  'state.route.bound.id',
  'state.route.bound.index',
  'state.route.trainType',
  'state.route.trainGroup',
  'state.position',
  'state.position.id',
  'state.position.index',
  'state.arrived',
  'state.approach',
  'state.approach.id',
  'state.approach.index',
  'state.visit',
  'state.visit.station',
  'state.visit.station.id',
  'state.visit.station.index',
  'state.visit.origin',
  'state.visit.origin.id',
  'state.visit.origin.index',
  'state.visit.timestamp',
  'state.visit.source',
  'state.departure',
  'state.departure.target',
  'state.departure.target.id',
  'state.departure.target.index',
  'state.departure.observedAt',
  'state.departure.approaching',
  'state.departure.ambiguous',
  'state.manualAt',
  'state.lastArrival',
  'state.lastArrival.id',
  'state.lastArrival.at',
  'state.outside',
  'state.outside.key',
  'state.outside.timestamp',
  'state.outside.distance',
  'state.direction',
  'state.direction.next',
  'state.direction.previous',
  'state.direction.nearest',
  'state.direction.increases',
  'state.direction.warning',
  'state.notified',
  'state.notified.approach',
  'state.notified.arrival',
  'state.notified.wrong',
  'reason',
  'notices',
  'notices[]',
  'notices[].kind',
  'notices[].station',
  'notices[].station.id',
  'notices[].station.index',
  'notices[].at',
  'near',
  'acceptFix',
  'markEta',
  'wakeAt',
  'hold',
  'nearest',
  'nearest[]',
  'current',
  'recovered',
  '[]',
  '[].index',
  '[].distance',
]);

function guidanceDifference(expected: unknown, actual: unknown) {
  const field = imuDifference(expected, actual, 'result', true);
  if (field === null) return null;
  return mismatchFields.has(field) ? field : 'unknown';
}

export type Frame =
  | { kind: 'decision'; input: Input; output: Decision }
  | {
      kind: 'query';
      input: Query;
      output: Answers[keyof Answers];
      reference: () => Answers[keyof Answers];
    };

type QueuedNotice = {
  field: 'arrival' | 'wrong';
  notice: Notice;
  // Once a newer notice has reached the OS, this one can no longer
  // restore an older station, even if its own delivery is cancelled.
  previous: number | null | undefined;
};

// No sensor result is committed on transport failure. The app has already
// committed user edits, leg resets and notice cancellations. Preserve them
// in the checkpoint even when the native session could not acknowledge them.
function holdDecision(previous: History, { action, epoch }: Input): Decision {
  let state = previous;
  let wakeAt: number | null = null;
  if (epoch === previous.epoch && (previous.route || action.op === 'route')) {
    if (action.op === 'route' || action.op === 'end') {
      state = emptyHistory(epoch + 1);
      if (action.op === 'route') {
        state.route = action.route;
        state.position = action.position;
        state.arrived = action.arrived;
      }
    } else if (action.op === 'manual' && previous.route) {
      state = {
        ...emptyHistory(epoch + 1),
        route: previous.route,
        position: action.position,
        arrived: action.arrived,
        manualAt: action.observedAt,
        notified: previous.notified,
      };
    } else if (action.op === 'eta') {
      // Underground there may be no further GPS fix. Re-arm the existing
      // timer and sensor deadline only for a live, unblocked timed check.
      if (
        !action.gps &&
        action.current &&
        !action.blocked &&
        action.departureMs != null &&
        action.seconds != null
      )
        wakeAt = action.clockMs + 1000;
    } else if (action.op === 'clearDeparture') {
      state = { ...previous, departure: null };
    } else if (action.op === 'ambiguous' || action.op === 'restart') {
      // These controls clear the approach in the display store independently
      // of this call. A restored session must not resurrect that approach.
      const departure = previous.departure;
      state = {
        ...previous,
        approach: null,
        departure: departure && {
          ...departure,
          ...(action.op === 'ambiguous'
            ? { ambiguous: true }
            : { approaching: false }),
        },
      };
    } else if (
      action.op === 'cancelNotice' &&
      previous.notified[action.field] === action.id
    ) {
      state = {
        ...previous,
        notified: { ...previous.notified, [action.field]: action.previous },
      };
    }
  }
  // 'stale' is the existing no-publication path for fixes, stops and visits.
  return {
    state,
    reason: 'stale',
    notices: [],
    near: false,
    acceptFix: false,
    markEta: false,
    wakeAt,
    hold: null,
  };
}

// A checkpoint only contains decision state. Timetable services, native
// subscriptions, station objects and speech queues stay with the same store.
export class RideGuidance {
  private native?: ReturnType<typeof openGuidanceSession>;
  private history = emptyHistory();
  private selected: Mode;
  private readonly modeListeners = new Set<() => void>();
  onModeChange(listener: () => void) {
    this.modeListeners.add(listener);
    return () => {
      this.modeListeners.delete(listener);
    };
  }
  private matches = 0;
  private failures = 0;
  private generation = 0;
  private waiting?: QueuedNotice[];
  // Independent of the optional in-memory recording. Never retain inputs here.
  energyMeter?: EnergyMeter;
  metrics?: {
    recovery(source: RecoverySource, success: boolean, ms: number): void;
    switched(change: ModeChange): void;
    compared(rustMs: number, typescriptMs: number): void;
    measured(elapsed: number, notices: number | null): void;
  };
  observer?: (frame: Frame, previous: History) => void;

  constructor(mode: Mode = buildGuidanceMode) {
    this.selected = referenceEnabled ? mode : 'rust';
  }

  get mode() {
    return this.selected;
  }

  // Include the publisher in memoized read-only operations, even when a
  // switch reuses exactly the same fix and route objects.
  get revision() {
    return this.generation;
  }

  get status() {
    return {
      mode: this.selected,
      matches: this.matches,
      failures: this.failures,
      revision: this.revision,
      epoch: this.history.epoch,
    };
  }

  get ended() {
    return this.history.epoch > 0 && !this.history.route;
  }

  // A decision reserves all its notices, but only the first goes to the OS
  // immediately. Keep later reservations with the ride across engine switches.
  private queueNotices(notices: Notice[], previous: History) {
    for (const [index, notice] of notices.entries()) {
      if (notice.kind === 'approach') continue;
      const field = notice.kind === 'arrival' ? 'arrival' : 'wrong';
      if (index === 0) {
        this.confirmNotice(field);
        continue;
      }
      this.waiting ??= [];
      this.waiting.push({
        notice,
        field,
        // The warning is scoped to the next station. A change of target
        // already retired the old warning in the position decision.
        previous: field === 'arrival' ? previous.notified.arrival : null,
      });
    }
  }

  private confirmNotice(
    field: QueuedNotice['field'],
    end = this.waiting?.length
  ) {
    if (!this.waiting || !end) return;
    for (let i = 0; i < end; i++)
      if (this.waiting[i].field === field) this.waiting[i].previous = undefined;
  }

  submitNotice(notice: Notice, enabled: boolean) {
    const waiting = this.waiting;
    if (!waiting) return false;
    const index = waiting.findIndex((item) => item.notice === notice);
    if (index < 0) return false;
    const [{ field, previous }] = waiting.splice(index, 1);
    if (!waiting.length) this.waiting = undefined;
    if (enabled) {
      this.confirmNotice(field, index);
      return true;
    }
    if (previous === undefined) return false;
    // If another decision is waiting on the same field, its rollback must
    // skip this reservation. Never mutate an already recorded checkpoint.
    const later = waiting.find((item, i) => i >= index && item.field === field);
    if (later) later.previous = previous;
    else if (
      notice.station.id != null &&
      this.history.notified[field] === notice.station.id
    )
      this.send({ op: 'cancelNotice', field, id: notice.station.id, previous });
    return false;
  }

  canResume(at: Stop | null) {
    const { route, position } = this.history;
    return (
      !!route?.bound &&
      !!at &&
      !!position &&
      at.id === position.id &&
      at.index === position.index
    );
  }

  isDwellingAt(at: Stop, since: number) {
    const { arrived, visit } = this.history;
    return (
      arrived &&
      at.index != null &&
      this.canResume(at) &&
      visit?.timestamp === since &&
      visit.station.id === at.id &&
      visit.station.index === at.index
    );
  }

  switchTo(mode: Mode) {
    this.changeMode(mode, 'manual', null);
  }

  private changeMode(
    mode: Mode,
    reason: ModeChange['reason'],
    op: ModeChange['op'],
    mismatchField?: string
  ) {
    if (!referenceEnabled && mode !== 'rust')
      throw new Error('Rust guidance is required');
    if (mode !== 'typescript' && mode !== 'rust' && mode !== 'compare')
      throw new Error('Invalid guidance mode');
    if (mode === this.selected) return;
    this.native = undefined;
    const fromMode = this.selected;
    this.selected = mode;
    this.generation++;
    this.metrics?.switched({
      fromMode,
      toMode: mode,
      reason,
      op,
      ...(mismatchField ? { mismatchField } : {}),
    });
    for (const listener of [...this.modeListeners]) listener();
  }

  private session() {
    if (!this.native) {
      const session = openGuidanceSession();
      // Even an ended ride has an epoch that rejects stale observations.
      if (
        this.history.epoch !== 0 &&
        session<null>({ kind: 'restoreGuidance', state: this.history }) !== null
      )
        throw new Error('Invalid guidance restore response');
      this.native = session;
    }
    return this.native;
  }

  // Complete the measurement before rollback closes the failing window.
  measureRecovery<T>(source: RecoverySource, retry: () => T): T {
    const metrics = this.metrics;
    if (!metrics) return retry();
    const start = performance.now();
    let success = false;
    try {
      const result = retry();
      success = true;
      return result;
    } finally {
      metrics.recovery(source, success, Math.max(0, performance.now() - start));
    }
  }

  private request<T>(
    event: Exclude<GuidanceEvent, { kind: 'restoreGuidance' }>
  ): T {
    const send = this.session();
    // In compare mode only the reference publishes. Let comparison report
    // the first differing notice field instead of counting a bridge error.
    if (this.selected !== 'rust' || event.kind !== 'guidance')
      return send<T>(event);
    const decision = send<Decision>(event);
    if (!validNotices(decision, event))
      throw new Error('Invalid ride notifications');
    return decision as T;
  }

  // The first call may have committed in Rust and lost its reply. Only the
  // last published checkpoint is authoritative. Never retry on that object,
  // or re-enter send() and change the pending OS notifications twice.
  private invoke<T>(
    event: Exclude<GuidanceEvent, { kind: 'restoreGuidance' }>,
    valid: (answer: T) => boolean
  ): T {
    try {
      const reply = this.request<T>(event);
      if (!valid(reply)) throw new Error('Invalid ride reply');
      return reply;
    } catch (error) {
      if (this.selected !== 'rust') throw error;
      this.native = undefined;
      const result = this.measureRecovery('guidance', () => {
        const reply = this.request<T>(event);
        if (!valid(reply)) throw new Error('Invalid retry response');
        return reply;
      });
      this.failures++;
      return result;
    }
  }

  query<Q extends Query>(
    input: Q,
    reference: () => Answers[Q['op']]
  ): Answers[Q['op']] {
    const start = this.metrics && performance.now();
    const answer = this.read(input, reference, start);
    if (start !== undefined)
      this.metrics?.measured(performance.now() - start, null);
    this.observer?.(
      { kind: 'query', input, reference, output: answer },
      this.history
    );
    return answer;
  }

  private read<Q extends Query>(
    input: Q,
    reference: () => Answers[Q['op']],
    start: number | undefined
  ): Answers[Q['op']] {
    if (this.selected === 'typescript') return reference();
    let answer: Answers[Q['op']];
    let rustMs: number | undefined;
    try {
      answer = this.invoke<Answers[Q['op']]>(
        {
          kind: 'rideQuery',
          query: input,
        },
        (reply) => validAnswer(input, reply)
      );
      if (start !== undefined && this.selected === 'compare')
        rustMs = performance.now() - start;
    } catch {
      if (this.selected === 'rust') {
        this.discardSession(input.op);
        const op: Q['op'] = input.op;
        return heldAnswers[op];
      }
      this.rollback(input.op);
      return reference();
    }
    if (this.selected === 'rust') return answer;
    return this.compare(input.op, answer, reference, rustMs);
  }

  // Stop both clocks before comparing. A mismatch closes the old window
  // immediately, so only matched pairs may contribute to its timings.
  private compare<T>(
    op: NonNullable<ModeChange['op']>,
    actual: T,
    reference: () => T,
    rustMs: number | undefined
  ): T {
    const start = rustMs === undefined ? undefined : performance.now();
    const expected = reference();
    const end = start === undefined ? undefined : performance.now();
    const diff = guidanceDifference(expected, actual);
    if (diff) this.rollback(op, diff);
    else {
      this.matches++;
      if (rustMs !== undefined && start !== undefined && end !== undefined)
        this.metrics?.compared(rustMs, end - start);
    }
    return expected;
  }

  private discardSession(op: string) {
    this.native = undefined;
    this.failures++;
    this.generation++;
    // Never include a native exception or the input in diagnostics.
    console.warn('[Ride] Discarded Rust session', op);
  }

  recordImuRecovery() {
    this.failures++;
  }

  rollbackImu(reason: 'mismatch' | 'bridge_error') {
    if (this.selected === 'rust') {
      // The stream closed. Rebind its listener without changing publishers.
      this.failures++;
      for (const listener of [...this.modeListeners]) listener();
      return;
    }
    // The IMU summary already records the allowlisted field, if known.
    this.failures++;
    this.changeMode('typescript', reason, 'imu');
  }

  private rollback(op: NonNullable<ModeChange['op']>, field?: string) {
    this.failures++;
    this.changeMode(
      'typescript',
      field ? 'mismatch' : 'bridge_error',
      op,
      field
    );
    // A native exception can include the serialized location input.
    console.warn('[Ride] Stopped Rust guidance', op, field ?? 'bridge');
  }

  send(action: Action, at = Date.now(), epoch = this.history.epoch): Decision {
    if (this.waiting && epoch === this.history.epoch) {
      if (action.op === 'route' || action.op === 'end') {
        this.waiting = undefined;
      } else if (
        action.op === 'manual' ||
        action.op === 'fix' ||
        action.op === 'clock'
      ) {
        // Release invalid reservations before the next decision. A fresh
        // fix can arrive while the prior OS call is still pending.
        for (const { notice, field } of [...this.waiting]) {
          const id = notice.station.id;
          if (
            action.op === 'manual' ||
            id == null ||
            (field === 'arrival'
              ? !action.guidance.targets.includes(id)
              : action.guidance.next?.id !== id ||
                action.guidance.warning !== notice.kind)
          )
            this.submitNotice(notice, false);
        }
      }
    }
    const input = { action, at, epoch };
    const previous = this.history;
    const start = this.metrics && performance.now();
    let result: Decision;
    if (this.selected === 'typescript') result = decide(previous, input);
    else {
      let rust: Decision | undefined;
      let rustMs: number | undefined;
      try {
        const output = this.invoke<Decision>(
          {
            kind: 'guidance',
            action,
            at,
            epoch,
            previous,
          },
          validDecision
        );
        if (start !== undefined && this.selected === 'compare')
          rustMs = performance.now() - start;
        rust = output;
      } catch {
        if (this.selected === 'rust') this.discardSession(action.op);
        else this.rollback(action.op);
      }
      if (!rust && this.selected === 'rust')
        result = holdDecision(previous, input);
      else if (!rust) result = decide(previous, input);
      else if (this.selected === 'rust') result = rust;
      else
        result = this.compare(
          action.op,
          rust,
          () => decide(previous, input),
          rustMs
        );
    }
    if (start !== undefined)
      this.metrics?.measured(performance.now() - start, result.notices.length);
    this.history = result.state;
    if (result.notices.length > 1 || (this.waiting && result.notices.length))
      this.queueNotices(result.notices, previous);
    this.observer?.({ kind: 'decision', input, output: result }, previous);
    return result;
  }
}

export const rideGuidanceAtom = atom(() => new RideGuidance());
