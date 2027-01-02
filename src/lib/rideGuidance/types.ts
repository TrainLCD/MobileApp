// Route slots refer to the selected station array, never the ETA table or the
// line cache. A copy with multiple possible slots has no inferred index.
export type Stop = { id: number | null; index: number | null };
export type Point = { latitude: number; longitude: number };
export type Fix = {
  point: Point | null;
  timestamp: number | null;
  accuracy: number | null;
  speed: number | null;
};
export type Route = {
  direction: 'INBOUND' | 'OUTBOUND' | null;
  bound: Stop | null;
  trainType: number | null;
  trainGroup: number | null;
};
export type Visit = {
  station: Stop;
  origin: Stop | null;
  timestamp: number;
  source: 'imu' | 'gps';
};
export type HoldReason =
  | 'ambiguous-stop'
  | 'moving'
  | 'auto-mode'
  | 'route-changed'
  | 'manual-correction'
  | 'fresh-location';
export type Direction = 'loop' | 'reverse';
export type History = {
  epoch: number;
  route: Route | null;
  position: Stop | null;
  arrived: boolean;
  approach: Stop | null;
  visit: Visit | null;
  departure: {
    target: Stop;
    observedAt: number | null;
    approaching: boolean;
    ambiguous: boolean;
  } | null;
  manualAt: number | null;
  lastArrival: { id: number | null; at: number } | null;
  outside: { key: string; timestamp: number; distance: number } | null;
  direction: {
    next: number | null;
    previous: number;
    nearest: number;
    increases: number;
    warning: Direction | null;
  } | null;
  notified: {
    approach: number | null;
    arrival: number | null;
    wrong: number | null;
  };
};
export type PositionInput = {
  op: 'fix' | 'clock';
  fix: Fix | null;
  receiptMs: number;
  heartbeat: boolean;
  auto: boolean;
  station: Stop | null;
  center: Point | null;
  rail: boolean;
  pass: boolean;
  recovery: boolean;
  recoveredPlatform: boolean;
  imuSameStop: boolean;
  visitKey: string | null;
  visitTime: number | null;
  radius: number;
  approachRadius: number;
  approach: Stop | null;
  approachPoint: Point | null;
  passed: Stop | null;
  held:
    | 'imu-hold'
    | 'visit-hold'
    | 'superseded'
    | 'manual-correction'
    | 'stale-fix'
    | null;
  etaTargetMatches: boolean;
  etaStart: number | null;
  guidance: {
    canGoForward: boolean;
    awaitingEta: boolean;
    skippedFix?: boolean;
    etaApproach: Stop | null;
    imuArrival: Stop | null;
    targets: number[];
    next: Stop | null;
    warning: Direction | null;
  };
};
export type StopInput = {
  op: 'stop';
  target: Stop;
  fix: Fix | null;
  auto: boolean;
  sameRoute: boolean;
  corrected: boolean;
  coversBoth: boolean;
  held: boolean;
  overlapsTarget: boolean;
  early: boolean;
  coversTarget: boolean;
  ambiguous: boolean;
  missed: {
    elapsed: number;
    target: number;
    following: number;
    restartElapsed: number | null;
    followingRun: number | null;
    excludesFollowing: boolean;
  } | null;
  restarted: boolean;
  recovered: Stop | null;
};
export type Action =
  | { op: 'route'; route: Route; position: Stop | null; arrived: boolean }
  | { op: 'end' }
  | {
      op: 'manual';
      observedAt: number | null;
      position: Stop;
      arrived: boolean;
    }
  | PositionInput
  | {
      op: 'cancelNotice';
      field: 'arrival' | 'wrong';
      id: number;
      previous: number | null;
    }
  | {
      op: 'visit';
      station: Stop;
      origin: Stop | null;
      source: 'imu' | 'gps' | 'gps-correction';
      timestamp: number;
      sameVisit: boolean;
      arrived: boolean;
    }
  | {
      op: 'departure';
      origin: Stop | null;
      target: Stop | null;
      speed: number | null;
      active: boolean;
      arrived: boolean;
      observedAt: number | null;
      eligible: boolean;
      previous: boolean;
      sameSchedule: boolean;
    }
  | { op: 'restart' | 'clearDeparture' | 'ambiguous' }
  | {
      op: 'eta';
      target: Stop;
      current: boolean;
      clockMs: number;
      departureMs: number | null;
      seconds: number | null;
      blocked: boolean;
      gps: boolean;
    }
  | StopInput
  | {
      op: 'direction';
      next: number | null;
      timestamp: number | null;
      point: Point | null;
      center: Point | null;
      loop: boolean;
      reset: boolean;
    };

export type Input = { epoch: number; at: number; action: Action };
export type Notice = {
  kind: 'approach' | 'arrival' | Direction;
  station: Stop;
  at: number;
};
export type Decision = {
  state: History;
  reason: string;
  notices: Notice[];
  // GPS proximity is also used for notifications even when the display is
  // showing an arrival or the nearest station is a pass.
  near: boolean;
  acceptFix: boolean;
  markEta: boolean;
  wakeAt: number | null;
  hold: HoldReason | null;
};
export type GuidanceEvent =
  | { kind: 'rideQuery'; query: import('./queries').Query }
  | ({ kind: 'guidance'; previous: History } & Input)
  | { kind: 'restoreGuidance'; state: History };
