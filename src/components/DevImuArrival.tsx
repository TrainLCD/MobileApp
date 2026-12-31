import { useIsFocused } from '@react-navigation/native';
import type { LocationObject } from 'expo-location';
import getDistance from 'geolib/es/getDistance';
import {
  type ExtractAtomResult,
  type ExtractAtomValue,
  useAtomValue,
  useStore,
} from 'jotai';
import { useCallback, useEffect, useMemo, useRef } from 'react';
import { AppState, Platform } from 'react-native';
import { type Station, TransportType } from '~/@types/graphql';
import { LOCATION_TIME_INTERVAL } from '~/constants/location';
import {
  ARRIVED_MIN_THRESHOLD,
  BAD_ACCURACY_THRESHOLD,
} from '~/constants/threshold';
import { useEstimateArrivalTimesRoute } from '~/hooks/useEstimateArrivalTimesRoute';
import { useIsAppActive } from '~/hooks/useIsAppActive';
import { useNextStation } from '~/hooks/useNextStation';
import {
  acquireBackgroundMotion,
  acquireBackgroundSensor,
  getAndroidRideMagnetometer,
  getAndroidRideMotion,
} from '~/lib/androidRideMotion';
import type { RideEstimator, RideTrial } from '~/lib/imuParity';
import { rideEstimator, rideTrial } from '~/lib/imuRust';
import {
  buildLeg,
  getMotionSampleTimeMs,
  hasReachedImuArrivalTime,
  type Leg,
  MAX_GAP_SECONDS,
} from '~/lib/imuShadow';
import { getLastImuShadowRecording } from '~/lib/imuShadowRecording';
import {
  loadImuShadowSensor,
  readMotionSample,
  subscribeImuTrialField,
} from '~/lib/imuShadowSensor';
import type {
  StopScoreDiagnostic,
  StopTrialObservation,
  StopTrialPhase,
} from '~/lib/imuStopTrial';
import {
  discardPendingDeparture,
  type NativeUpdate,
  pendingDepartureMatchesVisit,
  type RideSubscription,
  startNativeRide,
} from '~/lib/nativeRideMotion';
import { rideGuidanceAtom } from '~/lib/rideGuidance/engine';
import { onMotion, received, withReceipt } from '~/lib/rideGuidance/timing';
import { getTrackDistance } from '~/lib/trackDistances';
import type { LineDirection } from '~/models/Bound';
import { etaAnchorAtom } from '~/store/atoms/etaFallback';
import {
  applyImuArrivalWithReasonAtom,
  fixConfirmsEarlyStop,
  gpsRecoveryStationAtom,
  holdingImuProgressAtom,
} from '~/store/atoms/imuArrival';
import {
  backgroundTrialHandoffAtom,
  barometerWindowAtom,
  imuMagneticGuidanceAtom,
  imuRecordingActiveAtom,
  imuShadowEnabledAtom,
  recordedGuidanceLegAtom,
  recordedRidePhaseAtom,
  ridePressureAssistAtom,
} from '~/store/atoms/imuShadow';
import {
  backgroundLocationTrackingAtom,
  locationAtom,
} from '~/store/atoms/location';
import { locationSampleTimeAtom } from '~/store/atoms/locationSampleTime';
import { manualStationCorrectionAtom } from '~/store/atoms/manualStationCorrection';
import { autoModeEnabledAtom } from '~/store/atoms/navigation';
import {
  activeImuDepartureAtom,
  arrivedAtom,
  clearImuDepartureAtom,
  type ImuLegContext,
  markImuEtaApproachAtom,
  recordUnresolvedImuRestartAtom,
  resetImuSensorDepartureAtom,
  rideIdentityAtom,
  rideKeyAtom,
  sameRouteStation,
  sameRouteStops,
  selectedBoundAtom,
  selectedDirectionAtom,
  showImuDepartureAtom,
  stationAtom,
  stationObservationTimeAtom,
  stationsAtom,
} from '~/store/atoms/station';
import { telemetryEnabledAtom } from '~/store/atoms/telemetry';
import { isFastRailFix, isPreciseRailFix } from '~/utils/accuracyBonus';
import {
  recordImuDecision,
  recordStopScore,
  type TimedImuDecision,
} from '~/utils/imuDecisionDiagnostics';
import {
  type ImuTelemetryStop,
  scheduleImuDecision,
} from '~/utils/imuDecisionTelemetry';
import {
  type ComparisonStop,
  fixIdentifiesStation,
  ImuStopRecovery,
  matchesRecoveryRun,
} from '~/utils/imuStopRecovery';
import { getTimetableService } from '~/utils/isPass';
import { monotonicNow } from '~/utils/monotonicNow';
import { observeDistance, observeMotion } from '~/utils/motionObservation';
import {
  freshRailSpeed,
  MAX_STOP_SPEED_MPS,
  MIN_RAIL_MOVING_SPEED_MPS,
} from '~/utils/railStopSpeed';
import { observeRide } from '~/utils/rideObservation';
import { rideTrace } from '~/utils/rideTrace';
import { FxRideBarometer } from './FxRideBarometer';

const observeDeparture = (
  sensorMs: number,
  gpsTimeMs?: number,
  departureStartMs?: number,
  confirmedAt?: NativeUpdate['confirmedAt']
) => {
  const now = confirmedAt?.observedAtMs ?? Date.now();
  const leadMs = gpsTimeMs == null ? 0 : Math.max(0, now - gpsTimeMs);
  return {
    // Count the measured acceleration or running-vibration interval on the
    // sensor clock. Location freshness still uses the time the departure was confirmed.
    sensorMs:
      gpsTimeMs == null ? (departureStartMs ?? sensorMs) : sensorMs - leadMs,
    observedAtMs: now - leadMs,
    clockMs: (confirmedAt?.clockMs ?? monotonicNow()) - leadMs,
  };
};

function checkEta(
  store: ReturnType<typeof useStore>,
  departure: NonNullable<ExtractAtomValue<typeof activeImuDepartureAtom>>,
  now: number
) {
  const wasCurrent = store.get(activeImuDepartureAtom) === departure;
  const at = store.set(markImuEtaApproachAtom, departure, now);
  const current = store.get(activeImuDepartureAtom);
  if (
    wasCurrent &&
    !departure.etaApproaching &&
    current?.etaApproaching &&
    current.etaDeparture === departure.etaDeparture &&
    current.etaDeparture
  )
    void observeRide(store, 'approach', Date.now(), {
      source: 'eta',
      stationId: departure.target.id ?? null,
      departureAt: current.etaDeparture.observedAtMs,
      etaSeconds: departure.leg.etaSeconds,
    });
  return at;
}

export const EnabledImuArrival = () => {
  const enabled = useAtomValue(imuShadowEnabledAtom);
  return (
    <>
      <FxRideBarometer />
      {enabled && <DevImuArrival />}
    </>
  );
};

export const DevImuArrival = () => {
  const nativeMotion = useMemo(getAndroidRideMotion, []);
  const nativeMagnetometer = useMemo(getAndroidRideMagnetometer, []);
  const supportsBackground =
    Platform.OS === 'ios' || !!nativeMotion?.setRideBackgroundEnabled;
  const store = useStore();
  const origin = useAtomValue(stationAtom);
  const { key: rideKey, service: serviceKey } = useAtomValue(rideIdentityAtom);
  const originObservedAt = useAtomValue(stationObservationTimeAtom);
  // The displayed stop list can combine separately numbered stations in one group.
  const appTarget = useNextStation(true, origin ?? undefined, undefined, true);
  const stations = useAtomValue(stationsAtom);
  const direction = useAtomValue(selectedDirectionAtom);
  const bound = useAtomValue(selectedBoundAtom);
  const simulation = useAtomValue(autoModeEnabledAtom);
  const recording = useAtomValue(imuRecordingActiveAtom);
  const magneticGuidance = useAtomValue(imuMagneticGuidanceAtom);
  const shadowEnabled = useAtomValue(imuShadowEnabledAtom);
  const active = useIsAppActive();
  const focused = useIsFocused();
  const correction = useAtomValue(manualStationCorrectionAtom);
  const tracking = useAtomValue(backgroundLocationTrackingAtom);
  const onRideScreen = focused && !simulation;
  const departure = useAtomValue(activeImuDepartureAtom);
  const etaDeadline = useRef<{
    departure: typeof departure;
    at: number | null;
  } | null>(null);

  useEffect(() => {
    if (!shadowEnabled) {
      if (departure?.etaDeparture)
        store.set(clearImuDepartureAtom, departure.leg);
      return;
    }
    if (!departure?.etaDeparture || departure.etaApproaching) return;
    let timer: ReturnType<typeof setTimeout>;
    const check = (timerFired = false) => {
      const input = timerFired ? received(store, 'timer') : undefined;
      const now = monotonicNow();
      const at = withReceipt(store, input, () =>
        checkEta(store, departure, now)
      );
      etaDeadline.current = { departure, at };
      nativeSensor.current.motionSub?.context?.();
      if (at != null)
        timer = setTimeout(() => check(true), Math.ceil(at - now));
    };
    check();
    return () => clearTimeout(timer);
  }, [departure, shadowEnabled, store]);

  const lastSubscribedStations = useRef<Station[] | null>(null);
  const displayedLeg = useRef<Leg | null>(null);
  const session = useRef<{
    recording: boolean;
    serviceKey: symbol;
    requestedMotionPermission: boolean;
    pendingMotionPermission: Promise<boolean> | null;
    awaitingHandoffSample: boolean;
    backgroundedWhileRunning: boolean;
    handoffHistory: TimedImuDecision[] | undefined;
    trial: RideTrial | null;
    station: Station;
    target: Station | null;
    stations: Station[];
    bound: Station;
    direction: LineDirection;
    correction: ExtractAtomValue<typeof manualStationCorrectionAtom>;
    timeMs: number | null;
    midLegStartMs: number | null;
    pendingMovingAnchor: ExtractAtomValue<typeof etaAnchorAtom>;
    awaitingMovingSpeed: boolean;
    retryDepartureAfter: number | null;
    withheldAt?: number;
    awaitingOriginFixSince?: number;
    movingStopAt?: number;
    phase: StopTrialPhase;
    firstDeparture: ReturnType<typeof observeDeparture> | null;
    telemetryStop: ImuTelemetryStop;
    comparisonStop?: {
      originId: number | null;
      targetId: number | null;
      etaSeconds: number | null;
      departureMs: number | null;
      telemetryStop: ImuTelemetryStop;
    };
    pendingStopArrival: boolean;
    awaitingStopConfirmation?: boolean;
    heldAtTarget: boolean;
    stopElapsedSeconds?: number;
    recovery: ImuStopRecovery;
    distanceInterrupted: boolean;
    distanceEstimator: RideEstimator | null;
  } | null>(null);
  useEffect(() => {
    if (!onRideScreen) return;
    return () => {
      if (displayedLeg.current)
        store.set(clearImuDepartureAtom, displayedLeg.current);
      displayedLeg.current = null;
      lastSubscribedStations.current = null;
      session.current = null;
    };
  }, [onRideScreen, store]);
  const enabled =
    onRideScreen &&
    origin?.line?.transportType === TransportType.Rail &&
    appTarget?.line?.transportType === TransportType.Rail &&
    (active || (tracking && supportsBackground));
  const { route, travelsInStoredOrder } = useEstimateArrivalTimesRoute({
    skip: !enabled,
  });

  useEffect(() => {
    if (enabled && !recording && tracking)
      return acquireBackgroundMotion(nativeMotion);
  }, [enabled, recording, tracking, nativeMotion]);

  useEffect(() => {
    if (enabled && !recording && tracking && magneticGuidance)
      return acquireBackgroundSensor(nativeMagnetometer);
  }, [enabled, recording, tracking, magneticGuidance, nativeMagnetometer]);

  // Keep native DeviceMotion and Magnetometer subscriptions alive across leg
  // changes and route refreshes to avoid iOS CMMotionManager / Android sensor
  // restart gaps (>500 ms) during a continuous ride.
  const nativeSensor = useRef<{
    monitor?: ReturnType<typeof observeMotion>;
    motionModule: Awaited<ReturnType<typeof loadImuShadowSensor>> | null;
    motionSub: RideSubscription | null;
    fieldSub: { remove(): void } | null;
    fieldStarting: boolean;
    fieldHandler: ((timeMs: number, magnitude: number) => void) | null;
    fieldGeneration: number;
  }>({
    motionModule: null,
    motionSub: null,
    fieldSub: null,
    fieldStarting: false,
    fieldHandler: null,
    fieldGeneration: 0,
  });

  const stopFieldSensor = useCallback(() => {
    const s = nativeSensor.current;
    s.fieldGeneration += 1;
    s.fieldStarting = false;
    s.fieldHandler = null;
    s.fieldSub?.remove();
    s.fieldSub = null;
  }, []);

  const stopNativeSensors = useCallback(() => {
    const s = nativeSensor.current;
    s.monitor?.end();
    s.monitor = undefined;
    s.motionModule = null;
    s.motionSub?.remove();
    s.motionSub = null;
    stopFieldSensor();
  }, [stopFieldSensor]);

  useEffect(() => {
    if (!enabled || recording) stopNativeSensors();
  }, [enabled, recording, stopNativeSensors]);

  useEffect(() => {
    if (!magneticGuidance) stopFieldSensor();
  }, [magneticGuidance, stopFieldSensor]);

  useEffect(() => stopNativeSensors, [stopNativeSensors]);

  useEffect(() => {
    if (
      !enabled ||
      !origin ||
      !appTarget ||
      !bound ||
      !direction ||
      appTarget.id == null ||
      origin.id == null
    ) {
      stopNativeSensors();
      return;
    }
    let target = appTarget;
    let leg: Leg | undefined;
    let etaRoute: ImuLegContext['etaRoute'];
    if (route?.stops) {
      const service = getTimetableService(
        route.stops,
        stations,
        travelsInStoredOrder
      );
      const startIndex = service.observedOriginIndex(origin, originObservedAt);
      if (startIndex == null) {
        stopNativeSensors();
        return;
      }
      const segment = buildLeg(
        route.stops,
        startIndex,
        getTrackDistance,
        service
      );
      if (!segment) {
        stopNativeSensors();
        return;
      }
      leg = segment.leg;
      target = service.stationAt(segment.nextIndex) ?? appTarget;
      etaRoute = {
        stops: route.stops,
        targetIndex: segment.nextIndex,
        service,
      };
    } else if (
      origin.id !== target.id &&
      stations.filter((s) => s.id === origin.id).length === 1 &&
      stations.some((s) => s.id === target.id)
    ) {
      // useNextStation already resolves the next scheduled stop and skips passes.
      leg = {
        fromId: origin.id,
        toId: appTarget.id,
        distanceM: null,
        etaSeconds: null,
        missingPairs: [],
      };
    }
    if (
      !leg ||
      (leg.toId !== appTarget.id && !leg.toAliases?.includes(appTarget.id))
    ) {
      stopNativeSensors();
      return;
    }

    const context = {
      origin,
      target,
      stations,
      direction,
      bound,
      etaRoute,
      rideKey,
    };
    // Consent changes must not restart the detector or the sensor subscription.
    const reportLeg = () => {
      if (
        !store.get(telemetryEnabledAtom) ||
        store.get(rideIdentityAtom).key !== rideKey ||
        store.get(stationAtom) !== origin
      )
        return;
      const trace = rideTrace(store);
      const signature = JSON.stringify(leg);
      if (trace.leg !== signature) {
        trace.leg = signature;
        void observeRide(store, 'leg', Date.now(), {
          targetId: target.id ?? null,
          fromId: leg.fromId,
          toId: leg.toId,
          targetAliases: JSON.stringify(leg.toAliases ?? []),
          servedIds: JSON.stringify(
            leg.gpsTargetIds ?? [leg.toId, ...(leg.toAliases ?? [])]
          ),
          distanceM: leg.distanceM,
          etaSeconds: leg.etaSeconds,
          missingPairs: JSON.stringify(leg.missingPairs),
        });
      }
    };
    reportLeg();
    const unsubscribeLeg = store.sub(telemetryEnabledAtom, reportLeg);
    const saved = session.current;
    const sameRide =
      !!saved &&
      saved.recording === recording &&
      saved.serviceKey === serviceKey &&
      sameRouteStops(saved.stations, stations) &&
      sameRouteStation(saved.bound, bound) &&
      saved.direction === direction;
    const canKeepRide =
      sameRide &&
      pendingDepartureMatchesVisit(saved, originObservedAt) &&
      !(
        saved.firstDeparture &&
        originObservedAt != null &&
        originObservedAt > saved.firstDeparture.observedAtMs
      ) &&
      sameRouteStation(saved.station, origin) &&
      (saved.target == null || sameRouteStation(saved.target, target)) &&
      saved.correction === correction;
    nativeSensor.current.motionSub?.prepare?.(canKeepRide ? saved : null);
    if (saved && !canKeepRide) {
      // The restart guard still needs the last native time of the old visit.
      const last = discardPendingDeparture(saved);
      if (last != null) saved.timeMs = Math.max(last, saved.timeMs ?? last);
    }
    const carryTrial =
      !canKeepRide &&
      sameRide &&
      !recording &&
      store.get(arrivedAtom) &&
      saved.trial != null &&
      saved.timeMs != null
        ? saved.trial
        : null;
    if (carryTrial && saved?.timeMs != null) {
      // Keep the 24-second motion history across GPS arrivals and manual
      // station corrections while arming the restart guard for the new stop.
      carryTrial.syncStopped(saved.timeMs);
    }
    const ride = canKeepRide
      ? saved
      : {
          recording,
          serviceKey,
          requestedMotionPermission: false,
          pendingMotionPermission: null,
          awaitingHandoffSample: false,
          backgroundedWhileRunning: false,
          handoffHistory: undefined,
          trial: carryTrial,
          station: origin,
          target,
          stations,
          bound,
          direction,
          correction,
          timeMs: carryTrial ? (saved?.timeMs ?? null) : null,
          midLegStartMs: null,
          pendingMovingAnchor: null,
          awaitingMovingSpeed: false,
          retryDepartureAfter: null,
          withheldAt: undefined,
          awaitingOriginFixSince: undefined,
          movingStopAt: undefined,
          phase: (carryTrial ? 'stop' : 'waiting') as StopTrialPhase,
          recovery: new ImuStopRecovery(),
          firstDeparture: null,
          heldAtTarget: false,
          telemetryStop: {},
          pendingStopArrival: false,
          distanceInterrupted: false,
          distanceEstimator: null,
        };
    if (saved && saved !== ride && displayedLeg.current) {
      store.set(resetImuSensorDepartureAtom, displayedLeg.current);
      if (store.get(activeImuDepartureAtom)?.leg !== displayedLeg.current)
        displayedLeg.current = null;
    }
    session.current = ride;
    if (originObservedAt != null) ride.midLegStartMs = null;
    const showDeparture = (sampleMs = ride.timeMs) => {
      // A schedule refresh during the dwell must not reopen the previous run.
      if (
        store.get(rideKeyAtom) !== rideKey ||
        ride.awaitingOriginFixSince != null
      )
        return;
      // A newer stationary fix can withhold a verified mid-leg departure.
      if (
        ride.awaitingMovingSpeed &&
        (freshRailSpeed(store.get(locationAtom), Date.now()) ?? 0) <=
          MAX_STOP_SPEED_MPS
      )
        return;
      const published = store.set(showImuDepartureAtom, {
        leg,
        originGroupId: origin.groupId,
        targetVisit: target,
        etaRoute,
        etaDeparture:
          shadowEnabled && leg.etaSeconds != null
            ? (ride.firstDeparture ?? undefined)
            : undefined,
        stations,
        direction,
        bound,
      });
      ride.retryDepartureAfter =
        published === undefined && ride.firstDeparture ? sampleMs : null;
      if (published === undefined) return;
      if (published) {
        displayedLeg.current = leg;
        ride.awaitingMovingSpeed = false;
        ride.withheldAt = undefined;
        ride.awaitingOriginFixSince = undefined;
      } else if (
        ride.firstDeparture &&
        !store.get(activeImuDepartureAtom) &&
        store.get(arrivedAtom)
      ) {
        const now = Date.now();
        const speed = freshRailSpeed(store.get(locationAtom), now);
        if (speed != null && speed <= MAX_STOP_SPEED_MPS)
          ride.withheldAt ??= now;
      }
    };
    // A restart can confirm a previously held stop and start the following leg in one observation.
    if (
      ride.firstDeparture != null &&
      ride.retryDepartureAfter == null &&
      (ride.target == null ||
        (shadowEnabled &&
          leg.etaSeconds != null &&
          (displayedLeg.current?.etaSeconds !== leg.etaSeconds ||
            store.get(activeImuDepartureAtom)?.leg === displayedLeg.current)))
    )
      showDeparture();
    ride.target = target;
    const matchesVisit = () =>
      store.get(rideKeyAtom) === rideKey &&
      store.get(stationAtom) === origin &&
      store.get(stationObservationTimeAtom) === originObservedAt &&
      store.get(stationsAtom) === stations &&
      store.get(selectedDirectionAtom) === direction &&
      store.get(selectedBoundAtom) === bound &&
      store.get(manualStationCorrectionAtom) === ride.correction;
    const retryDeparture = (timeMs: number) => {
      if (
        ride.retryDepartureAfter == null ||
        timeMs <= ride.retryDepartureAfter ||
        session.current !== ride ||
        ride.phase !== 'running' ||
        !ride.firstDeparture ||
        !matchesVisit()
      )
        return;
      showDeparture(timeMs);
    };
    // arrived defaults to true before the first fix. A selected
    // origin alone is not an observed visit to the platform.
    const canStartMidLeg = () =>
      session.current === ride &&
      ride.timeMs == null &&
      !ride.firstDeparture &&
      !ride.correction &&
      (!saved || saved.serviceKey !== serviceKey || saved.timeMs == null) &&
      originObservedAt == null &&
      matchesVisit() &&
      store.get(etaAnchorAtom)?.kind !== 'DEPARTED';
    // Both sensor owners read the departure used to accept a stop in this visit.
    // The recording trial can outlive the visit or its departure after a gap.
    const guidanceLeg = {
      ...leg,
      rideKey,
      hasPendingDeparture: () => ride.retryDepartureAfter != null,
      retryDeparture,
      onFirstMotion(timeMs: number) {
        if (canStartMidLeg()) ride.midLegStartMs = timeMs;
      },
      getMidLegStartMs() {
        return session.current === ride &&
          ride.midLegStartMs != null &&
          store.get(etaAnchorAtom)?.kind !== 'DEPARTED' &&
          matchesVisit()
          ? ride.midLegStartMs
          : null;
      },
      getDepartureSensorMs() {
        return ride.firstDeparture && session.current === ride && matchesVisit()
          ? ride.firstDeparture.sensorMs
          : null;
      },
      onInvalidMotion() {
        if (session.current === ride) {
          ride.recovery = new ImuStopRecovery();
          ride.movingStopAt = undefined;
          ride.withheldAt = undefined;
          ride.awaitingOriginFixSince = undefined;
          ride.midLegStartMs = null;
        }
      },
    };
    // Reuse only the moving fix that stamped this visit's GPS departure.
    const movingDeparture = () => {
      const anchor = store.get(etaAnchorAtom);
      const fix = store.get(locationAtom);
      const speed = freshRailSpeed(fix, Date.now());
      if (
        leg.etaSeconds == null ||
        anchor?.kind !== 'DEPARTED' ||
        anchor.stationId !== origin.id ||
        originObservedAt == null ||
        anchor.observedAtMs <= originObservedAt ||
        ride.correction !== store.get(manualStationCorrectionAtom)
      )
        return null;
      if (anchor === ride.pendingMovingAnchor) return anchor;
      return fix?.timestamp === anchor.observedAtMs &&
        speed != null &&
        speed > MAX_STOP_SPEED_MPS &&
        ride.correction?.location !== fix
        ? anchor
        : null;
    };
    // Opening guidance after departure can miss the AT_STATION → DEPARTED
    // transition. Listen from waiting, without assuming any prior travel.
    // A recorded departure still has to pass movingDeparture's checks.
    const canObserveMidLeg = () =>
      matchesVisit() &&
      (movingDeparture() != null ||
        (!ride.correction && store.get(etaAnchorAtom)?.kind !== 'DEPARTED'));
    let observation: StopTrialObservation | null = null;
    const record = (
      outcome: Parameters<typeof recordImuDecision>[0]['outcome'],
      sensorMs: number,
      decision?: ExtractAtomResult<typeof applyImuArrivalWithReasonAtom>,
      visit?: ReturnType<typeof rideTrace>['context']
    ) => {
      if (!shadowEnabled) return;
      const fix = store.get(locationAtom);
      const barometer = store.get(barometerWindowAtom);
      const comparison =
        outcome === 'classifier-comparison' ? ride.comparisonStop : undefined;
      const departureMs = comparison
        ? comparison.departureMs
        : ride.firstDeparture?.sensorMs;
      const added = recordImuDecision(
        {
          originId: comparison ? comparison.originId : (origin.id ?? null),
          targetId: comparison
            ? comparison.targetId
            : (decision?.recovered?.target.id ?? target.id ?? null),
          source: recording ? 'recording' : 'sensor',
          sensorMs,
          phase:
            outcome === 'classifier-comparison'
              ? (observation?.assistedPhase ?? ride.phase)
              : ride.phase,
          outcome,
          ...(barometer &&
            (ride.phase === 'stop' ||
              decision ||
              outcome === 'classifier-comparison') && {
              barometer:
                observation?.timeMs === sensorMs && observation.barometer
                  ? observation.barometer
                  : barometer.evidence(sensorMs),
            }),
          ...(decision && { fixSpeedMps: decision.fixSpeedMps }),
          ...(decision?.holdReason && { holdReason: decision.holdReason }),
          etaSeconds: comparison
            ? comparison.etaSeconds
            : (decision?.recovered?.etaSeconds ?? leg.etaSeconds),
          elapsedSeconds:
            departureMs != null ? (sensorMs - departureMs) / 1000 : null,
          observation: observation?.timeMs === sensorMs ? observation : null,
          magneticGuidance,
          fixAccuracy: decision
            ? decision.fixAccuracy
            : (fix?.coords?.accuracy ?? null),
          fixAgeMs: decision
            ? decision.fixAgeMs
            : fix
              ? Date.now() - fix.timestamp
              : null,
        },
        ride.handoffHistory
      );
      if (added) {
        void observeRide(store, 'decision', added.atMs, {
          ...visit,
          source: added.source,
          originId: added.originId,
          targetId: added.targetId,
          sensorMs,
          outcome,
          phase: added.phase,
          departureStartMs:
            observation?.accelerationStartMs ??
            observation?.vibrationStartMs ??
            departureMs ??
            null,
          elapsedSeconds: added.elapsedSeconds,
          etaSeconds: added.etaSeconds,
          distanceM: leg.distanceM,
          holdReason: added.holdReason ?? null,
          fixAgeMs: added.fixAgeMs,
          fixAccuracy: added.fixAccuracy,
          fixSpeedMps: fix?.coords?.speed ?? null,
          probability: added.observation?.stopProbability ?? null,
        });
        scheduleImuDecision(
          added,
          comparison?.telemetryStop ?? ride.telemetryStop,
          () => store.get(telemetryEnabledAtom)
        );
      }
    };
    const applyArrival = (
      timeMs: number,
      {
        distance,
        earlyFix,
        recover,
        comparison,
      }: {
        distance?: boolean;
        earlyFix?: LocationObject;
        recover?: boolean;
        comparison?: ComparisonStop;
      } = {}
    ) => {
      const elapsed = distance
        ? undefined
        : (comparison?.elapsed ?? ride.stopElapsedSeconds);
      const recovery =
        (comparison || recover) && elapsed != null
          ? ride.recovery.forArrival(
              elapsed,
              store.get(locationAtom),
              comparison?.departure
            )
          : undefined;
      if (comparison && !recovery) return false;
      const run = recovery?.run;
      const visit = store.get(telemetryEnabledAtom)
        ? rideTrace(store).context
        : undefined;
      const decision = store.set(
        applyImuArrivalWithReasonAtom,
        context,
        recovery?.elapsed ?? elapsed,
        earlyFix,
        run
      );
      const applied = decision.holdReason === null;
      if (applied) {
        ride.recovery = new ImuStopRecovery(
          !!decision.recovered,
          comparison != null,
          decision.recovered
            ? decision.recovered.byMotion
            : ride.recovery.afterMotionRecovery
        );
        if (comparison) {
          ride.phase = 'stop';
          record('phase', timeMs, decision, visit);
        }
      }
      record(
        distance
          ? applied
            ? 'distance-arrival-applied'
            : 'distance-arrival-held'
          : applied
            ? 'arrival-applied'
            : 'arrival-held',
        timeMs,
        decision,
        visit
      );
      return applied;
    };
    const acceptStop = (timeMs: number, comparisonSensorMs?: number) => {
      const trial = recording
        ? store.get(recordedRidePhaseAtom)?.trial
        : ride.trial;
      trial?.markArrivalApplied(
        comparisonSensorMs != null
          ? { observedMs: comparisonSensorMs, acceptedMs: timeMs }
          : undefined
      );
      // Keep the 24-second sensor history and restart guard across the station change.
      session.current = {
        ...ride,
        phase: 'stop',
        movingStopAt: undefined,
        awaitingOriginFixSince: undefined,
        station: store.get(stationAtom) ?? target,
        target: null,
        midLegStartMs: null,
        firstDeparture: null,
        heldAtTarget: false,
        telemetryStop: {},
        pendingStopArrival: false,
        distanceInterrupted: false,
        distanceEstimator: null,
      };
    };
    const applyComparison = (timeMs: number, held?: ComparisonStop) => {
      if (ride.phase !== 'running' || !ride.firstDeparture || !matchesVisit())
        return;
      const active = store.get(activeImuDepartureAtom);
      if (
        !active ||
        active.etaDeparture !== ride.firstDeparture ||
        (held && !matchesRecoveryRun(held, active, context))
      )
        return;
      const run = ride.recovery.pendingRun;
      if (
        run
          ? run.kind !== 'held-stop' ||
            !matchesRecoveryRun(run, active, context)
          : !ride.recovery.followingRecovery
      )
        return;
      const comparison = held ?? {
        departure: active,
        elapsed: (timeMs - ride.firstDeparture.sensorMs) / 1000,
        sensorMs: timeMs,
      };
      if (applyArrival(timeMs, { comparison }))
        acceptStop(timeMs, comparison.sensorMs);
    };
    const checkOriginStop = () => {
      if (ride.awaitingOriginFixSince == null || !matchesVisit()) return;
      const fix = store.get(locationAtom);
      const speed = freshRailSpeed(fix, Date.now());
      if (
        fix &&
        fix.timestamp > ride.awaitingOriginFixSince &&
        speed != null &&
        speed <= MAX_STOP_SPEED_MPS &&
        isPreciseRailFix(fix.coords.accuracy) &&
        store.get(arrivedAtom) &&
        !store.get(activeImuDepartureAtom) &&
        origin.latitude != null &&
        origin.longitude != null &&
        getDistance(fix.coords, {
          latitude: origin.latitude,
          longitude: origin.longitude,
        }) < ARRIVED_MIN_THRESHOLD
      ) {
        ride.firstDeparture = null;
        ride.awaitingOriginFixSince = undefined;
        ride.pendingStopArrival = false;
        ride.awaitingStopConfirmation = false;
        ride.heldAtTarget = false;
        ride.stopElapsedSeconds = undefined;
      }
    };
    const applyPhase = (
      phase: StopTrialPhase | null,
      timeMs: number,
      confirmedAt?: NativeUpdate['confirmedAt']
    ) => {
      if (session.current !== ride) return;
      if (phase !== 'stop') {
        ride.movingStopAt = undefined;
        ride.awaitingOriginFixSince = undefined;
      }
      // A settings change is not a train restart. Discard a held assisted
      // arrival before normal motion can retry it after the fix expires.
      if (observation?.resumedUnassisted) {
        ride.movingStopAt = undefined;
        ride.comparisonStop = undefined;
        ride.recovery = new ImuStopRecovery();
        if (ride.phase === 'stop' && phase === 'running') {
          ride.pendingStopArrival = false;
          ride.heldAtTarget = false;
          ride.phase = phase;
          return;
        }
      }
      // Select the stop identity before recording either classifier.
      if (ride.phase === 'waiting' && phase === 'stop') {
        ride.midLegStartMs = null;
        ride.telemetryStop = {};
      }
      if (phase !== 'stop') ride.comparisonStop = undefined;
      if (observation?.comparisonChanged) {
        if (phase === 'stop' && !ride.comparisonStop) {
          ride.comparisonStop = {
            originId: origin.id ?? null,
            targetId: target.id ?? null,
            etaSeconds: leg.etaSeconds,
            departureMs: ride.firstDeparture?.sensorMs ?? null,
            telemetryStop: ride.telemetryStop,
          };
        }
        record('classifier-comparison', timeMs);
      }
      // Retry an eligible stop while waiting for a fresh GPS fix to expire.
      if (phase !== 'running') {
        ride.retryDepartureAfter = null;
        if (phase === 'stop') {
          // End the retry window, but keep checking for a stationary fix
          // at the origin even if it arrives after repeated stop reports.
          ride.awaitingOriginFixSince ??= ride.withheldAt;
          checkOriginStop();
        }
        ride.withheldAt = undefined;
        ride.awaitingMovingSpeed = false;
        ride.backgroundedWhileRunning = false;
      }
      if (ride.phase === 'running') {
        if (phase === 'running') retryDeparture(timeMs);
        if (ride.recovery.waitForMotion(phase, observation?.guardedRestart))
          return;
        const departure = store.get(activeImuDepartureAtom);
        ride.recovery.observeStop(
          phase,
          observation,
          timeMs,
          departure,
          ride.firstDeparture
        );
        if (phase === 'running' && observation?.recoveryStopCandidate) {
          applyComparison(timeMs);
          return;
        }
      } else if (ride.phase === 'stop' && phase === 'stop') {
        ride.recovery.observeDwell(observation?.guardedRestart);
      }
      if (phase === ride.phase && phase !== 'stop') return;
      const previousPhase = ride.phase;
      ride.phase = phase ?? 'waiting';
      if (previousPhase !== ride.phase) record('phase', timeMs);
      if (phase === 'running') {
        ride.backgroundedWhileRunning =
          AppState.currentState !== 'active' &&
          supportsBackground &&
          store.get(backgroundLocationTrackingAtom);
        if (
          previousPhase === 'stop' &&
          ride.pendingStopArrival &&
          !ride.awaitingStopConfirmation &&
          ride.heldAtTarget &&
          ride.correction === store.get(manualStationCorrectionAtom) &&
          applyArrival(timeMs)
        ) {
          session.current = {
            ...ride,
            station: target,
            target: null,
            firstDeparture: observeDeparture(
              timeMs,
              undefined,
              observation?.accelerationStartMs ?? observation?.vibrationStartMs,
              confirmedAt
            ),
            heldAtTarget: false,
            telemetryStop: {},
            pendingStopArrival: false,
            distanceInterrupted: false,
            distanceEstimator: null,
          };
          return;
        }
        const restartMs =
          observation?.accelerationStartMs ??
          observation?.vibrationStartMs ??
          timeMs;
        if (
          previousPhase === 'stop' &&
          !ride.pendingStopArrival &&
          ride.firstDeparture &&
          leg.etaSeconds != null
        ) {
          const elapsed = (restartMs - ride.firstDeparture.sensorMs) / 1000;
          if (hasReachedImuArrivalTime(leg.etaSeconds, elapsed))
            store.set(recordUnresolvedImuRestartAtom, elapsed);
        }
        ride.recovery.restart(
          previousPhase === 'stop' ? store.get(activeImuDepartureAtom) : null,
          ride.firstDeparture,
          store.get(locationAtom),
          timeMs,
          restartMs,
          observation?.guardedRestart
        );
        ride.telemetryStop = {};
        ride.pendingStopArrival = false;
        if (!ride.firstDeparture) {
          const anchor = movingDeparture();
          if (anchor) ride.midLegStartMs = null;
          ride.firstDeparture = observeDeparture(
            timeMs,
            anchor?.observedAtMs,
            observation?.accelerationStartMs ?? observation?.vibrationStartMs,
            confirmedAt
          );
        }
        ride.correction = store.get(manualStationCorrectionAtom);
        showDeparture();
      } else if (phase === 'stop' && previousPhase !== 'waiting') {
        if (ride.correction !== store.get(manualStationCorrectionAtom)) return;
        const fix = store.get(locationAtom);
        // A fresh fix still needs to identify the target uniquely before
        // the ETA window. Do not put an early IMU stop in the normal retry
        // path, which also accepts fixes that only overlap the target.
        const confirmedMidLegStop =
          previousPhase === 'running' &&
          observation?.timeMs === timeMs &&
          observation.midLegStopConfirmed &&
          ride.firstDeparture != null &&
          leg.etaSeconds != null &&
          guidanceLeg.getMidLegStartMs() != null &&
          (!fix || Date.now() - fix.timestamp > LOCATION_TIME_INTERVAL);
        if (previousPhase === 'running') {
          const coords = fix?.coords;
          const now = Date.now();
          ride.movingStopAt =
            ride.firstDeparture &&
            isFastRailFix(coords?.accuracy, freshRailSpeed(fix, now))
              ? now
              : undefined;
          ride.heldAtTarget =
            !!coords &&
            coords.accuracy != null &&
            Number.isFinite(coords.accuracy) &&
            coords.accuracy > 0 &&
            target.latitude != null &&
            target.longitude != null &&
            getDistance(coords, {
              latitude: target.latitude,
              longitude: target.longitude,
            }) <= coords.accuracy;
          // Freeze elapsed travel at the first stop, including a signal stop.
          ride.midLegStartMs = null;
          ride.stopElapsedSeconds = ride.firstDeparture
            ? (timeMs - ride.firstDeparture.sensorMs) / 1000
            : undefined;
          ride.pendingStopArrival =
            ride.firstDeparture != null &&
            leg.etaSeconds != null &&
            hasReachedImuArrivalTime(
              leg.etaSeconds,
              ride.stopElapsedSeconds ?? null
            );
          if (!ride.pendingStopArrival && !confirmedMidLegStop)
            record('before-arrival-window', timeMs);
        }
        // The departure retry must not accept an unconfirmed dwell just
        // because a stale accuracy circle covered the target at the stop.
        ride.awaitingStopConfirmation =
          ride.pendingStopArrival &&
          ride.recovery.waitForStopConfirmation(observation, timeMs, fix);
        if (ride.awaitingStopConfirmation) return;
        const earlyFix =
          !ride.pendingStopArrival &&
          ride.firstDeparture &&
          leg.etaSeconds != null &&
          fix &&
          fixConfirmsEarlyStop(
            fix,
            context,
            ride.firstDeparture.observedAtMs,
            Date.now(),
            store.get(rideGuidanceAtom)
          )
            ? fix
            : undefined;
        if (
          (ride.pendingStopArrival || earlyFix || confirmedMidLegStop) &&
          applyArrival(timeMs, {
            earlyFix,
            recover: ride.pendingStopArrival,
          })
        ) {
          acceptStop(timeMs);
        }
      } else if (phase == null || phase === 'waiting') {
        if (phase == null || previousPhase !== 'waiting')
          ride.midLegStartMs = null;
        ride.pendingStopArrival = false;
        ride.recovery = new ImuStopRecovery();
        ride.firstDeparture = null;
        if (displayedLeg.current)
          store.set(resetImuSensorDepartureAtom, displayedLeg.current);
        if (!store.get(activeImuDepartureAtom)) displayedLeg.current = null;
      }
    };
    // Rejected and out-of-order samples can rule out a missing dwell
    // without changing the location used by either sensor owner.
    const unsubscribeSampleTime = store.sub(locationSampleTimeAtom, () => {
      if (session.current !== ride) return;
      const timestamp = store.get(locationSampleTimeAtom);
      if (timestamp != null) ride.recovery.observeSampleTime(timestamp);
    });
    const observeStationFix = () => {
      const fix = store.get(locationAtom);
      if (!fix?.coords || !context.etaRoute) return;
      const age = Date.now() - fix.timestamp;
      if (!(age >= 0 && age <= LOCATION_TIME_INTERVAL)) return;
      // A precise fix can identify the platform even in the millisecond
      // of departure. Coarse fixes also need the GPS progress checks.
      const accuracy = fix.coords.accuracy;
      if (accuracy != null && accuracy >= BAD_ACCURACY_THRESHOLD) {
        if (store.get(holdingImuProgressAtom)) return;
        if (store.get(gpsRecoveryStationAtom)) {
          ride.recovery.observeStationFix(fix.timestamp);
          return;
        }
      }
      if (fixIdentifiesStation(fix, context))
        ride.recovery.observeStationFix(fix.timestamp);
    };
    // Include a current fix already present when the sensor owner subscribes.
    observeStationFix();
    // The recorder publishes phase changes, not every running sample. Capture
    // the first fresh measurement here for both sensor owners.
    const observeRecoveryFix = () => {
      if (session.current !== ride) return;
      const trial = ride.recording
        ? store.get(recordedRidePhaseAtom)?.trial
        : ride.trial;
      const motionMs = trial?.lastMotionTimeMs;
      if (ride.phase === 'stop') checkOriginStop();
      const fix = store.get(locationAtom);
      const now = Date.now();
      if (
        ride.withheldAt != null &&
        ride.phase === 'running' &&
        matchesVisit() &&
        fix &&
        fix.timestamp > ride.withheldAt &&
        now - ride.withheldAt <= LOCATION_TIME_INTERVAL &&
        isPreciseRailFix(fix.coords?.accuracy) &&
        (freshRailSpeed(fix, now) ?? 0) >= MIN_RAIL_MOVING_SPEED_MPS &&
        !store.get(activeImuDepartureAtom) &&
        store.get(arrivedAtom)
      ) {
        showDeparture();
      }
      // A second independent measurement must still show fast travel after
      // the IMU stop. Keep the original departure and its ETA deadline.
      if (ride.movingStopAt != null && ride.phase === 'stop') {
        const stoppedAt = ride.movingStopAt;
        // A fix delivered after the stop may have been measured before it.
        // Wait for a later measurement without extending the original deadline.
        if (now - stoppedAt > LOCATION_TIME_INTERVAL) {
          ride.movingStopAt = undefined;
        } else if (fix && fix.timestamp > stoppedAt) {
          // A rejection due to a newer native sample leaves the deadline intact.
          if (
            !trial ||
            motionMs == null ||
            !ride.firstDeparture ||
            !matchesVisit() ||
            !isFastRailFix(fix.coords?.accuracy, freshRailSpeed(fix, now))
          ) {
            ride.movingStopAt = undefined;
          } else if (trial.startFromMovingFix(motionMs)) {
            ride.movingStopAt = undefined;
            ride.phase = 'running';
            ride.awaitingOriginFixSince = undefined;
            ride.pendingStopArrival = false;
            ride.heldAtTarget = false;
            ride.awaitingStopConfirmation = false;
            ride.comparisonStop = undefined;
            ride.recovery = new ImuStopRecovery();
          }
        }
      }
      observeStationFix();
      const held = ride.recovery.observeFix(
        store.get(locationAtom),
        trial?.restartLookbackMs,
        motionMs
      );
      if (held && motionMs != null) applyComparison(motionMs, held);
    };
    if (recording) {
      const unsubscribeFix = store.sub(locationAtom, observeRecoveryFix);
      store.set(recordedGuidanceLegAtom, guidanceLeg);
      const applyRecordedPhase = () => {
        if (!ride.recording || session.current !== ride) return;
        const change = store.get(recordedRidePhaseAtom);
        if (
          store.get(rideKeyAtom) !== rideKey ||
          (change?.rideKey != null && change.rideKey !== rideKey)
        )
          return;
        const handoff = store.get(backgroundTrialHandoffAtom);
        if (
          !change &&
          handoff &&
          tracking &&
          supportsBackground &&
          session.current === ride
        ) {
          const captured = getLastImuShadowRecording();
          if (
            captured?.mode === 'imu' &&
            captured.endReason === 'foreground-ended'
          ) {
            ride.handoffHistory = captured.handoffDecisions ??= [];
          }
          ride.recovery = new ImuStopRecovery();
          ride.recording = false;
          ride.awaitingHandoffSample = true;
          ride.trial = handoff;
          ride.timeMs = handoff.lastMotionTimeMs;
          ride.distanceInterrupted = true;
          return;
        }
        // Resubscribing reads the last published decision again.
        if (change && ride.timeMs != null && change.timeMs <= ride.timeMs)
          return;
        observation = change?.observation ?? null;
        if (change) ride.timeMs = change.timeMs;
        applyPhase(change?.phase ?? null, change?.timeMs ?? 0);
      };
      if (!saved || ride === saved || saved.recording !== recording)
        applyRecordedPhase();
      const unsubscribePhase = store.sub(
        recordedRidePhaseAtom,
        applyRecordedPhase
      );
      const unsubscribeHandoff = store.sub(
        backgroundTrialHandoffAtom,
        applyRecordedPhase
      );
      return () => {
        unsubscribeLeg();
        unsubscribeSampleTime();
        unsubscribeFix();
        unsubscribePhase();
        unsubscribeHandoff();
        if (store.get(recordedGuidanceLegAtom) === guidanceLeg)
          store.set(recordedGuidanceLegAtom, undefined);
      };
    }

    let disposed = false;
    let started = false;
    const ensureFieldSubscription = () => {
      if (!magneticGuidance) return;
      const sensors = nativeSensor.current;
      sensors.fieldHandler = (timeMs, magnitude) => {
        if (!disposed && session.current === ride)
          ride.trial?.addField(timeMs, magnitude);
      };
      if (sensors.fieldSub || sensors.fieldStarting) return;
      const generation = sensors.fieldGeneration;
      sensors.fieldStarting = true;
      const stillValid = () =>
        nativeSensor.current.fieldGeneration === generation;
      void subscribeImuTrialField((timeMs, magnitude) => {
        if (stillValid())
          nativeSensor.current.fieldHandler?.(timeMs, magnitude);
      }, stillValid)
        .then((sub) => {
          if (stillValid()) {
            nativeSensor.current.fieldSub = sub;
          } else {
            sub?.remove();
          }
        })
        .catch(() => {
          /* Continue with motion data alone. */
        })
        .finally(() => {
          if (nativeSensor.current.fieldGeneration === generation) {
            nativeSensor.current.fieldStarting = false;
          }
        });
    };
    const bindLeg = (
      sensor: Awaited<ReturnType<typeof loadImuShadowSensor>>
    ) => {
      const midLeg = !store.get(arrivedAtom) && ride.timeMs == null;
      if (midLeg && !canObserveMidLeg()) {
        // Recovery and mode changes can rebind before the first sample.
        // Leave start() eligible for the next valid departure anchor.
        started = false;
        stopNativeSensors();
        return;
      }
      // Mid-leg observations cannot reconstruct distance traveled before subscribing.
      if (midLeg) ride.distanceInterrupted = true;
      const previousEstimator = ride.distanceEstimator;
      // A refreshed station list can resubscribe mid-leg. Integrate from the
      // same departure while the distance and timetable inputs still agree.
      if (
        !ride.distanceInterrupted &&
        leg.distanceM &&
        (ride.distanceEstimator?.leg.distanceM !== leg.distanceM ||
          ride.distanceEstimator.leg.etaSeconds !== leg.etaSeconds ||
          ride.distanceEstimator.leg.fromId !== leg.fromId ||
          ride.distanceEstimator.leg.toId !== leg.toId)
      ) {
        ride.distanceEstimator = rideEstimator(leg, undefined, store);
      } else if (!leg.distanceM || ride.distanceInterrupted) {
        ride.distanceEstimator = null;
      }
      ride.trial ??= rideTrial(undefined, store);
      const previousSub = nativeSensor.current.motionSub;
      if (!previousSub) sensor.setUpdateInterval(100);
      // For raw inputs, add the next listener before removal so Expo's
      // native EventEmitter never drops to 0 listeners (avoiding stopObserving /
      // startObserving hardware restarts between stations or route refreshes).
      const diagnostic = (entry: StopScoreDiagnostic) => {
        recordStopScore('sensor', entry);
        nativeSensor.current.monitor?.score(entry);
      };
      const current = () =>
        !disposed &&
        session.current === ride &&
        (AppState.currentState === 'active' ||
          (supportsBackground && store.get(backgroundLocationTrackingAtom)));
      type Data = Parameters<typeof readMotionSample>[0];
      const handleMotion = (data: Data) => {
        if (!current()) return;
        const sample = readMotionSample(data);
        nativeSensor.current.monitor?.input(
          sample,
          data.accelerationIncludingGravity
        );
        // Android may deliver individual sensors before the first complete sample.
        // The estimator checks the elapsed native time between complete samples.
        if (!sample || sample.rotationDegPerSecond == null) {
          ride.trial?.noteIncompleteMotion(
            getMotionSampleTimeMs(data.acceleration?.timestamp)
          );
          return;
        }
        processMotion(sample.timeMs, sample, data);
      };
      const processMotion = (
        timeMs: number,
        sample?: NonNullable<ReturnType<typeof readMotionSample>>,
        data?: Data,
        native?: NativeUpdate
      ) => {
        if (ride.timeMs != null && timeMs <= ride.timeMs) return;
        // The validated departure fix may age while the native sensors start.
        if (midLeg && ride.timeMs == null && !store.get(arrivedAtom)) {
          // A refreshed route can reach the store before React replaces its
          // listener. Leave the first sample to the matching subscription.
          if (!canObserveMidLeg()) return;
          const anchor = movingDeparture();
          if (anchor) {
            if (!native) ride.trial?.startFromMovingFix(timeMs);
            ride.firstDeparture = observeDeparture(timeMs, anchor.observedAtMs);
            ride.phase = 'running';
            const speed = freshRailSpeed(store.get(locationAtom), Date.now());
            ride.awaitingMovingSpeed =
              !store.get(activeImuDepartureAtom) &&
              speed != null &&
              speed <= MAX_STOP_SPEED_MPS;
            showDeparture(timeMs);
          }
        }
        if (ride.timeMs == null) {
          guidanceLeg.onFirstMotion(timeMs);
          ride.pendingMovingAnchor = null;
        }
        if (
          native
            ? native.gap
            : ride.timeMs != null &&
              timeMs - ride.timeMs > MAX_GAP_SECONDS * 1000
        ) {
          ride.recovery = new ImuStopRecovery();
          ride.movingStopAt = undefined;
          ride.withheldAt = undefined;
          ride.awaitingOriginFixSince = undefined;
          ride.midLegStartMs = null;
          if (ride.distanceEstimator)
            observeDistance(
              store,
              'sensor',
              ride.distanceEstimator,
              timeMs,
              ride.distanceEstimator.invalidate('sample-gap')
            );
          // Distance integration needs uninterrupted motion.
          ride.distanceEstimator = null;
          ride.distanceInterrupted = true;
          // The stop classifier rejects feature windows spanning the gap itself.
          // Keep its confirmed departure so the next stop needs no second acceleration.
          if (
            native
              ? native.reset
              : !ride.awaitingHandoffSample &&
                (ride.phase !== 'running' || AppState.currentState === 'active')
          ) {
            if (!native) ride.trial = rideTrial(undefined, store);
            ride.phase = 'waiting';
            ride.retryDepartureAfter = null;
            ride.comparisonStop = undefined;
            record('gap-reset', timeMs);
            ride.pendingStopArrival = false;
            ride.firstDeparture = null;
          }
        }
        if (ride.trial) ride.trial.guidanceLeg = guidanceLeg;
        ride.awaitingHandoffSample = false;
        ride.timeMs = timeMs;
        store.get(barometerWindowAtom)?.observeClock(timeMs);
        const decision = native
          ? native.decision
          : sample &&
            ride.trial?.step(
              sample,
              magneticGuidance,
              diagnostic,
              store.get(ridePressureAssistAtom),
              data
            );
        observation = decision ?? null;
        if (decision)
          applyPhase(
            decision.assistedPhase ?? decision.guardedRestart,
            decision.timeMs,
            native?.confirmedAt
          );
        else if (
          ride.retryDepartureAfter != null &&
          !native?.gap &&
          (native || ride.trial?.lastMotionTimeMs === timeMs)
        )
          retryDeparture(timeMs);
        if (session.current === ride && ride.distanceEstimator) {
          const estimate = sample
            ? ride.distanceEstimator.step(sample, performance.now())
            : native?.estimate;
          if (estimate) {
            observeDistance(
              store,
              'sensor',
              ride.distanceEstimator,
              timeMs,
              estimate
            );
            if (
              estimate.arrivalCandidate &&
              applyArrival(timeMs, { distance: true })
            )
              session.current = null;
          }
        }
        // React Native Android pauses Choreographer-driven JS timers while backgrounded.
        // Drive the ETA approach deadline from incoming sensor samples as well.
        if (shadowEnabled && session.current === ride) {
          const activeDeparture = store.get(activeImuDepartureAtom);
          const cached = etaDeadline.current;
          if (
            activeDeparture?.etaDeparture &&
            !activeDeparture.etaApproaching &&
            (cached?.departure !== activeDeparture ||
              (cached.at != null && monotonicNow() >= cached.at))
          ) {
            const at = checkEta(store, activeDeparture, monotonicNow());
            etaDeadline.current = { departure: activeDeparture, at };
          }
        }
      };
      nativeSensor.current.monitor ??= observeMotion(store, 'sensor');
      const stream = startNativeRide(
        {
          owner: ride,
          originObservedAt,
          monitor: nativeSensor.current.monitor,
          store,
          trial: ride.trial,
          distance: ride.distanceEstimator,
          leg: guidanceLeg,
          magnetic: magneticGuidance,
          previousMs: ride.timeMs,
          moving: midLeg && movingDeparture() != null,
          startMidLeg: canStartMidLeg(),
          current,
          diagnostic,
          keepGap: () =>
            ride.awaitingHandoffSample ||
            (ride.phase === 'running' && AppState.currentState !== 'active'),
          wakeAfterMs: () => {
            // The first complete sample disarms the one-shot handoff exception,
            // even if neither model reports a change of phase.
            if (ride.awaitingHandoffSample || ride.retryDepartureAfter != null)
              return 0;
            const cached = etaDeadline.current;
            const active = store.get(activeImuDepartureAtom);
            if (
              !shadowEnabled ||
              !active?.etaDeparture ||
              active.etaApproaching
            )
              return null;
            if (cached?.departure !== active) return 0;
            return cached.at == null
              ? null
              : Math.max(0, cached.at - monotonicNow());
          },
          resume: () => {
            if (
              !disposed &&
              session.current === ride &&
              nativeSensor.current.motionSub === stream
            )
              bindLeg(sensor);
          },
          retry: (data, completed) => {
            if (completed === undefined) {
              handleMotion(data);
              return;
            }
            const sample = readMotionSample(data);
            if (!sample || sample.rotationDegPerSecond == null) return;
            if (completed?.invalid) guidanceLeg.onInvalidMotion();
            processMotion(
              sample.timeMs,
              sample,
              data,
              completed ?? {
                timeMs: sample.timeMs,
                decision: null,
                gap: false,
                reset: false,
              }
            );
          },
          accept: (update) =>
            processMotion(update.timeMs, undefined, undefined, update),
          clock: (time) => {
            ride.timeMs = Math.max(time, ride.timeMs ?? time);
          },
        },
        previousSub
      );
      if (stream) stopFieldSensor();
      else ensureFieldSubscription();
      const nextSub =
        stream ?? sensor.addListener(onMotion(store, handleMotion));
      nativeSensor.current.motionModule = sensor;
      nativeSensor.current.motionSub = nextSub;
      if (previousSub !== nextSub) previousSub?.remove();
      recordStopScore('sensor', {
        kind: 'subscription',
        previousSensorMs: ride.timeMs,
        stationListChanged:
          lastSubscribedStations.current === null
            ? null
            : stations !== lastSubscribedStations.current,
        distanceEstimator: ride.distanceInterrupted
          ? 'interrupted'
          : !ride.distanceEstimator
            ? 'no-distance'
            : ride.distanceEstimator === previousEstimator
              ? 'retained'
              : 'new',
      });
      lastSubscribedStations.current = stations;
    };
    const start = async () => {
      if (started) return;
      if (!store.get(arrivedAtom) && ride.timeMs == null) {
        ride.pendingMovingAnchor = movingDeparture();
        if (!canObserveMidLeg()) {
          stopNativeSensors();
          return;
        }
      }
      started = true;
      if (nativeSensor.current.motionSub && nativeSensor.current.motionModule) {
        bindLeg(nativeSensor.current.motionModule);
        return;
      }
      try {
        const sensor = await loadImuShadowSensor();
        if (disposed) return;
        const available = await sensor.isAvailableAsync();
        if (disposed) return;
        if (!available) {
          started = false;
          void observeRide(store, 'motion', Date.now(), {
            source: 'sensor',
            event: 'unavailable',
          });
          return;
        }
        if (Platform.OS !== 'android') {
          // A new leg can start while locked. Only ask for a new grant in the foreground.
          let { granted } = await sensor.getPermissionsAsync();
          if (disposed) return;
          if (!granted) {
            if (
              !ride.requestedMotionPermission &&
              AppState.currentState === 'active'
            ) {
              ride.requestedMotionPermission = true;
              ride.pendingMotionPermission = sensor
                .requestPermissionsAsync()
                .then((result) => result.granted)
                .catch(() => {
                  ride.requestedMotionPermission = false;
                  return false;
                })
                .finally(() => {
                  ride.pendingMotionPermission = null;
                });
            }
            granted = (await ride.pendingMotionPermission) ?? false;
          }
          if (!disposed && !granted)
            void observeRide(store, 'motion', Date.now(), {
              source: 'sensor',
              event: 'permission',
            });
          if (disposed || !granted) {
            started = false;
            return;
          }
        }
        bindLeg(sensor);
      } catch {
        started = false;
        if (!disposed)
          void observeRide(store, 'motion', Date.now(), {
            source: 'sensor',
            event: 'error',
          });
      }
    };
    const unsubscribeMode = store.get(rideGuidanceAtom).onModeChange(() => {
      // Finish the current input before a failed bridge rebinds its owner.
      void Promise.resolve().then(() => {
        const sensor = nativeSensor.current.motionModule;
        if (
          !disposed &&
          session.current === ride &&
          started &&
          sensor &&
          nativeSensor.current.motionSub
        )
          bindLeg(sensor);
      });
    });
    void start();
    const unsubscribe = store.sub(arrivedAtom, () => void start());
    const unsubscribeSpeed = store.sub(locationAtom, () => {
      observeRecoveryFix();
      if (
        ride.awaitingMovingSpeed &&
        session.current === ride &&
        ride.phase === 'running' &&
        matchesVisit()
      )
        showDeparture();
    });
    const unsubscribeAnchor = store.sub(etaAnchorAtom, () => void start());
    const appStateSubscription = AppState.addEventListener(
      'change',
      (state) => {
        if (state !== 'active') {
          if (
            supportsBackground &&
            store.get(backgroundLocationTrackingAtom) &&
            session.current === ride &&
            ride.phase === 'running'
          ) {
            ride.backgroundedWhileRunning = true;
          }
          nativeSensor.current.motionSub?.context?.();
          return;
        }
        if (
          session.current === ride &&
          ride.phase === 'running' &&
          ride.backgroundedWhileRunning
        ) {
          ride.awaitingHandoffSample = true;
        }
        ride.backgroundedWhileRunning = false;
        nativeSensor.current.motionSub?.context?.();
        void start();
      }
    );
    return () => {
      appStateSubscription.remove();
      disposed = true;
      unsubscribeMode();
      unsubscribe();
      unsubscribeLeg();
      unsubscribeSampleTime();
      unsubscribeAnchor();
      unsubscribeSpeed();
    };
  }, [
    enabled,
    recording,
    magneticGuidance,
    shadowEnabled,
    route,
    travelsInStoredOrder,
    origin,
    originObservedAt,
    rideKey,
    serviceKey,
    appTarget,
    bound,
    direction,
    stations,
    store,
    supportsBackground,
    correction,
    tracking,
    stopFieldSensor,
    stopNativeSensors,
  ]);
  return null;
};
