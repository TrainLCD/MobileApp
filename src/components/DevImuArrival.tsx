import { useIsFocused } from '@react-navigation/native';
import { requireOptionalNativeModule } from 'expo';
import getDistance from 'geolib/es/getDistance';
import {
  type ExtractAtomResult,
  type ExtractAtomValue,
  useAtomValue,
  useStore,
} from 'jotai';
import { useEffect, useMemo, useRef } from 'react';
import { AppState, Platform } from 'react-native';
import { type Station, TransportType } from '~/@types/graphql';
import { useEstimateArrivalTimesRoute } from '~/hooks/useEstimateArrivalTimesRoute';
import { useIsAppActive } from '~/hooks/useIsAppActive';
import { useNextStation } from '~/hooks/useNextStation';
import { BarometerStop } from '~/lib/barometerStop';
import {
  buildLeg,
  hasReachedImuArrivalTime,
  ImuShadowEstimator,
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
  ImuStopTrial,
  StopTrialObservation,
  StopTrialPhase,
} from '~/lib/imuStopTrial';
import { getTrackDistance } from '~/lib/trackDistances';
import type { LineDirection } from '~/models/Bound';
import { applyImuArrivalWithReasonAtom } from '~/store/atoms/imuArrival';
import {
  backgroundTrialHandoffAtom,
  barometerGuidanceAtom,
  imuMagneticGuidanceAtom,
  imuRecordingActiveAtom,
  imuShadowEnabledAtom,
  recordedGuidanceLegAtom,
  recordedRidePhaseAtom,
} from '~/store/atoms/imuShadow';
import {
  backgroundLocationTrackingAtom,
  locationAtom,
} from '~/store/atoms/location';
import { manualStationCorrectionAtom } from '~/store/atoms/manualStationCorrection';
import { autoModeEnabledAtom } from '~/store/atoms/navigation';
import {
  activeImuDepartureAtom,
  arrivedAtom,
  clearImuDepartureAtom,
  type ImuLegContext,
  markImuEtaApproachAtom,
  resetImuSensorDepartureAtom,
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
import { approachLeadMinutes } from '~/utils/etaFallback';
import {
  recordImuDecision,
  recordStopScore,
  type TimedImuDecision,
} from '~/utils/imuDecisionDiagnostics';
import {
  type ImuTelemetryStop,
  scheduleImuDecision,
} from '~/utils/imuDecisionTelemetry';
import { getTimetableService } from '~/utils/isPass';
import { monotonicNow } from '~/utils/monotonicNow';

const recordSensorScore = (entry: Parameters<typeof recordStopScore>[1]) =>
  recordStopScore('sensor', entry);

const observeDeparture = (sensorMs: number) => ({
  sensorMs,
  observedAtMs: Date.now(),
  clockMs: monotonicNow(),
});

export const EnabledImuArrival = () => {
  const enabled = useAtomValue(imuShadowEnabledAtom);
  return enabled ? <DevImuArrival /> : null;
};

export const DevImuArrival = () => {
  const nativeMotion = useMemo(
    () =>
      Platform.OS === 'android'
        ? requireOptionalNativeModule<{
            setRideBackgroundEnabled?: (enabled: boolean) => void;
          }>('ExponentDeviceMotion')
        : null,
    []
  );
  const supportsBackground =
    Platform.OS === 'ios' || !!nativeMotion?.setRideBackgroundEnabled;
  const store = useStore();
  const origin = useAtomValue(stationAtom);
  const originObservedAt = useAtomValue(stationObservationTimeAtom);
  // The displayed stop list can combine separately numbered stations in one group.
  const appTarget = useNextStation(true, origin ?? undefined, undefined, true);
  const stations = useAtomValue(stationsAtom);
  const direction = useAtomValue(selectedDirectionAtom);
  const bound = useAtomValue(selectedBoundAtom);
  const simulation = useAtomValue(autoModeEnabledAtom);
  const recording = useAtomValue(imuRecordingActiveAtom);
  const barometerGuidance = useAtomValue(barometerGuidanceAtom);
  const pressure = useRef<BarometerStop | null>(null);
  const magneticGuidance = useAtomValue(imuMagneticGuidanceAtom);
  const shadowEnabled = useAtomValue(imuShadowEnabledAtom);
  const active = useIsAppActive();
  const focused = useIsFocused();
  const correction = useAtomValue(manualStationCorrectionAtom);
  const tracking = useAtomValue(backgroundLocationTrackingAtom);
  const onRideScreen = focused && !simulation;
  const departure = useAtomValue(activeImuDepartureAtom);
  useEffect(() => {
    if (!shadowEnabled) {
      if (departure?.etaDeparture)
        store.set(clearImuDepartureAtom, departure.leg);
      return;
    }
    const etaSeconds = departure?.leg.etaSeconds;
    if (
      departure?.etaDeparture == null ||
      departure.etaApproaching ||
      etaSeconds == null
    )
      return;
    const leadMs = approachLeadMinutes(etaSeconds / 60) * 60_000;
    const delay =
      departure.etaDeparture.clockMs +
      etaSeconds * 1000 -
      leadMs -
      monotonicNow();
    const approach = () => store.set(markImuEtaApproachAtom, departure);
    if (delay <= 0) {
      approach();
      return;
    }
    const timer = setTimeout(approach, delay);
    return () => clearTimeout(timer);
  }, [departure, shadowEnabled, store]);

  const lastSubscribedStations = useRef<Station[] | null>(null);
  const displayedLeg = useRef<Leg | null>(null);
  const session = useRef<{
    recording: boolean;
    requestedMotionPermission: boolean;
    pendingMotionPermission: Promise<boolean> | null;
    awaitingHandoffSample: boolean;
    handoffHistory: TimedImuDecision[] | undefined;
    trial: ImuStopTrial | null;
    station: Station;
    target: Station | null;
    stations: Station[];
    bound: Station;
    direction: LineDirection;
    correction: ExtractAtomValue<typeof manualStationCorrectionAtom>;
    timeMs: number | null;
    phase: StopTrialPhase;
    firstDeparture: ReturnType<typeof observeDeparture> | null;
    telemetryStop: ImuTelemetryStop;
    pendingStopArrival: boolean;
    heldAtTarget: boolean;
    stopElapsedSeconds?: number;
    distanceInterrupted: boolean;
    distanceEstimator: ImuShadowEstimator | null;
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
  useEffect(() => {
    if (!enabled || !shadowEnabled || !barometerGuidance) return;
    const detector = new BarometerStop();
    pressure.current = detector;
    let subscription: { remove(): void } | undefined;
    const start = async () => {
      const { Barometer } =
        require('expo-sensors') as typeof import('expo-sensors');
      if (
        !(await Barometer.isAvailableAsync()) ||
        pressure.current !== detector
      )
        return;
      Barometer.setUpdateInterval(1000);
      subscription = Barometer.addListener(({ timestamp, pressure: hPa }) => {
        if (pressure.current === detector) detector.add(timestamp * 1000, hPa);
      });
    };
    void start().catch(() => {
      /* Motion guidance also works without pressure. */
    });
    return () => {
      pressure.current = null;
      subscription?.remove();
    };
  }, [enabled, shadowEnabled, barometerGuidance]);
  const { route, travelsInStoredOrder } = useEstimateArrivalTimesRoute({
    skip: !enabled,
  });

  useEffect(() => {
    if (
      !enabled ||
      recording ||
      !tracking ||
      !nativeMotion?.setRideBackgroundEnabled
    )
      return;
    nativeMotion.setRideBackgroundEnabled(true);
    return () => nativeMotion.setRideBackgroundEnabled?.(false);
  }, [enabled, recording, tracking, nativeMotion]);

  useEffect(() => {
    if (
      !enabled ||
      !origin ||
      !appTarget ||
      !bound ||
      !direction ||
      appTarget.id == null ||
      origin.id == null
    )
      return;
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
      if (startIndex == null) return;
      const segment = buildLeg(
        route.stops,
        startIndex,
        getTrackDistance,
        service
      );
      if (!segment) return;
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
    )
      return;

    const context = { origin, target, stations, direction, bound, etaRoute };
    const saved = session.current;
    const ride =
      saved &&
      saved.recording === recording &&
      !(
        saved.firstDeparture &&
        originObservedAt != null &&
        originObservedAt > saved.firstDeparture.observedAtMs
      ) &&
      sameRouteStation(saved.station, origin) &&
      (saved.target == null || sameRouteStation(saved.target, target)) &&
      sameRouteStops(saved.stations, stations) &&
      sameRouteStation(saved.bound, bound) &&
      saved.direction === direction &&
      saved.correction === correction
        ? saved
        : {
            recording,
            requestedMotionPermission: false,
            pendingMotionPermission: null,
            awaitingHandoffSample: false,
            handoffHistory: undefined,
            trial: null,
            station: origin,
            target,
            stations,
            bound,
            direction,
            correction,
            timeMs: null,
            phase: 'waiting' as StopTrialPhase,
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
    const showDeparture = () => {
      if (
        store.set(showImuDepartureAtom, {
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
        })
      )
        displayedLeg.current = leg;
    };
    // A restart can confirm a previously held stop and start the following leg in one observation.
    if (
      ride.firstDeparture != null &&
      (ride.target == null ||
        (shadowEnabled &&
          leg.etaSeconds != null &&
          (displayedLeg.current?.etaSeconds !== leg.etaSeconds ||
            store.get(activeImuDepartureAtom)?.leg === displayedLeg.current)))
    )
      showDeparture();
    ride.target = target;
    let observation: StopTrialObservation | null = null;
    const record = (
      outcome: Parameters<typeof recordImuDecision>[0]['outcome'],
      sensorMs: number,
      decision?: ExtractAtomResult<typeof applyImuArrivalWithReasonAtom>
    ) => {
      if (!shadowEnabled) return;
      const fix = store.get(locationAtom);
      const added = recordImuDecision(
        {
          originId: origin.id ?? null,
          targetId: target.id ?? null,
          source: recording ? 'recording' : 'sensor',
          sensorMs,
          phase: ride.phase,
          outcome,
          ...(decision && { fixSpeedMps: decision.fixSpeedMps }),
          ...(decision?.holdReason && { holdReason: decision.holdReason }),
          etaSeconds: leg.etaSeconds,
          elapsedSeconds: ride.firstDeparture
            ? (sensorMs - ride.firstDeparture.sensorMs) / 1000
            : null,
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
      if (added)
        scheduleImuDecision(added, ride.telemetryStop, () =>
          store.get(telemetryEnabledAtom)
        );
    };
    const applyArrival = (timeMs: number, distance = false) => {
      // Keep the original stop time for the ETA guard while awaiting a retry.
      if (
        !distance &&
        store.get(barometerGuidanceAtom) &&
        pressure.current?.indicatesMotion(timeMs)
      )
        return false;
      const decision = store.set(
        applyImuArrivalWithReasonAtom,
        context,
        distance ? undefined : ride.stopElapsedSeconds
      );
      const applied = decision.holdReason === null;
      record(
        distance
          ? applied
            ? 'distance-arrival-applied'
            : 'distance-arrival-held'
          : applied
            ? 'arrival-applied'
            : 'arrival-held',
        timeMs,
        decision
      );
      return applied;
    };
    const applyPhase = (phase: StopTrialPhase | null, timeMs: number) => {
      // Retry an eligible stop while waiting for a fresh GPS fix to expire.
      if (
        session.current !== ride ||
        (phase === ride.phase && phase !== 'stop')
      )
        return;
      const previousPhase = ride.phase;
      ride.phase = phase ?? 'waiting';
      // A distance-based arrival can already be held on this run before the classifier stops.
      if (previousPhase === 'waiting' && ride.phase === 'stop')
        ride.telemetryStop = {};
      if (previousPhase !== ride.phase) record('phase', timeMs);
      if (phase === 'running') {
        if (
          previousPhase === 'stop' &&
          ride.pendingStopArrival &&
          ride.heldAtTarget &&
          ride.correction === store.get(manualStationCorrectionAtom) &&
          applyArrival(timeMs)
        ) {
          session.current = {
            ...ride,
            station: target,
            target: null,
            firstDeparture: observeDeparture(timeMs),
            heldAtTarget: false,
            telemetryStop: {},
            pendingStopArrival: false,
            distanceInterrupted: false,
            distanceEstimator: null,
          };
          return;
        }
        ride.telemetryStop = {};
        ride.pendingStopArrival = false;
        ride.firstDeparture ??= observeDeparture(timeMs);
        ride.correction = store.get(manualStationCorrectionAtom);
        showDeparture();
      } else if (phase === 'stop' && previousPhase !== 'waiting') {
        if (ride.correction !== store.get(manualStationCorrectionAtom)) return;
        if (previousPhase === 'running') {
          const coords = store.get(locationAtom)?.coords;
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
          // Time spent stopped must not qualify an early signal stop as an arrival.
          ride.stopElapsedSeconds = ride.firstDeparture
            ? (timeMs - ride.firstDeparture.sensorMs) / 1000
            : undefined;
          ride.pendingStopArrival =
            ride.firstDeparture != null &&
            leg.etaSeconds != null &&
            hasReachedImuArrivalTime(
              leg.etaSeconds,
              (timeMs - ride.firstDeparture.sensorMs) / 1000
            );
          if (!ride.pendingStopArrival) record('before-arrival-window', timeMs);
        }
        if (ride.pendingStopArrival && applyArrival(timeMs)) {
          // Keep the 24-second sensor history and restart guard across the station change.
          session.current = {
            ...ride,
            station: target,
            target: null,
            firstDeparture: null,
            heldAtTarget: false,
            telemetryStop: {},
            pendingStopArrival: false,
            distanceInterrupted: false,
            distanceEstimator: null,
          };
        }
      } else if (phase == null || phase === 'waiting') {
        ride.pendingStopArrival = false;
        ride.firstDeparture = null;
        if (displayedLeg.current)
          store.set(resetImuSensorDepartureAtom, displayedLeg.current);
        if (!store.get(activeImuDepartureAtom)) displayedLeg.current = null;
      }
    };
    if (recording) {
      store.set(recordedGuidanceLegAtom, leg);
      const applyRecordedPhase = () => {
        const change = store.get(recordedRidePhaseAtom);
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
      const unsubscribe = store.sub(recordedRidePhaseAtom, applyRecordedPhase);
      return () => {
        unsubscribe();
        if (store.get(recordedGuidanceLegAtom) === leg)
          store.set(recordedGuidanceLegAtom, undefined);
      };
    }

    let disposed = false;
    let started = false;
    let fieldSubscription: { remove(): void } | null = null;
    let subscription: { remove(): void } | undefined;
    const start = async () => {
      if (started || (!store.get(arrivedAtom) && ride.timeMs == null)) return;
      started = true;
      try {
        const sensor = await loadImuShadowSensor();
        if (disposed) return;
        const available = await sensor.isAvailableAsync();
        if (disposed || !available) return;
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
          if (disposed || !granted) {
            started = false;
            return;
          }
        }
        if (!store.get(arrivedAtom) && ride.timeMs == null) {
          started = false;
          return;
        }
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
          ride.distanceEstimator = new ImuShadowEstimator(leg);
        } else if (!leg.distanceM || ride.distanceInterrupted) {
          ride.distanceEstimator = null;
        }
        const { ImuStopTrial: Trial } =
          require('~/lib/imuStopTrial') as typeof import('~/lib/imuStopTrial');
        ride.trial ??= new Trial();
        if (magneticGuidance) {
          const active = () => !disposed && session.current === ride;
          void subscribeImuTrialField((timeMs, magnitude) => {
            if (active()) ride.trial?.addField(timeMs, magnitude);
          }, active)
            .then((subscription) => {
              if (active()) fieldSubscription = subscription;
              else subscription?.remove();
            })
            .catch(() => {
              /* Continue with motion data alone. */
            });
        }
        sensor.setUpdateInterval(100);
        subscription = sensor.addListener((data) => {
          if (
            disposed ||
            session.current !== ride ||
            (AppState.currentState !== 'active' &&
              !(
                supportsBackground && store.get(backgroundLocationTrackingAtom)
              ))
          )
            return;
          const sample = readMotionSample(data);
          // Android may deliver individual sensors before the first complete sample.
          // The estimator checks the elapsed native time between complete samples.
          if (
            !sample ||
            sample.rotationDegPerSecond == null ||
            (ride.timeMs != null && sample.timeMs <= ride.timeMs)
          )
            return;
          if (
            ride.timeMs != null &&
            sample.timeMs - ride.timeMs > MAX_GAP_SECONDS * 1000
          ) {
            // Distance integration needs uninterrupted motion.
            ride.distanceEstimator = null;
            ride.distanceInterrupted = true;
            // The stop classifier rejects feature windows spanning the gap itself.
            // Keep its confirmed departure so the next stop needs no second acceleration.
            if (
              ride.phase !== 'running' ||
              !(
                ride.awaitingHandoffSample || AppState.currentState !== 'active'
              )
            ) {
              ride.trial = new Trial();
              ride.phase = 'waiting';
              record('gap-reset', sample.timeMs);
              ride.pendingStopArrival = false;
              ride.firstDeparture = null;
            }
          }
          if (ride.trial) ride.trial.guidanceLeg = leg;
          ride.awaitingHandoffSample = false;
          ride.timeMs = sample.timeMs;
          const decision = ride.trial?.step(
            sample,
            magneticGuidance,
            recordSensorScore
          );
          observation = decision ?? null;
          if (decision) applyPhase(decision.guardedRestart, decision.timeMs);
          if (
            session.current === ride &&
            ride.distanceEstimator?.step(sample, performance.now())
              .arrivalCandidate &&
            applyArrival(sample.timeMs, true)
          )
            session.current = null;
        });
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
      } catch {
        // Native motion can be unavailable on an existing JS-only build.
      }
    };
    void start();
    const unsubscribe = store.sub(arrivedAtom, () => void start());
    const appStateSubscription = AppState.addEventListener(
      'change',
      (state) => {
        if (state === 'active') void start();
      }
    );
    return () => {
      appStateSubscription.remove();
      disposed = true;
      unsubscribe();
      fieldSubscription?.remove();
      subscription?.remove();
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
    appTarget,
    bound,
    direction,
    stations,
    store,
    supportsBackground,
    correction,
    tracking,
  ]);
  return null;
};
