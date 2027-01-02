import getDistance from 'geolib/es/getDistance';
import isPointWithinRadius from 'geolib/es/isPointWithinRadius';
import { ARRIVED_GRACE_PERIOD_MS } from '~/constants/duration';
import { LOCATION_TIME_INTERVAL } from '~/constants/location';
import { approachLeadMinutes } from '~/utils/etaFallback';
import {
  MAX_STOP_SPEED_MPS,
  MIN_RAIL_MOVING_SPEED_MPS,
} from '~/utils/railStopSpeed';
import type {
  Decision,
  Fix,
  History,
  Input,
  PositionInput,
  StopInput,
} from './types';

export function emptyHistory(epoch = 0): History {
  return {
    epoch,
    route: null,
    position: null,
    arrived: false,
    approach: null,
    visit: null,
    departure: null,
    manualAt: null,
    lastArrival: null,
    outside: null,
    direction: null,
    notified: { approach: null, arrival: null, wrong: null },
  };
}

function speedAt(fix: Fix, at: number) {
  return fix.speed != null &&
    fix.speed >= 0 &&
    fix.timestamp != null &&
    at >= fix.timestamp &&
    at <= fix.timestamp + LOCATION_TIME_INTERVAL
    ? fix.speed
    : null;
}

// A wall-clock rollback and the simulation clock do not share the manual
// correction's time base. Direction detection is disabled in simulation.
function beforeManual(
  state: History,
  timestamp: number | null | undefined,
  at: number
) {
  return (
    state.manualAt != null &&
    state.manualAt <= at &&
    timestamp != null &&
    timestamp < state.manualAt
  );
}

function position(result: Decision, input: PositionInput, at: number): string {
  const { state } = result;
  const { fix, station, center, radius, approachPoint } = input;
  if (input.held) return input.held;
  if (!input.auto && beforeManual(state, fix?.timestamp, at))
    return 'manual-correction';
  result.acceptFix = true;
  result.near = !!(
    fix?.point &&
    approachPoint &&
    isPointWithinRadius(fix.point, approachPoint, input.approachRadius)
  );
  if (!station) return 'no-station';
  const last = state.lastArrival;
  let outside: History['outside'] = null;
  let arrived = true;
  const classify = () => {
    if (!fix?.point || !center) return 'missing-coordinates';
    if (
      last &&
      at - last.at < ARRIVED_GRACE_PERIOD_MS &&
      station.id === last.id
    )
      return 'grace';
    // ETA does not expand the GPS radius (#6950).
    const within = isPointWithinRadius(fix.point, center, radius);
    if (input.rail && !input.pass) {
      const speed =
        within &&
        !input.auto &&
        fix.speed != null &&
        fix.speed >= MIN_RAIL_MOVING_SPEED_MPS &&
        fix.timestamp != null &&
        fix.timestamp <= at
          ? fix.speed
          : speedAt(fix, within && input.heartbeat ? input.receiptMs : at);
      const distance = within ? 0 : getDistance(fix.point, center);
      const overlaps =
        !within &&
        input.imuSameStop &&
        (speed == null || speed <= MAX_STOP_SPEED_MPS) &&
        fix.accuracy != null &&
        fix.accuracy > 0 &&
        distance <= radius + fix.accuracy;
      if (
        overlaps &&
        input.visitTime != null &&
        at >= input.visitTime &&
        at - input.visitTime < ARRIVED_GRACE_PERIOD_MS
      )
        return 'imu-grace';
      const same =
        (last?.id != null && last.id === station.id) ||
        (within && input.imuSameStop) ||
        overlaps;
      if (within && !same && speed != null && speed > MAX_STOP_SPEED_MPS) {
        // Only an intermediate speed can expire into an arrival (#7754).
        if (
          input.heartbeat &&
          speed < MIN_RAIL_MOVING_SPEED_MPS &&
          fix.timestamp != null
        ) {
          const deadline =
            Math.floor(fix.timestamp + LOCATION_TIME_INTERVAL) + 1;
          if (!input.auto && input.op === 'clock' && at >= deadline) {
            state.lastArrival = { id: station.id, at };
            return 'speed-expired';
          }
          result.wakeAt = !input.auto ? deadline : null;
          arrived = false;
          return 'waiting-for-speed-expiry';
        }
        arrived = false;
        return 'moving';
      }
      if (!within && same && !input.recoveredPlatform) {
        if (speed != null) {
          arrived = speed <= MAX_STOP_SPEED_MPS;
          return arrived ? 'stationary' : 'departed';
        }
        if (
          fix.timestamp == null ||
          at < fix.timestamp ||
          at - fix.timestamp > LOCATION_TIME_INTERVAL
        )
          return 'delayed';
        const key =
          input.visitKey ?? `gps:${station.id ?? ''}:${last?.at ?? 0}`;
        const prev = state.outside;
        if (
          !prev ||
          prev.key !== key ||
          fix.timestamp <= prev.timestamp ||
          distance <= prev.distance
        ) {
          outside =
            prev && prev.key === key && fix.timestamp <= prev.timestamp
              ? prev
              : { key, timestamp: fix.timestamp, distance };
          return 'outside-once';
        }
      }
    }
    arrived = within;
    if (within) state.lastArrival = { id: station.id, at };
    return within ? 'arrived' : 'outside';
  };
  const reason = classify();
  state.outside = outside;
  if (!arrived) state.lastArrival = null;
  state.arrived = arrived;
  state.approach =
    !arrived && !input.pass && result.near ? input.approach : null;
  result.markEta = !!(
    state.approach &&
    input.etaTargetMatches &&
    input.etaStart != null &&
    fix?.timestamp != null &&
    fix.timestamp > input.etaStart &&
    at - fix.timestamp <= LOCATION_TIME_INTERVAL
  );
  if (arrived) {
    state.position = station;
    if (input.recovery && !input.pass) return 'gps-recovery';
  } else if (input.passed) {
    state.position = input.passed;
    return 'passed';
  }
  return state.approach && reason === 'outside' ? 'approaching' : reason;
}

function stop(result: Decision, input: StopInput, at: number): string {
  const { fix, missed } = input;
  const speed = fix && speedAt(fix, at);
  if (speed != null && speed > MAX_STOP_SPEED_MPS) result.hold = 'moving';
  else if (input.auto) result.hold = 'auto-mode';
  else if (!input.sameRoute) result.hold = 'route-changed';
  else if (input.corrected) result.hold = 'manual-correction';
  else if (
    fix?.timestamp != null &&
    at - fix.timestamp <= LOCATION_TIME_INTERVAL &&
    !input.coversBoth &&
    !input.held &&
    !input.overlapsTarget &&
    !input.early
  )
    result.hold = 'fresh-location';
  const ambiguous =
    input.ambiguous ||
    (missed &&
      !input.restarted &&
      !missed.excludesFollowing &&
      ((missed.restartElapsed != null &&
        missed.followingRun != null &&
        missed.followingRun > 0 &&
        missed.elapsed - missed.restartElapsed >= missed.followingRun * 0.6) ||
        Math.abs(missed.elapsed - missed.target) >=
          Math.abs(missed.elapsed - missed.following)));
  if (
    ambiguous &&
    (!result.hold || (result.hold === 'fresh-location' && input.coversTarget))
  ) {
    const departure = result.state.departure;
    if (departure) result.state.departure = { ...departure, ambiguous: true };
    result.hold ??= 'ambiguous-stop';
  }
  const recovered = result.hold === 'ambiguous-stop' ? input.recovered : null;
  if (recovered) result.hold = null;
  if (result.hold) return result.hold;
  result.state.position = recovered ?? input.target;
  result.state.arrived = true;
  result.state.approach = null;
  result.state.departure = null;
  return recovered ? 'stop-pair' : 'imu-arrival';
}

function apply(result: Decision, { action: a, at, epoch }: Input): string {
  const { state } = result;
  if (epoch !== state.epoch || (!state.route && a.op !== 'route'))
    return 'stale';
  switch (a.op) {
    case 'end':
    case 'route':
    case 'manual': {
      result.state = emptyHistory(epoch + 1);
      if (a.op === 'end') return 'ended';
      result.state.position = a.position;
      result.state.arrived = a.arrived;
      result.state.route = a.op === 'manual' ? state.route : a.route;
      if (a.op === 'manual') {
        result.state.notified = state.notified;
        result.state.manualAt = a.observedAt;
      }
      return a.op;
    }
    case 'fix':
    case 'clock': {
      const reason = position(result, a, at);
      notify(result, a, at);
      return reason;
    }
    case 'cancelNotice':
      if (state.notified[a.field] !== a.id) return 'stale';
      state.notified = { ...state.notified, [a.field]: a.previous };
      return 'notice-cancelled';
    case 'visit': {
      state.position = a.station;
      const previous = a.sameVisit ? state.visit : null;
      if (previous && a.arrived && a.source === 'gps') {
        state.visit = { ...previous, station: a.station };
        return 'same-visit';
      }
      if (!previous || a.source !== 'gps') state.epoch++;
      state.visit = {
        station: a.station,
        origin: previous
          ? previous.origin
          : a.source === 'gps-correction'
            ? null
            : a.origin,
        timestamp: a.timestamp,
        source: a.source === 'imu' ? 'imu' : 'gps',
      };
      return previous ? 'retain-origin' : 'new-visit';
    }
    case 'departure': {
      if (!a.active && a.speed != null && a.speed <= MAX_STOP_SPEED_MPS)
        return 'stationary';
      if (
        (!a.arrived && a.observedAt == null) ||
        !a.eligible ||
        !a.origin ||
        !a.target
      )
        return 'ineligible';
      if (a.previous && (a.observedAt == null || a.sameSchedule))
        return 'duplicate';
      if (!a.previous) state.epoch++;
      state.position = a.origin;
      state.arrived = false;
      state.approach = null;
      state.departure =
        a.previous && state.departure
          ? state.departure
          : {
              target: a.target,
              observedAt: a.observedAt,
              approaching: false,
              ambiguous: false,
            };
      return 'departure';
    }
    case 'clearDeparture':
      state.departure = null;
      return 'cleared';
    case 'ambiguous':
    case 'restart':
      if (state.departure)
        state.departure = {
          ...state.departure,
          ...(a.op === 'ambiguous'
            ? { ambiguous: true }
            : { approaching: false }),
        };
      state.approach = null;
      return a.op;
    case 'eta': {
      if (!a.current || a.departureMs == null) return 'stale';
      if (!a.gps) {
        if (a.blocked || a.seconds == null) return 'blocked';
        const deadline =
          a.departureMs +
          a.seconds * 1000 -
          approachLeadMinutes(a.seconds / 60) * 60_000;
        if (a.clockMs < deadline) {
          result.wakeAt = deadline;
          return 'waiting-for-eta';
        }
      }
      if (state.departure)
        state.departure = { ...state.departure, approaching: true };
      state.approach = a.target;
      return 'eta-approach';
    }
    case 'stop':
      return stop(result, a, at);
    case 'direction': {
      if (!a.point || !a.center) {
        state.direction = null;
        return 'reset';
      }
      if (beforeManual(state, a.timestamp, at)) return 'manual-correction';
      const distance = getDistance(a.point, a.center);
      const prev = state.direction;
      if (!prev || a.reset || prev.next !== a.next) {
        state.direction = {
          next: a.next,
          previous: distance,
          nearest: distance,
          increases: 0,
          warning: null,
        };
        return 'baseline';
      }
      // #6976 measures net distance, retaining the #5934 noise tolerance.
      const delta = distance - prev.previous;
      const increases =
        delta > 0 ? prev.increases + 1 : delta < -10 ? 0 : prev.increases;
      const nearest = delta < -10 ? distance : Math.min(distance, prev.nearest);
      const warning =
        prev.warning ??
        (increases >= 4 && distance - nearest >= 300
          ? a.loop
            ? 'loop'
            : 'reverse'
          : null);
      state.direction = {
        next: a.next,
        previous: distance,
        nearest,
        increases,
        warning,
      };
      return warning ?? 'tracking';
    }
  }
}

// Select the source and consume the notification in the same transaction as
// the position. A switch between fixes can never repeat one of these effects.
function notify(result: Decision, input: PositionInput, at: number) {
  const { state } = result;
  const {
    canGoForward,
    awaitingEta,
    etaApproach,
    imuArrival,
    targets,
    next,
    warning,
  } = input.guidance;
  const gps = canGoForward && result.acceptFix;
  const dwelling = input.rail && !input.pass && state.arrived;
  const paired =
    !input.guidance.skippedFix &&
    input.station?.id === input.approach?.id &&
    input.station?.index === input.approach?.index &&
    state.notified.arrival !== input.approach?.id;
  const approach =
    etaApproach ??
    (gps && result.near && !awaitingEta && (!dwelling || paired)
      ? input.approach
      : null);
  const arrival = imuArrival ?? (gps && state.arrived ? input.station : null);
  const sent = { ...state.notified };
  if (sent.wrong !== next?.id) sent.wrong = null;
  for (const [kind, station] of [
    ['approach', approach],
    ['arrival', arrival],
  ] as const) {
    if (
      station?.id != null &&
      targets.includes(station.id) &&
      sent[kind] !== station.id
    ) {
      result.notices.push({ kind, station, at });
      sent[kind] = station.id;
    }
  }
  if (
    warning &&
    next?.id != null &&
    state.direction?.next === next.id &&
    state.direction.warning === warning &&
    sent.wrong !== next.id
  ) {
    result.notices.push({ kind: warning, station: next, at });
    sent.wrong = next.id;
  }
  state.notified = sent;
}

export function decide(history: History, input: Input): Decision {
  const result: Decision = {
    state: { ...history },
    reason: '',
    notices: [],
    near: false,
    acceptFix: false,
    markEta: false,
    wakeAt: null,
    hold: null,
  };
  result.reason = apply(result, input);
  return result;
}
