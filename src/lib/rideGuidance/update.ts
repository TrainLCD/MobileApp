import type { Action, PositionInput } from './types';

// The two strings identify the operation and its optional text (visit key,
// direction or source). Station IDs for notifications are variable-length.
// The remaining fields are primitives in guidance/update.rs order. A stop
// can exist with both its ID and route slot unknown, so it has a presence bit.
export type Update = (
  op: Exclude<Action['op'], 'stop' | 'cancelNotice'>,
  text: string | null,
  targets: number[] | null,
  ...fields: (number | boolean | null | undefined)[]
) => string;

export type GuidanceTransport = {
  send(event: string): string;
  update: Update;
};

const holdCodes = {
  'imu-hold': 1,
  'visit-hold': 2,
  superseded: 3,
  'manual-correction': 4,
  'stale-fix': 5,
} satisfies Record<NonNullable<PositionInput['held']>, number>;
const warningCodes = {
  loop: 1,
  reverse: 2,
} satisfies Record<NonNullable<PositionInput['guidance']['warning']>, number>;

// Pass primitives directly to the synchronous binding. Serializing every
// timestamp and coordinate on each render is costly even on a short trip.
export function sendUpdate(
  session: GuidanceTransport,
  a: Action,
  epoch: number,
  at: number,
  base: number
): string {
  switch (a.op) {
    case 'route': {
      const route = a.route;
      return session.update(
        a.op,
        route.direction,
        null,
        epoch,
        at,
        base,
        route.bound != null,
        route.bound?.id,
        route.bound?.index,
        route.trainType,
        route.trainGroup,
        a.position != null,
        a.position?.id,
        a.position?.index,
        a.arrived
      );
    }
    case 'manual':
      return session.update(
        a.op,
        null,
        null,
        epoch,
        at,
        base,
        a.observedAt,
        a.position.id,
        a.position.index,
        a.arrived
      );
    case 'visit':
      return session.update(
        a.op,
        a.source,
        null,
        epoch,
        at,
        base,
        a.station.id,
        a.station.index,
        a.origin != null,
        a.origin?.id,
        a.origin?.index,
        a.timestamp,
        a.sameVisit,
        a.arrived
      );
    case 'direction':
      return session.update(
        a.op,
        null,
        null,
        epoch,
        at,
        base,
        a.next,
        a.timestamp,
        a.point?.latitude,
        a.point?.longitude,
        a.center?.latitude,
        a.center?.longitude,
        a.reset,
        a.loop
      );
    case 'fix':
    case 'clock': {
      const f = a.fix;
      const g = a.guidance;
      return session.update(
        a.op,
        a.visitKey,
        g.targets,
        epoch,
        at,
        base,
        f != null,
        f?.point?.latitude,
        f?.point?.longitude,
        f?.timestamp,
        f?.accuracy,
        f?.speed,
        a.receiptMs,
        a.heartbeat,
        a.auto,
        a.station != null,
        a.station?.id,
        a.station?.index,
        a.center?.latitude,
        a.center?.longitude,
        a.rail,
        a.pass,
        a.recovery,
        a.recoveredPlatform,
        a.imuSameStop,
        a.visitTime,
        a.radius,
        a.approachRadius,
        a.approach != null,
        a.approach?.id,
        a.approach?.index,
        a.approachPoint?.latitude,
        a.approachPoint?.longitude,
        a.passed != null,
        a.passed?.id,
        a.passed?.index,
        a.held == null ? 0 : holdCodes[a.held],
        a.etaTargetMatches,
        a.etaStart,
        g.canGoForward,
        g.awaitingEta,
        !!g.skippedFix,
        g.etaApproach != null,
        g.etaApproach?.id,
        g.etaApproach?.index,
        g.imuArrival != null,
        g.imuArrival?.id,
        g.imuArrival?.index,
        g.next != null,
        g.next?.id,
        g.next?.index,
        g.warning == null ? 0 : warningCodes[g.warning]
      );
    }
    case 'departure':
      return session.update(
        a.op,
        null,
        null,
        epoch,
        at,
        base,
        a.origin != null,
        a.origin?.id,
        a.origin?.index,
        a.target != null,
        a.target?.id,
        a.target?.index,
        a.speed,
        a.active,
        a.arrived,
        a.observedAt,
        a.eligible,
        a.previous,
        a.sameSchedule
      );
    case 'eta':
      return session.update(
        a.op,
        null,
        null,
        epoch,
        at,
        base,
        a.target.id,
        a.target.index,
        a.current,
        a.clockMs,
        a.departureMs,
        a.seconds,
        a.blocked,
        a.gps
      );
    case 'clearDeparture':
    case 'restart':
    case 'end':
    case 'ambiguous':
      return session.update(a.op, null, null, epoch, at, base);
    // Keep rare cancellations and nested IMU evidence in named JSON form.
    // Select the transport first: a lost reply must not submit twice.
    case 'cancelNotice':
    case 'stop':
      return session.send(
        JSON.stringify(['guidance', [epoch, at, [a.op, a], base]])
      );
  }
}
