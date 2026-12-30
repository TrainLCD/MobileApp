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
        (d === null ||
          (record(d) &&
            d.timeMs === event.sample.timeMs &&
            phase(d.guardedRestart) &&
            phase(d.baseline) &&
            phase(d.magnetic) &&
            (d.assistedPhase === undefined || phase(d.assistedPhase)) &&
            nullableNumber(d.stopProbability) &&
            nullableNumber(d.magneticSd)))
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
    case 'field':
      return typeof reply === 'boolean';
    case 'estimate':
    case 'snapshot':
    case 'observe':
    case 'invalidate':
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
    case 'gps': {
      const result =
        event.checkpoint && Array.isArray(reply) ? reply[0] : reply;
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
          if (result.outcome === 'accepted')
            return (
              record(result.point) &&
              Number.isFinite(result.point.latitude) &&
              Number.isFinite(result.point.longitude)
            );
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
