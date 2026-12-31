// Read-only queries can run during an atom read or a speculative render.
// The committed fix carries their result into the ride history exactly once.
import type { Fix, Point } from './types';

export type VisitFix = {
  op: 'visitFix';
  now: number;
  fix: Fix;
  source: 'manual' | 'gps' | 'imu';
  observed: number;
  superseded: boolean;
  next: Point | null;
  behind: boolean;
  nearest: Point | null;
  current: Point | null;
  reference: Fix | null;
  threshold: number;
  previousCandidate: boolean;
  previousTime: number | null;
  confirmed: boolean;
};
export type VisitResult = 'usable' | 'held' | 'candidate' | 'corrected';
export type Coverage = { index: number; distance: number }[];
export type RecoveryScan = {
  op: 'recoveryScan';
  point: Point;
  platforms: { center: Point | null; current: boolean; recovered: boolean }[];
};
export type RecoveryDistances = {
  nearest: number[];
  current: number | null;
  recovered: number | null;
};
export type Rollback = {
  op: 'rollback';
  accuracy: number | null;
  currentDistance: number | null;
  recoveredDistance: number | null;
  currentIndex: number;
  recoveredIndex: number;
  candidates: {
    index: number;
    current: boolean;
    recovered: boolean;
    next: boolean;
    scheduledReturn: boolean;
  }[];
};
export type Recovery = {
  op: 'recovery';
  accuracy: number;
  targetDistance: number | null;
  platformDistance: number | null;
  targetArrivalMs: number | null;
  remainingMs: number | null;
  timestamp: number;
  uniqueForwardVisit: boolean;
  nextVisit: boolean;
};
export type Approach = {
  op: 'approach';
  point: Point;
  nearest: Point;
  following: Point | null;
  followingIsOrigin: boolean;
  hasSuccessor: boolean;
  nearestBehind: boolean;
  followingBehind: boolean;
};
export type Progress = {
  op: 'progress';
  fix: Fix | null;
  now: number;
  origin: Point | null;
  target: Point | null;
  ambiguousAt: number | null;
  competing: boolean;
  arrivedAt: number | null;
  departureAt: number | null;
  targetAt: number | null;
  usesEta: boolean;
};
export type StopFix = {
  op: 'stopFix';
  early: boolean;
  fix: Fix;
  departure: number;
  now: number;
  target: Point | null;
  others: (Point | null)[];
};
export type Query =
  | RecoveryScan
  | Rollback
  | Progress
  | StopFix
  | { op: 'nearestStop'; point: Point; stops: Point[] }
  | Approach
  | {
      op: 'passed';
      point: Point;
      accuracy: number | null;
      sections: (Point | null)[];
    }
  | {
      op: 'coverage';
      point: Point;
      accuracy: number;
      stations: (Point | null)[];
    }
  | VisitFix
  | Recovery;
export type Answers = {
  recoveryScan: RecoveryDistances | null;
  rollback: boolean;
  stopFix: boolean;
  progress: 'hold' | 'use-gps' | 'target-only' | 'overdue' | 'after-arrival';
  nearestStop: number | 'hold';
  approach: 'hold' | 'nearest' | 'following' | 'successor';
  passed: number;
  coverage: Coverage | null;
  visitFix: VisitResult;
  recovery: 'hold' | 'use-gps' | 'recover';
};

// Fail closed on an unavailable query. These are local sentinels, not
// additional valid responses on the wire.
export const heldAnswers: Answers = {
  recoveryScan: null,
  rollback: true,
  stopFix: false,
  progress: 'hold',
  nearestStop: 'hold',
  approach: 'hold',
  passed: -1,
  coverage: null,
  visitFix: 'held',
  recovery: 'hold',
};

export function validAnswer(input: Query, answer: Answers[keyof Answers]) {
  switch (input.op) {
    case 'recoveryScan':
      return (
        typeof answer === 'object' &&
        answer !== null &&
        'nearest' in answer &&
        Array.isArray(answer.nearest) &&
        answer.nearest.every(
          (i) => Number.isInteger(i) && i >= 0 && i < input.platforms.length
        ) &&
        (answer.current === null || Number.isFinite(answer.current)) &&
        (answer.recovered === null || Number.isFinite(answer.recovered))
      );
    case 'rollback':
    case 'stopFix':
      return typeof answer === 'boolean';
    case 'nearestStop':
    case 'passed': {
      const size =
        input.op === 'passed' ? input.sections.length : input.stops.length;
      return (
        typeof answer === 'number' &&
        Number.isInteger(answer) &&
        answer >= -1 &&
        answer < size
      );
    }
    case 'coverage':
      return (
        answer === null ||
        (Array.isArray(answer) &&
          answer.every(
            (s) =>
              s &&
              Number.isInteger(s.index) &&
              s.index >= 0 &&
              s.index < input.stations.length &&
              Number.isFinite(s.distance) &&
              s.distance >= 0
          ))
      );
    case 'approach':
      return (
        answer === 'nearest' || answer === 'following' || answer === 'successor'
      );
    case 'progress':
      return (
        answer === 'hold' ||
        answer === 'use-gps' ||
        answer === 'target-only' ||
        answer === 'overdue' ||
        answer === 'after-arrival'
      );
    case 'recovery':
      return answer === 'hold' || answer === 'use-gps' || answer === 'recover';
    case 'visitFix':
      return (
        answer === 'usable' ||
        answer === 'held' ||
        answer === 'candidate' ||
        answer === 'corrected'
      );
  }
}
