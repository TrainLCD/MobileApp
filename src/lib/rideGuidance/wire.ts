import type { Query } from './queries';
import type { Decision, Fix, GuidanceEvent, History, Point } from './types';
import { type GuidanceTransport, sendUpdate } from './update';

// Serde accepts a struct as a sequence in declaration order. Only pack
// frequently repeated records here. Keep named fields at all call sites.
const point = (p: Point | null) => p && [p.latitude, p.longitude];
const fix = (f: Fix | null) =>
  f && [point(f.point), f.timestamp, f.accuracy, f.speed];

// See rust/imu/src/guidance/changes.rs. A null patch reuses the entire
// checkpoint. A null field in a patch clears that field. Never modify a
// previous frame: it can still be in use by the recorder or by rollback.
function decodeDecision(output: string, previous: History): Decision {
  const { changes, notices, result } = JSON.parse(output);
  if (
    !Array.isArray(result) ||
    result.length !== 6 ||
    (changes !== null &&
      (!Number.isSafeInteger(changes.epoch) ||
        typeof changes.arrived !== 'boolean'))
  )
    throw new Error('Invalid ride update');
  return {
    state: changes === null ? previous : { ...previous, ...changes },
    notices,
    reason: result[0],
    near: result[1],
    acceptFix: result[2],
    markEta: result[3],
    wakeAt: result[4],
    hold: result[5],
  };
}

// Query, VisitFix and Progress in rust/imu/src/guidance/query.rs.
function queryData(q: Query) {
  switch (q.op) {
    case 'nearestStop':
      return [point(q.point), q.stops.map(point)];
    case 'approach':
      return [
        point(q.point),
        point(q.nearest),
        point(q.following),
        q.followingIsOrigin,
        q.hasSuccessor,
        q.nearestBehind,
        q.followingBehind,
      ];
    case 'visitFix':
      return [
        q.now,
        fix(q.fix),
        q.source,
        q.observed,
        q.superseded,
        point(q.next),
        q.behind,
        point(q.nearest),
        point(q.current),
        fix(q.reference),
        q.threshold,
        q.previousCandidate,
        q.previousTime,
        q.confirmed,
      ];
    case 'progress':
      return [
        q.now,
        fix(q.fix),
        point(q.origin),
        point(q.target),
        q.ambiguousAt,
        q.competing,
        q.arrivedAt,
        q.departureAt,
        q.targetAt,
        q.usesEta,
      ];
    default:
      return q;
  }
}

// Put each tag before its payload. Rust can deserialize the payload directly
// without buffering all fields while looking for the event and action tags.
export function encodeRideEvent(
  event: Exclude<GuidanceEvent, { kind: 'guidance' }>
): string {
  switch (event.kind) {
    case 'rideQuery':
      return JSON.stringify([
        'rideQuery',
        [event.query.op, queryData(event.query)],
      ]);
    case 'restoreGuidance':
      return JSON.stringify(['restoreGuidance', event.state]);
  }
}

// A single GPS reading can be checked by several displays after an IMU
// arrival. Only Rust can certify that the time alone disqualifies this fix.
// Never cache geometric holds or candidates: new evidence may release them.
export function bindGuidance(session: GuidanceTransport) {
  let beforeVisit:
    | {
        timestamp: number | null;
        observed: number;
        source: string;
        now: number;
      }
    | undefined;
  return <T = void>(event: GuidanceEvent): T => {
    const visit =
      event.kind === 'rideQuery' && event.query.op === 'visitFix'
        ? event.query
        : null;
    if (
      visit &&
      beforeVisit &&
      !visit.superseded &&
      visit.now >= beforeVisit.now &&
      visit.source === beforeVisit.source &&
      visit.observed === beforeVisit.observed &&
      visit.fix.timestamp === beforeVisit.timestamp
    ) {
      beforeVisit.now = visit.now;
      return 'held' as T;
    }
    // Never reuse a certificate across a state update or restore.
    if (visit || event.kind !== 'rideQuery') beforeVisit = undefined;
    if (event.kind === 'guidance') {
      const { action, at, epoch, previous } = event;
      const output = sendUpdate(session, action, epoch, at, previous.epoch);
      return decodeDecision(output, previous) as T;
    }
    const response = session.send(encodeRideEvent(event));
    // JSON "null" is valid for restore and empty coverage. A missing bridge
    // reply must not be coerced to that value by JSON.parse.
    if (typeof response !== 'string') throw new Error('Missing ride response');
    const answer = JSON.parse(response);
    if (visit && answer === 'before-visit') {
      beforeVisit = {
        source: visit.source,
        observed: visit.observed,
        timestamp: visit.fix.timestamp,
        now: visit.now,
      };
      return 'held' as T;
    }
    return answer;
  };
}
