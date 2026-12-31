import { requireNativeModule } from 'expo';
import type { GpsEvent } from './gpsRust';
import type { ImuEvent } from './imuParity';

type Event = GpsEvent | ImuEvent | { kind: 'snapshot' | 'trialStatus' };
export type NativeSession = { send(event: string): string | null };
type Module = { ImuSession: new () => NativeSession };

export class RideBridgeError extends Error {}
export class GpsDeliveryError extends RideBridgeError {}

const phase = (value: unknown) =>
  value === 'waiting' || value === 'running' || value === 'stop';
const nullableNumber = (value: unknown) =>
  value === null || Number.isFinite(value);
function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

const validPoint = (value: unknown) =>
  record(value) &&
  Number.isFinite(value.latitude) &&
  Number.isFinite(value.longitude);

function validFix(value: unknown) {
  return (
    record(value) &&
    validPoint(value.point) &&
    nullableNumber(value.timestamp) &&
    Number.isFinite(value.nowMs) &&
    typeof value.ios === 'boolean' &&
    nullableNumber(value.accuracy) &&
    typeof value.positiveInfinity === 'boolean' &&
    nullableNumber(value.maxAccuracy) &&
    typeof value.etaRejected === 'boolean'
  );
}

function validReference(value: unknown) {
  if (!record(value)) return false;
  const { previous, rejections, pending, candidate } = value;
  return (
    typeof rejections === 'number' &&
    Number.isInteger(rejections) &&
    rejections >= 0 &&
    rejections < 5 &&
    typeof pending === 'boolean' &&
    (candidate === null || validFix(candidate)) &&
    (previous === null ||
      (Array.isArray(previous) &&
        previous.length === 2 &&
        validFix(previous[0]) &&
        validPoint(previous[1])))
  );
}

// Pipeline::Restore needs both platform references, even if only one has
// been used. gps/filter.rs keeps 12 samples and resyncs on rejection 5.
function validCheckpoint(event: GpsEvent, result: unknown, snapshot: unknown) {
  if (typeof snapshot !== 'string') return false;
  const state: unknown = JSON.parse(snapshot);
  if (!record(state) || !record(state.filter)) return false;
  const { filter, accepted, last_timestamp: timestamp } = state;
  if (
    event.op === 'begin' &&
    result !== 'rejectedAsDuplicate' &&
    timestamp !== event.timestamp
  )
    return false;
  if (event.op === 'resetClock' && timestamp !== 0) return false;
  if (
    event.op === 'finish' &&
    record(result) &&
    result.outcome === 'accepted' &&
    (!record(accepted) ||
      !record(result.point) ||
      accepted.latitude !== result.point.latitude ||
      accepted.longitude !== result.point.longitude)
  )
    return false;
  return (
    Number.isFinite(timestamp) &&
    (accepted === null || validPoint(accepted)) &&
    Array.isArray(filter.history) &&
    filter.history.length <= 12 &&
    filter.history.every(Number.isFinite) &&
    typeof filter.skip_smoothing === 'boolean' &&
    typeof filter.outlier === 'boolean' &&
    typeof filter.underground === 'boolean' &&
    validReference(filter.ios) &&
    validReference(filter.standard)
  );
}

export function validEstimate(reply: unknown) {
  return (
    record(reply) &&
    typeof reply.arrivalCandidate === 'boolean' &&
    (reply.phase === 'waiting' ||
      reply.phase === 'accelerating' ||
      reply.phase === 'cruising' ||
      reply.phase === 'braking' ||
      reply.phase === 'stopped' ||
      reply.phase === 'invalid') &&
    Number.isFinite(reply.distanceM) &&
    Number.isFinite(reply.imuDistanceM) &&
    Number.isFinite(reply.speedMps) &&
    Number.isFinite(reply.imuSpeedMps) &&
    Number.isFinite(reply.sigmaM) &&
    nullableNumber(reply.elapsedSeconds)
  );
}

export function validMotionDecision(d: unknown, timeMs: number) {
  return (
    d === null ||
    (record(d) &&
      d.timeMs === timeMs &&
      phase(d.guardedRestart) &&
      phase(d.baseline) &&
      phase(d.magnetic) &&
      (d.assistedPhase === undefined || phase(d.assistedPhase)) &&
      (d.accelerationStartMs === undefined ||
        Number.isFinite(d.accelerationStartMs)) &&
      (d.vibrationStartMs === undefined ||
        Number.isFinite(d.vibrationStartMs)) &&
      (d.guardedRestartStartMs === undefined ||
        (typeof d.guardedRestartStartMs === 'number' &&
          Number.isFinite(d.guardedRestartStartMs) &&
          d.guardedRestartStartMs <= timeMs)) &&
      nullableNumber(d.stopProbability) &&
      nullableNumber(d.magneticSd))
  );
}

// Check before any clock, callback or recovery counter is committed. A quiet
// motion still has a result frame. Only its decision may be null.
function validReply(event: Event, reply: unknown) {
  switch (event.kind) {
    case 'motion': {
      if (
        !record(reply) ||
        !nullableNumber(reply.lastMotionTimeMs) ||
        (reply.calibrating !== undefined &&
          typeof reply.calibrating !== 'boolean')
      )
        return false;
      const d = reply.decision;
      if (reply.lastMotionTimeMs === null) return d === null;
      return (
        reply.lastMotionTimeMs === event.sample.timeMs &&
        validMotionDecision(d, event.sample.timeMs)
      );
    }
    case 'trialStatus':
      return (
        record(reply) &&
        phase(reply.phase) &&
        nullableNumber(reply.lastMotionTimeMs) &&
        nullableNumber(reply.aboveThresholdMs) &&
        Number.isFinite(reply.restartLookbackMs)
      );
    case 'moving':
      return event.reportAccepted ? typeof reply === 'boolean' : reply === null;
    case 'field':
      return typeof reply === 'boolean';
    case 'estimate':
    case 'snapshot':
    case 'observe':
    case 'invalidate':
      return validEstimate(reply);
    case 'gps': {
      let result = reply;
      if (event.checkpoint && Array.isArray(reply)) {
        if (reply.length !== 2 || !validCheckpoint(event, reply[0], reply[1]))
          return false;
        result = reply[0];
      }
      switch (event.op) {
        case 'probe':
          return typeof result === 'boolean';
        case 'begin':
          return (
            result === 'accepted' ||
            result === 'rejectedAsDuplicate' ||
            result === 'rejectedByAccuracy'
          );
        case 'finish':
          if (
            !record(result) ||
            !Array.isArray(result.history) ||
            !result.history.every(Number.isFinite) ||
            typeof result.skipSmoothing !== 'boolean'
          )
            return false;
          if (result.outcome === 'accepted') return validPoint(result.point);
          return (
            result.outcome === 'rejectedByAccuracy' ||
            result.outcome === 'rejectedBySpeed' ||
            result.outcome === 'rejectedByEta'
          );
        case 'threshold':
        case 'effective':
          return (
            record(result) &&
            Number.isFinite(result.arrivedThreshold) &&
            Number.isFinite(result.approachingThreshold)
          );
        case 'nearest':
          return (
            result === null ||
            (record(result) &&
              (result.routeIndex === null ||
                Number.isSafeInteger(result.routeIndex)))
          );
        case 'resetClock':
        case 'resetFilter':
          return result === null;
        default:
          return true;
      }
    }
    case 'deviceMotion':
      // Raw motion can return null.
      return true;
    default:
      return reply === null;
  }
}

export function openRideSession() {
  let session: InstanceType<Module['ImuSession']>;
  try {
    const native = requireNativeModule<Module>('TrainLCDImu');
    session = new native.ImuSession();
  } catch {
    throw new RideBridgeError('Rust ride engine unavailable');
  }
  const send = <T = void>(event: Event): T => {
    try {
      const output = session.send(JSON.stringify(event));
      // JSON null is a valid empty observation. A null bridge result is an error.
      if (output == null)
        throw new Error(`Rust ride engine failed: ${event.kind}`);
      const reply = JSON.parse(output);
      if (!validReply(event, reply)) throw new Error('Invalid ride reply');
      return reply;
    } catch {
      throw new RideBridgeError(`Rust ride engine failed: ${event.kind}`);
    }
  };
  return Object.assign(send, { session });
}
