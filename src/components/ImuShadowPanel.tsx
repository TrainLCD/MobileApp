import { useIsFocused } from '@react-navigation/native';
import * as Application from 'expo-application';
import * as Battery from 'expo-battery';
import { useAtomValue, useStore } from 'jotai';
import { useEffect, useMemo, useRef, useState } from 'react';
import { AppState, Platform, Pressable, StyleSheet, View } from 'react-native';
import Typography from '~/components/Typography';
import { useEstimateArrivalTimesRoute } from '~/hooks/useEstimateArrivalTimesRoute';
import { useThreshold } from '~/hooks/useThreshold';
import type { RideEstimator, RideTrial } from '~/lib/imuParity';
import { rideEstimator, rideTrial } from '~/lib/imuRust';
import {
  buildLeg,
  type Estimate,
  getMotionSampleTimeMs,
  MAX_GAP_SECONDS,
  type RouteStop,
} from '~/lib/imuShadow';
import {
  getLastImuShadowRecording,
  getLocationArrivalStationId,
  isManualCorrectionActive,
  type Recording,
  rememberFinalBatteryObservation,
  rememberImuShadowRecording,
} from '~/lib/imuShadowRecording';
import {
  loadImuShadowSensor,
  readMotionSample,
  subscribeImuTrialField,
} from '~/lib/imuShadowSensor';
import type { StopTrialObservation, StopTrialPhase } from '~/lib/imuStopTrial';
import { onMotion } from '~/lib/rideGuidance/timing';
import { getTrackDistance } from '~/lib/trackDistances';
import { lastActualLabelAtom } from '~/store/atoms/actualLabel';
import { etaAnchorAtom } from '~/store/atoms/etaFallback';
import {
  backgroundTrialHandoffAtom,
  imuMagneticGuidanceAtom,
  imuRecordingActiveAtom,
  recordedGuidanceLegAtom,
  recordedRidePhaseAtom,
  ridePressureAssistAtom,
  shadowRecordingActiveAtom,
} from '~/store/atoms/imuShadow';
import {
  backgroundLocationTrackingAtom,
  locationAtom,
  rawLocationAtom,
} from '~/store/atoms/location';
import { manualStationCorrectionAtom } from '~/store/atoms/manualStationCorrection';
import { autoModeEnabledAtom } from '~/store/atoms/navigation';
import {
  arrivedAtom,
  currentStationVisitAtom,
  displayArrivedAtom,
  resetImuSensorDepartureAtom,
  rideKeyAtom,
  selectedBoundAtom,
  selectedDirectionAtom,
  showImuDepartureAtom,
  stationAtom,
  stationObservationTimeAtom,
  stationsAtom,
} from '~/store/atoms/station';
import { isJapanese, translate } from '~/translation';
import { getEtaPhaseNow } from '~/utils/etaPhaseNow';
import { exportImuShadow } from '~/utils/exportImuShadow';
import { recordStopScore } from '~/utils/imuDecisionDiagnostics';
import { getTimetableService } from '~/utils/isPass';
import { observeDistance, observeMotion } from '~/utils/motionObservation';
import { observeRide } from '~/utils/rideObservation';
import { getTelemetryEventContext } from '~/utils/telemetryEvents';
import { ImuMarkUndo } from './ImuMarkUndo';

type Subscription = { remove(): void };
const MAX_DURATION_MS = 30 * 60 * 1000;
const MAX_MOTION_SAMPLES = 20_000;

const trialPhaseLabel = (phase: StopTrialPhase) => {
  if (phase === 'running') return translate('imuRunning');
  if (phase === 'stop') return translate('imuStopCandidate');
  return translate('imuWaitingForDeparture');
};

const styles = StyleSheet.create({
  root: {
    alignSelf: 'stretch',
    backgroundColor: 'rgba(9, 14, 28, 0.7)',
    borderColor: 'rgba(255,255,255,0.18)',
    borderWidth: 1,
    borderRadius: 16,
    padding: 8,
    gap: 5,
  },
  text: { color: '#FFFFFF', fontSize: 11 },
  metricLabel: { color: 'rgba(199, 210, 254, 0.72)', fontSize: 9 },
  metricValue: { color: '#f8fafc', fontSize: 15, fontWeight: '700' },
  metrics: { flexDirection: 'row', gap: 8 },
  metric: { flex: 1, gap: 3 },
  button: { backgroundColor: '#364657', borderRadius: 4, padding: 6 },
  disabled: { opacity: 0.4 },
  buttons: { flexDirection: 'row', flexWrap: 'wrap', gap: 4 },
});

const Action = ({
  text,
  onPress,
  disabled = false,
}: {
  text: string;
  onPress: () => void;
  disabled?: boolean;
}) => (
  <Pressable
    accessibilityRole="button"
    accessibilityState={{ disabled }}
    disabled={disabled}
    onPress={onPress}
    style={[styles.button, disabled && styles.disabled]}
  >
    <Typography style={styles.text}>{text}</Typography>
  </Pressable>
);

/** Opt-in ride recording and departure display. */
export const ImuShadowPanel = () => {
  const store = useStore();
  const focused = useIsFocused();
  const autoMode = useAtomValue(autoModeEnabledAtom);
  const bound = useAtomValue(selectedBoundAtom);
  const direction = useAtomValue(selectedDirectionAtom);
  const stations = useAtomValue(stationsAtom);
  const currentStation = useAtomValue(stationAtom);
  const observedAt = useAtomValue(stationObservationTimeAtom);
  const arrived = useAtomValue(arrivedAtom);
  const [foreground, setForeground] = useState(
    AppState.currentState === 'active'
  );
  const { route, travelsInStoredOrder } = useEstimateArrivalTimesRoute({
    skip: autoMode,
  });
  const { arrivedThreshold } = useThreshold();
  const arrivedThresholdRef = useRef(arrivedThreshold);
  useEffect(() => {
    arrivedThresholdRef.current = arrivedThreshold;
  }, [arrivedThreshold]);
  const stops: readonly RouteStop[] = route?.stops ?? [];
  const routeKey = useMemo(
    () =>
      JSON.stringify([
        bound?.id,
        direction,
        route?.id,
        stops,
        travelsInStoredOrder,
        stations.map((s) => [s.id, s.groupId, s.stopCondition]),
      ]),
    [bound?.id, direction, route?.id, stops, travelsInStoredOrder, stations]
  );
  const [startIndex, setStartIndex] = useState<number | null>(null);
  const [running, setRunning] = useState(false);
  const [starting, setStarting] = useState(false);
  const [message, setMessage] = useState('');
  const [estimate, setEstimate] = useState<Estimate | null>(null);
  const [displayLeg, setDisplayLeg] = useState<
    Recording['legs'][number]['leg'] | null
  >(null);
  const [collapsed, setCollapsed] = useState(false);
  const [departureMarked, setDepartureMarked] = useState(false);
  const [arrivalMarked, setArrivalMarked] = useState(false);
  const arrivalMarkedAtRef = useRef<number | null>(null);
  const departureRecordedRef = useRef(false);
  const legRideKeyRef = useRef<symbol | null>(null);
  const originAliasIdsRef = useRef(new Set<number>());
  const [autoAttempted, setAutoAttempted] = useState(false);
  const recordingRef = useRef<Recording | null>(null);
  const trialRef = useRef<RideTrial | null>(null);
  const estimatorRef = useRef<RideEstimator | null>(null);
  const monitor = useRef<ReturnType<typeof observeMotion> | null>(null);
  const subscriptionRef = useRef<Subscription | null>(null);
  const fieldSubscription = useRef<Subscription | null>(null);
  const [trialOutput, setTrialOutput] = useState<StopTrialObservation | null>(
    null
  );
  const [trialMotionFresh, setTrialMotionFresh] = useState(false);
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const lastCandidateRef = useRef(false);
  const generationRef = useRef(0);
  const nextIndexRef = useRef(-1);
  const activeRouteKeyRef = useRef<string | null>(null);

  const readReference = (atMs: number) => {
    const raw = store.get(rawLocationAtom);
    const filtered = store.get(locationAtom);
    const station = store.get(stationAtom);
    const arrived = store.get(arrivedAtom);
    const legStartedAtMs = recordingRef.current?.legs.at(-1)?.startedAtMs;
    return {
      stationId: station?.id ?? null,
      arrived,
      locationArrivalStationId:
        legStartedAtMs == null || arrivedThresholdRef.current == null
          ? null
          : getLocationArrivalStationId({
              raw,
              filtered,
              station,
              arrived,
              manualCorrection: isManualCorrectionActive(
                store.get(manualStationCorrectionAtom),
                filtered,
                store.get(stationsAtom)
              ),
              arrivedThreshold: arrivedThresholdRef.current,
              atMs,
              legStartedAtMs,
            }),
      rawLocationTimeMs: raw?.timestamp ?? null,
      rawAccuracyM: raw?.coords.accuracy ?? null,
      rawSpeedMps: raw?.coords.speed ?? null,
      filteredLocationTimeMs: filtered?.timestamp ?? null,
      etaPhase: getEtaPhaseNow(atMs),
      etaAnchor: store.get(etaAnchorAtom),
    };
  };

  const recordBattery = async (recording: Recording) => {
    const atMs = Date.now();
    try {
      const [level, state] = await Promise.all([
        Battery.getBatteryLevelAsync(),
        Battery.getBatteryStateAsync(),
      ]);
      recording.battery.push({ atMs, level: level >= 0 ? level : null, state });
    } catch {
      recording.battery.push({ atMs, level: null, state: null });
    }
  };

  const stopRef = useRef<(reason: string, updateUi?: boolean) => void>(
    () => {}
  );
  // The subscription, timer and AppState callback always use the current stop implementation.
  const stop = (reason: string, updateUi = true) => {
    generationRef.current += 1;
    monitor.current?.end();
    monitor.current = null;
    subscriptionRef.current?.remove();
    subscriptionRef.current = null;
    fieldSubscription.current?.remove();
    fieldSubscription.current = null;
    if (intervalRef.current != null) {
      clearInterval(intervalRef.current);
      intervalRef.current = null;
    }
    const recording = recordingRef.current;
    if (recording && recording.endedAtMs == null) {
      recording.endedAtMs = Date.now();
      recording.endReason = reason;
      // Take a last observation even if the run is interrupted before the next periodic tick.
      const finalEstimate = readEstimate(recording, recording.endedAtMs);
      recording.observations.push({
        atMs: recording.endedAtMs,
        legIndex: recording.legs.length - 1,
        estimate: finalEstimate,
        reference: readReference(recording.endedAtMs),
      });
      if (updateUi) {
        setEstimate(finalEstimate);
      }
      rememberFinalBatteryObservation(recording, recordBattery(recording));
    }
    const leg = recording?.legs.at(-1)?.leg;
    if (recording) {
      const handoff =
        reason === 'foreground-ended' &&
        store.get(backgroundLocationTrackingAtom)
          ? trialRef.current
          : null;
      if (!handoff && leg) store.set(resetImuSensorDepartureAtom, leg);
      store.set(backgroundTrialHandoffAtom, handoff);
      store.set(recordedRidePhaseAtom, null);
      store.set(imuRecordingActiveAtom, false);
      store.set(backgroundTrialHandoffAtom, null);
      trialRef.current = null;
    }
    if (recording) store.set(shadowRecordingActiveAtom, false);
    recordingRef.current = null;
    estimatorRef.current = null;
    activeRouteKeyRef.current = null;
    if (updateUi) {
      setRunning(false);
      setStarting(false);
      setMessage(reason);
    }
  };

  useEffect(() => {
    stopRef.current = stop;
  });

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      setForeground(state === 'active');
      if (state !== 'active' && recordingRef.current) {
        stopRef.current('foreground-ended');
      }
      if (state === 'background' && !recordingRef.current) {
        // Cancel an in-flight permission/start operation on an actual background transition.
        stopRef.current('foreground-ended');
      }
    });
    return () => {
      subscription.remove();
      stopRef.current('screen-closed', false);
    };
  }, []);

  useEffect(() => {
    if (
      activeRouteKeyRef.current != null &&
      (!focused || autoMode || activeRouteKeyRef.current !== routeKey)
    ) {
      stopRef.current('route-changed');
    }
    setStartIndex(null);
  }, [routeKey, autoMode, focused]);

  const service = getTimetableService(stops, stations, travelsInStoredOrder);
  const observedOrigin = currentStation
    ? service.observedOriginIndex(currentStation, observedAt)
    : null;
  const servedVisits = service.visits.flatMap((visit) => {
    if (observedOrigin != null && visit.includes(observedOrigin))
      return [observedOrigin];
    const first = visit.find(
      (i) =>
        stops[i].stationId != null &&
        stops[i].stopsHere === true &&
        service.servesStop(stops[i], i)
    );
    return first == null ? [] : [first];
  });
  const availableStarts = servedVisits.slice(0, -1);
  const findAutoStartIndex = (station: typeof currentStation) => {
    if (!station) return null;
    const index = service.observedOriginIndex(
      station,
      store.get(stationObservationTimeAtom)
    );
    return index != null && availableStarts.includes(index) ? index : null;
  };
  const autoStartIndex = findAutoStartIndex(currentStation);
  const selected =
    startIndex != null && availableStarts.includes(startIndex)
      ? startIndex
      : (autoStartIndex ?? availableStarts[0]);
  const selectedPosition =
    selected == null ? -1 : availableStarts.indexOf(selected);
  const stationLabel = (id: number | null | undefined): string => {
    if (id == null) {
      return '?';
    }
    const station = stations.find((s) => s.id === id);
    return `${(isJapanese ? station?.name : station?.nameRoman) ?? ''} #${id}`.trim();
  };

  const initializeLeg = (
    recording: Recording,
    index: number,
    rideKey = store.get(rideKeyAtom)
  ): boolean => {
    const result = buildLeg(
      recording.stops,
      index,
      getTrackDistance,
      getTimetableService(recording.stops, stations, travelsInStoredOrder)
    );
    if (!result) {
      return false;
    }
    recording.legs.push({ startedAtMs: Date.now(), leg: result.leg });
    legRideKeyRef.current = rideKey;
    nextIndexRef.current = result.nextIndex;
    estimatorRef.current = rideEstimator(result.leg, performance.now(), store);
    lastCandidateRef.current = false;
    departureRecordedRef.current = false;
    // Keep the actual line-specific station ID even if it is absent from ETA stops.
    const origin = recording.stops[index];
    const station = store.get(stationAtom);
    originAliasIdsRef.current = new Set(
      station?.id != null &&
        origin.stationGroupId != null &&
        station.groupId === origin.stationGroupId
        ? [station.id]
        : []
    );
    arrivalMarkedAtRef.current = null;
    setDepartureMarked(false);
    setArrivalMarked(false);
    setEstimate(estimatorRef.current?.snapshot() ?? null);
    setDisplayLeg(result.leg);
    return true;
  };

  const recordEvent = (
    recording: Recording,
    kind: Recording['events'][number]['kind'],
    stationId: number,
    atMs: number,
    value: Estimate | null,
    departureSource?: 'imu' | 'location'
  ) => {
    recording.events.push({
      atMs,
      legIndex: recording.legs.length - 1,
      kind,
      stationId,
      estimate: value,
      ...(departureSource ? { departureSource } : {}),
      reference: readReference(atMs),
    });
  };

  const recordCandidateChange = (
    recording: Recording,
    atMs: number,
    value: Estimate
  ) => {
    const estimator = estimatorRef.current;
    if (estimator && value.arrivalCandidate !== lastCandidateRef.current) {
      lastCandidateRef.current = value.arrivalCandidate;
      recordEvent(
        recording,
        value.arrivalCandidate ? 'candidate' : 'candidate-lost',
        estimator.leg.toId,
        atMs,
        value
      );
    }
  };

  const readEstimate = (
    recording: Recording,
    atMs: number,
    periodic = false
  ): Estimate | null => {
    const estimator = estimatorRef.current;
    if (!estimator) return null;
    const receiptTime = performance.now();
    const value = periodic
      ? estimator.snapshotForPeriodicObservation(receiptTime)
      : estimator.snapshotAtReceiptTime(receiptTime);
    // A provisional stale snapshot is not a new estimator candidate transition.
    const confirmed = estimator.snapshot();
    observeDistance(
      store,
      'recording',
      estimator,
      trialRef.current?.lastMotionTimeMs ?? null,
      confirmed
    );
    recordCandidateChange(recording, atMs, confirmed);
    return value;
  };

  const recordDeparture = (
    recording: Recording,
    atMs: number,
    value: Estimate | null
  ) => {
    const currentLeg = recording.legs.at(-1);
    if (
      !currentLeg ||
      departureRecordedRef.current ||
      arrivalMarkedAtRef.current != null
    )
      return;
    const { leg, startedAtMs } = currentLeg;
    const anchor = store.get(etaAnchorAtom);
    const origin = recording.stops.find(
      (stop) => stop.stationId === leg.fromId
    );
    // The anchor preserves the station ID from navigation, which may differ
    // from the ETA route's ID. Remember observed origin aliases for this leg
    // so departure remains resolvable even after the current station advances.
    const station = store.get(stationAtom);
    if (
      station?.id != null &&
      origin?.stationGroupId != null &&
      station.groupId === origin.stationGroupId
    ) {
      originAliasIdsRef.current.add(station.id);
    }
    let locationDeparture: number | null = null;
    if (
      anchor?.kind === 'DEPARTED' &&
      anchor.observedAtMs >= startedAtMs &&
      anchor.observedAtMs <= atMs
    ) {
      const anchorGroupId =
        recording.stops.find((stop) => stop.stationId === anchor.stationId)
          ?.stationGroupId ??
        store.get(stationsAtom).find((item) => item.id === anchor.stationId)
          ?.groupId;
      if (
        anchor.stationId === leg.fromId ||
        originAliasIdsRef.current.has(anchor.stationId) ||
        (origin?.stationGroupId != null &&
          origin.stationGroupId === anchorGroupId)
      ) {
        locationDeparture = anchor.observedAtMs;
      }
    }
    const imuDeparture =
      value != null && value.phase !== 'invalid' && value.elapsedSeconds != null
        ? Math.max(startedAtMs, atMs - value.elapsedSeconds * 1000)
        : null;
    const departureAtMs = locationDeparture ?? imuDeparture;
    if (departureAtMs == null) return;
    departureRecordedRef.current = true;
    // Keep the original recording and labels even when that leg can no
    // longer publish a departure for the current selection.
    if (
      locationDeparture == null &&
      legRideKeyRef.current === store.get(rideKeyAtom) &&
      store.get(recordedRidePhaseAtom)?.phase === 'running' &&
      !store.get(recordedGuidanceLegAtom)?.hasPendingDeparture?.() &&
      store.get(displayArrivedAtom)
    ) {
      store.set(showImuDepartureAtom, {
        leg,
        originGroupId: origin?.stationGroupId,
        targetVisit: getTimetableService(
          recording.stops,
          stations,
          travelsInStoredOrder
        ).stationAt(nextIndexRef.current),
        stations,
        bound,
        direction,
      });
    }
    recordEvent(
      recording,
      'departure',
      leg.fromId,
      departureAtMs,
      value,
      locationDeparture != null ? 'location' : 'imu'
    );
  };

  const start = async (index = selected, automatic = false) => {
    if (
      index == null ||
      recordingRef.current != null ||
      activeRouteKeyRef.current != null ||
      !focused ||
      autoMode ||
      AppState.currentState !== 'active'
    ) {
      return;
    }
    setAutoAttempted(true);
    setStarting(true);
    const generation = ++generationRef.current;
    const startRideKey = store.get(rideKeyAtom);
    activeRouteKeyRef.current = routeKey;
    // Each asynchronous prerequisite can outlive the stop at which it began.
    // Read the store directly, not the snapshot captured by the render.
    const stillEligible = () => {
      if (generation !== generationRef.current) return false;
      if (
        automatic &&
        (!store.get(arrivedAtom) ||
          findAutoStartIndex(store.get(stationAtom)) !== index ||
          store.get(selectedBoundAtom)?.id !== bound?.id ||
          store.get(selectedDirectionAtom) !== direction ||
          store.get(autoModeEnabledAtom))
      ) {
        stopRef.current('station-changed');
        // Re-evaluate even if the new station rendered while this attempt was pending.
        setAutoAttempted(false);
        return false;
      }
      return true;
    };
    try {
      // Do not resolve the native module on existing JS-only builds unless explicitly requested.
      const sensor = await loadImuShadowSensor();
      if (!stillEligible()) return;
      const available = await sensor.isAvailableAsync();
      if (!stillEligible()) return;
      if (!available) {
        throw new Error('sensor-unavailable');
      }
      if (Platform.OS !== 'android') {
        const permission = await sensor.requestPermissionsAsync();
        if (!stillEligible()) return;
        if (!permission.granted) {
          throw new Error('sensor-permission-denied');
        }
      }
      if (AppState.currentState !== 'active') {
        throw new Error('foreground-required');
      }
      const trialModule: typeof import('~/lib/imuStopTrial') = require('~/lib/imuStopTrial');
      const trial = rideTrial((entry) => {
        recordStopScore('recording', entry);
        monitor.current?.score(entry);
      }, store);
      setTrialOutput(null);
      setTrialMotionFresh(false);
      let latestTrialMotion = Number.NEGATIVE_INFINITY;
      let lastAcceptedTimeMs: number | null = null;
      const clearTrialDisplay = () => {
        latestTrialMotion = Number.NEGATIVE_INFINITY;
        setTrialMotionFresh(false);
        setTrialOutput(null);
      };
      let lastGuidancePhase: StopTrialPhase = 'waiting';
      let lastGuidanceKey = startRideKey;
      let lastVisit = store.get(currentStationVisitAtom);
      let lastCorrection = store.get(manualStationCorrectionAtom);
      const magneticGuidanceEnabled = store.get(imuMagneticGuidanceAtom);
      const recording: Recording = {
        schemaVersion: 1,
        mode: 'imu',
        appVersion: Application.nativeApplicationVersion,
        buildNumber: Application.nativeBuildVersion,
        platform: Platform.OS,
        osVersion: Platform.Version,
        startedAtMs: Date.now(),
        endedAtMs: null,
        endReason: null,
        stops: [...stops],
        legs: [],
        motion: [],
        observations: [],
        events: [],
        battery: [],
        stopTrial: {
          model: trialModule.STOP_MODEL_ID,
          magneticGuidanceEnabled,
          field: [],
          decisions: [],
        },
      };
      if (!initializeLeg(recording, index, startRideKey)) {
        throw new Error('route-unavailable');
      }
      recordingRef.current = recording;
      store.set(shadowRecordingActiveAtom, true);
      trialRef.current = trial;
      store.set(imuRecordingActiveAtom, true);
      rememberImuShadowRecording(recording);
      void recordBattery(recording);
      let lastBatteryAt = recording.startedAtMs;
      const tick = () => {
        if (recordingRef.current !== recording) {
          return;
        }
        const atMs = Date.now();
        if (trial)
          setTrialMotionFresh(performance.now() - latestTrialMotion <= 500);
        const value = readEstimate(recording, atMs, true);
        recordDeparture(recording, atMs, value);
        recording.observations.push({
          atMs,
          legIndex: recording.legs.length - 1,
          estimate: value,
          reference: readReference(atMs),
        });
        setEstimate(value);
        if (atMs - lastBatteryAt >= 30_000) {
          lastBatteryAt = atMs;
          void recordBattery(recording);
        }
        if (atMs - recording.startedAtMs >= MAX_DURATION_MS) {
          stopRef.current('recording-limit');
          return;
        }
        // Keep the arrival observation window of the previous leg, then advance
        // from the independent user label, never from an IMU/ETA candidate.
        const markedAt = arrivalMarkedAtRef.current;
        const dwellMs =
          recording.legs.at(-1)?.actualDepartureAtMs != null ? 10_000 : 3000;
        if (markedAt != null && atMs - markedAt >= dwellMs) {
          if (!initializeLeg(recording, nextIndexRef.current)) {
            stopRef.current('terminal');
          }
        }
      };
      intervalRef.current = setInterval(tick, 1000);
      tick();
      const trialLog = recording.stopTrial;
      const active = () =>
        recordingRef.current === recording &&
        AppState.currentState === 'active';
      // The reference arm continues to run when the optional field sensor is unavailable.
      void subscribeImuTrialField((timeMs, magnitude) => {
        if (!active() || !trialLog) return;
        if (trialLog.field.length >= MAX_MOTION_SAMPLES) {
          stopRef.current('sample-limit');
          return;
        }
        if (trial.addField(timeMs, magnitude))
          trialLog.field.push({ timeMs, magnitude });
      }, active)
        .then((subscription) => {
          if (active()) fieldSubscription.current = subscription;
          else subscription?.remove();
        })
        .catch(() => {
          /* IMU-only fallback */
        });
      sensor.setUpdateInterval(100);
      const handleMotion = (data: Parameters<typeof readMotionSample>[0]) => {
        if (
          recordingRef.current !== recording ||
          AppState.currentState !== 'active'
        ) {
          return;
        }
        if (recording.motion.length >= MAX_MOTION_SAMPLES) {
          stopRef.current('sample-limit');
          return;
        }
        const atMs = Date.now();
        const receivedAtMs = performance.now();
        const estimator = estimatorRef.current;
        if (!estimator) return;
        // Android exposes per-sensor timestamps and may reuse the same acceleration event.
        // Use the gravity-free acceleration timestamp on both platforms, never JS receipt time.
        const sample = readMotionSample(data);
        monitor.current?.input(sample, data.accelerationIncludingGravity);
        if (sample) {
          recording.motion.push({
            observedAtMs: atMs,
            legIndex: recording.legs.length - 1,
            sample,
          });
        }
        if (!sample || sample.rotationDegPerSecond == null) {
          trial.noteIncompleteMotion(
            getMotionSampleTimeMs(data.acceleration?.timestamp)
          );
          clearTrialDisplay();
          const leg = recording.legs.at(-1);
          if (leg) leg.missingMotionSample = true;
          const value = estimator.invalidate(
            !data.acceleration ||
              !data.accelerationIncludingGravity ||
              !data.rotationRate
              ? 'missing-motion'
              : 'invalid-time'
          );
          observeDistance(
            store,
            'recording',
            estimator,
            sample?.timeMs ?? null,
            value
          );
          recordCandidateChange(recording, atMs, value);
          return;
        }
        const advances =
          lastAcceptedTimeMs == null || sample.timeMs > lastAcceptedTimeMs;
        // Use the current guidance route even while collecting manual observations.
        const guidanceLeg = store.get(recordedGuidanceLegAtom);
        trial.guidanceLeg = guidanceLeg;
        // GPS can advance the station without an IMU stop. Arm the same
        // restart guard as normal guidance before processing the next sample.
        const visit = store.get(currentStationVisitAtom);
        if (advances && visit && visit !== lastVisit) {
          if (
            visit.source === 'gps' &&
            visit.timestamp !== lastVisit?.timestamp &&
            visit.rideKey === lastGuidanceKey &&
            lastGuidancePhase === 'running' &&
            lastAcceptedTimeMs != null &&
            store.get(arrivedAtom) &&
            store.get(manualStationCorrectionAtom) === lastCorrection
          ) {
            trial.syncStopped(lastAcceptedTimeMs);
            lastGuidancePhase = 'stop';
          }
          lastVisit = visit;
        }
        // Waiting samples are not published as guidance phase changes.
        if (lastAcceptedTimeMs == null)
          guidanceLeg?.onFirstMotion?.(sample.timeMs);
        const decision = advances
          ? trial.step(
              sample,
              magneticGuidanceEnabled,
              undefined,
              store.get(ridePressureAssistAtom)
            )
          : null;
        if (advances && trial.lastMotionTimeMs === sample.timeMs) {
          if (
            lastAcceptedTimeMs != null &&
            sample.timeMs - lastAcceptedTimeMs > MAX_GAP_SECONDS * 1000
          ) {
            // A gap while waiting won't change an already-null phase.
            // Drop the initial observation even if no phase was published.
            guidanceLeg?.onInvalidMotion?.();
            lastGuidancePhase = 'waiting';
            store.set(recordedRidePhaseAtom, null);
            setTrialOutput(null);
          }
          latestTrialMotion = receivedAtMs;
          lastAcceptedTimeMs = sample.timeMs;
        } else if (advances) {
          clearTrialDisplay();
        }
        if (decision && trialLog) {
          const phase = decision.assistedPhase ?? decision.guardedRestart;
          // A new selection retires the departure, even if the motion phase
          // stays "running". Start the next clock with a fresh observation.
          const newLeg =
            guidanceLeg?.rideKey != null &&
            guidanceLeg.rideKey !== lastGuidanceKey;
          const correction = store.get(manualStationCorrectionAtom);
          const correctedLeg =
            correction !== lastCorrection &&
            correction != null &&
            correction.stations === store.get(stationsAtom) &&
            correction.station === store.get(stationAtom) &&
            trial.guidanceLeg != null;
          if (
            ((newLeg || correctedLeg) && phase === 'running') ||
            phase !== lastGuidancePhase ||
            phase === 'stop' ||
            decision.comparisonChanged
          ) {
            lastCorrection = correction;
            lastGuidanceKey = guidanceLeg?.rideKey ?? store.get(rideKeyAtom);
            lastGuidancePhase = phase;
            store.set(recordedRidePhaseAtom, {
              rideKey: lastGuidanceKey,
              phase: lastGuidancePhase,
              observation: decision,
              trial,
              timeMs: decision.timeMs,
            });
          }
          trialLog.decisions.push({
            ...decision,
            observedAtMs: atMs,
            legIndex: recording.legs.length - 1,
          });
          setTrialOutput(decision);
        }
        // A steady run may produce no phase updates for many samples.
        if (
          advances &&
          lastAcceptedTimeMs === sample.timeMs &&
          lastGuidancePhase === 'running'
        )
          guidanceLeg?.retryDeparture?.(sample.timeMs);
        const value = estimator.step(sample, receivedAtMs);
        observeDistance(store, 'recording', estimator, sample.timeMs, value);
        recordDeparture(recording, atMs, value);
        recordCandidateChange(recording, atMs, value);
      };
      subscriptionRef.current = sensor.addListener(
        onMotion(store, handleMotion)
      );
      monitor.current = observeMotion(store, 'recording');
      setRunning(true);
      setStarting(false);
      setMessage('');
    } catch (error) {
      if (generation === generationRef.current) {
        stopRef.current(
          error instanceof Error ? error.message : 'start-failed'
        );
      }
    }
  };

  // Mounting the opt-in panel in an eligible ride starts once, without opening DO.
  // Explicit stop/export or a failed permission request must not immediately start again.
  const startRef = useRef(start);
  useEffect(() => {
    startRef.current = start;
  });
  useEffect(() => {
    if (
      !autoAttempted &&
      focused &&
      foreground &&
      !autoMode &&
      arrived &&
      autoStartIndex != null &&
      bound != null &&
      direction != null
    ) {
      void startRef.current(autoStartIndex, true);
    }
  }, [
    focused,
    foreground,
    autoMode,
    arrived,
    autoStartIndex,
    bound,
    direction,
    autoAttempted,
  ]);

  const attachRecordedLabel = (
    recording: Recording,
    kind: 'actual_arrival' | 'actual_departure',
    atMs: number
  ) => {
    const last = store.get(lastActualLabelAtom);
    if (
      !last ||
      last.kind !== kind ||
      !last.labelId.startsWith(`label/${atMs}-`)
    )
      return;
    if (last.linked)
      recording.telemetrySessionId = getTelemetryEventContext().sessionId;
    const entry = {
      id: last.labelId,
      linked: last.linked,
      cancelled: false,
      kind,
      atMs,
      legIndex: recording.legs.length - 1,
    };
    recording.actualLabels ??= [];
    recording.actualLabels.push(entry);
    store.set(lastActualLabelAtom, {
      ...last,
      cancelLocal: () => {
        entry.cancelled = true;
      },
    });
  };
  const markArrival = () => {
    const recording = recordingRef.current;
    const leg = recording?.legs.at(-1)?.leg;
    if (
      !recording ||
      !leg ||
      recording.events.some(
        (event) =>
          event.legIndex === recording.legs.length - 1 &&
          event.kind === 'arrival'
      )
    ) {
      return;
    }
    const atMs = Date.now();
    const value = readEstimate(recording, atMs);
    recordDeparture(recording, atMs, value);
    recordEvent(recording, 'arrival', leg.toId, atMs, value);
    observeRide(store, 'actual_arrival', atMs, {
      stationId: leg.toId,
      source: 'recorder_tap',
      visitId: `recorder-${recording.startedAtMs}-${recording.legs.length}`,
      stationName:
        stations.find((station) => station.id === leg.toId)?.name ?? null,
    });
    attachRecordedLabel(recording, 'actual_arrival', atMs);
    store.set(resetImuSensorDepartureAtom, leg);
    arrivalMarkedAtRef.current = atMs;
    setArrivalMarked(true);
  };
  const exportRecording = async () => {
    try {
      if (recordingRef.current) stop('manual-stop');
      await exportImuShadow();
    } catch {
      setMessage('export-failed');
    }
  };

  return (
    <View style={styles.root} testID="dev-overlay-imu-shadow">
      <View style={styles.buttons}>
        <Action
          text={collapsed ? 'IMU SHADOW +' : 'IMU SHADOW −'}
          onPress={() => setCollapsed((prev) => !prev)}
        />
        {running && (
          <Action
            text={translate('imuFinishExport')}
            onPress={() => {
              void exportRecording();
            }}
          />
        )}
      </View>
      <View style={styles.metrics}>
        <View style={styles.metric}>
          <Typography style={styles.metricLabel}>IMU POSITION</Typography>
          <Typography style={styles.metricValue}>
            {estimate ? `${estimate.distanceM.toFixed(0)} m` : '--'}
          </Typography>
          <Typography style={styles.text}>
            {estimate ? `± ${estimate.sigmaM.toFixed(0)} m` : '--'}
          </Typography>
        </View>
        <View style={styles.metric}>
          <Typography style={styles.metricLabel}>IMU STATE</Typography>
          <Typography style={styles.metricValue}>
            {estimate
              ? estimate.phase.toUpperCase()
              : running
                ? 'BASELINE'
                : 'IDLE'}
          </Typography>
          <Typography style={styles.text}>
            {estimate
              ? `${(estimate.speedMps * 3.6).toFixed(1)} km/h · ${estimate.arrivalCandidate ? 'ARRIVAL?' : 'NO'}`
              : '--'}
          </Typography>
        </View>
      </View>
      {running && recordingRef.current?.stopTrial && (
        <View>
          <Typography style={styles.metricLabel}>
            {translate('imuStopDetectorComparison')}
          </Typography>
          <Typography style={styles.text}>
            {translate('imuReference')} ·{' '}
            {trialMotionFresh
              ? trialPhaseLabel(trialOutput?.baseline ?? 'waiting')
              : '—'}
            {' / '}
            {translate('imuWithMagneticField')} ·{' '}
            {trialMotionFresh
              ? trialPhaseLabel(trialOutput?.magnetic ?? 'waiting')
              : '—'}
          </Typography>
          <Typography style={styles.text}>
            {translate('imuRestartCheck')} ·{' '}
            {trialMotionFresh
              ? trialPhaseLabel(trialOutput?.guardedRestart ?? 'waiting')
              : '—'}
          </Typography>
          <Typography style={styles.text}>
            {!trialMotionFresh
              ? translate('imuWaitingForMotion')
              : trialOutput?.stopProbability == null
                ? translate('imuWaitingForStopScore')
                : trialOutput.magneticSd == null
                  ? translate('imuInsufficientMagneticDataImuOnly')
                  : translate('imuFieldVariation') +
                    ' ' +
                    trialOutput.magneticSd.toFixed(2) +
                    ' μT'}
          </Typography>
        </View>
      )}
      {!collapsed && running && recordingRef.current && !arrivalMarked && (
        <Action
          text={
            departureMarked
              ? translate('imuDepartureMarked')
              : translate('imuMarkDepartureForReplay')
          }
          disabled={departureMarked}
          onPress={() => {
            const recording = recordingRef.current;
            const leg = recording?.legs.at(-1);
            if (
              !recording ||
              !leg ||
              leg.actualDepartureAtMs != null ||
              arrivalMarkedAtRef.current != null
            )
              return;
            leg.actualDepartureAtMs = Date.now();
            observeRide(store, 'actual_departure', leg.actualDepartureAtMs, {
              stationId: leg.leg.fromId,
              source: 'recorder_tap',
              visitId: `recorder-${recording.startedAtMs}-${recording.legs.length - 1}`,
              stationName:
                stations.find((station) => station.id === leg.leg.fromId)
                  ?.name ?? null,
            });
            attachRecordedLabel(
              recording,
              'actual_departure',
              leg.actualDepartureAtMs
            );
            setDepartureMarked(true);
          }}
        />
      )}
      <ImuMarkUndo />
      {running && displayLeg && (
        <Action
          text={
            arrivalMarked
              ? translate('imuAdvancingToNextLeg')
              : translate('imuActualNextArrival')
          }
          onPress={markArrival}
          disabled={arrivalMarked}
        />
      )}
      {!collapsed && (
        <>
          <Typography style={styles.text}>
            {translate('imuDepartureGuidanceDescription')}
          </Typography>
          {autoMode && (
            <Typography style={styles.text}>
              {translate('imuUnavailableInAutoMode')}
            </Typography>
          )}
          {!running && (
            <>
              <Typography style={styles.text}>
                {starting
                  ? translate('imuPreparingRecording')
                  : translate('imuAutomaticRecordingDescription')}
              </Typography>
              <Typography style={styles.text}>
                {translate('imuSelectActualStoppedStation')}{' '}
                {stationLabel(
                  selected == null ? null : stops[selected]?.stationId
                )}
              </Typography>
              <View style={styles.buttons} testID="imu-recording-start-actions">
                <Action
                  text="‹"
                  disabled={starting || selectedPosition <= 0}
                  onPress={() =>
                    setStartIndex(availableStarts[selectedPosition - 1])
                  }
                />
                <Action
                  text="›"
                  disabled={
                    starting ||
                    selectedPosition < 0 ||
                    selectedPosition >= availableStarts.length - 1
                  }
                  onPress={() =>
                    setStartIndex(availableStarts[selectedPosition + 1])
                  }
                />
                <Action
                  text={translate('imuRecordMotion')}
                  disabled={starting || selected == null || autoMode}
                  onPress={() => {
                    void start();
                  }}
                />
              </View>
            </>
          )}
          {running && displayLeg && (
            <>
              <Typography style={styles.text}>
                {stationLabel(displayLeg.fromId)} →{' '}
                {stationLabel(displayLeg.toId)}
              </Typography>
              <Typography
                style={styles.text}
              >{`Track: ${displayLeg.distanceM ?? '?'} m / ETA: ${displayLeg.etaSeconds ?? '?'} s`}</Typography>
              {estimate?.reason && (
                <Typography style={styles.text}>{estimate.reason}</Typography>
              )}
            </>
          )}
          {!!message && <Typography style={styles.text}>{message}</Typography>}
          {!running && (
            <Action
              text={translate('imuExportJson')}
              disabled={starting || !getLastImuShadowRecording()}
              onPress={() => {
                void exportRecording();
              }}
            />
          )}
        </>
      )}
    </View>
  );
};
