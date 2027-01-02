import { useAtomValue, useSetAtom, useStore } from 'jotai';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { type Station, TransportType } from '~/@types/graphql';
import { NEEDS_LOCATION_HEARTBEAT } from '~/constants/location';
import { gpsGeometry } from '~/lib/gpsRust';
import { observation, point, stopRef } from '~/lib/rideGuidance/engine';
import {
  decisionTime,
  fixReceipt,
  latency,
  outputTime,
  received,
  type Timing,
  withReceipt,
} from '~/lib/rideGuidance/timing';
import {
  lastUsableRecoveryFixAtom,
  resolveRecoveryPlatform,
} from '~/store/atoms/gpsProgress';
import {
  applyGpsRecoveryAtom,
  gpsRecoveryStationAtom,
  heldEtaArrivalStationAtom,
  holdingImuProgressAtom,
} from '~/store/atoms/imuArrival';
import {
  effectiveThresholdsAtom,
  locationAtom,
  supersededLocationAtom,
} from '~/store/atoms/location';
import {
  activeImuDepartureAtom,
  confirmedGpsRecoveryAtom,
  currentStationVisitAtom,
  displayArrivedAtom,
  etaApproachStationAtom,
  guidanceFor,
  imuEtaTargetAtom,
  lastGpsRecoveryAtom,
  markImuEtaApproachAtom,
  observeStationVisitAtom,
  rideIdentityAtom,
  rideScopeAtom,
} from '~/store/atoms/station';
import { telemetryEnabledAtom } from '~/store/atoms/telemetry';
import { isDevApp } from '~/utils/isDevApp';
import { observeRide } from '~/utils/rideObservation';
import { rideTrace } from '~/utils/rideTrace';
import navigationState, {
  autoModeEnabledAtom,
} from '../store/atoms/navigation';
import notifyState from '../store/atoms/notify';
import stationState from '../store/atoms/station';
import { isJapanese, translate } from '../translation';
import getIsPass from '../utils/isPass';
import sendNotificationAsync, {
  type NotificationBatch,
} from '../utils/native/ios/sensitiveNotificationMoudle';
import { sameStop } from '../utils/stationVisits';
import { useApproachingStation } from './useApproachingStation';
import { useCanGoForward } from './useCanGoForward';
import { useNearestStation } from './useNearestStation';
import { useNextStation } from './useNextStation';
import { usePassedStation } from './usePassedStation';
import { useStationNumberIndexFunc } from './useStationNumberIndexFunc';
import { useStationVisitFix } from './useStationVisitFix';
import { useThreshold } from './useThreshold';
import { useWrongDirectionDetector } from './useWrongDirectionDetector';

type NotifyType = 'ARRIVED' | 'APPROACHING';

export const useRefreshStation = (): void => {
  const store = useStore();
  const setStation = useSetAtom(stationState);
  const setNavigation = useSetAtom(navigationState);
  const location = useAtomValue(locationAtom);
  const accuracy = location?.coords.accuracy;

  const imuHold = useAtomValue(holdingImuProgressAtom);
  const nextStation = useNextStation();
  // 接近判定は最後に到着した駅起点の次駅ではなく、現在地起点で実際に接近して
  // いる停車駅を基準にすることで、到着取りこぼし等による次駅ずれを自己修復する。
  const approachingStation = useApproachingStation({ preserveHold: true });
  const { targetStationIds, wrongDirectionNotifyEnabled } =
    useAtomValue(notifyState);

  const etaApproachStation = useAtomValue(etaApproachStationAtom);
  const etaTarget = useAtomValue(imuEtaTargetAtom);
  const imuArrivalStation = useAtomValue(heldEtaArrivalStationAtom);
  const nearest = useNearestStation();
  const recoveryStation = useAtomValue(gpsRecoveryStationAtom);
  const recoveryVisit = useAtomValue(confirmedGpsRecoveryAtom);
  const nearestStation =
    recoveryStation ??
    resolveRecoveryPlatform(nearest, recoveryVisit, location);
  const nextAfterNearest = useNextStation(
    true,
    nearestStation,
    location?.timestamp
  );
  // 到着圏を取りこぼしたまま通り過ぎた通過駅。現在駅が後方に取り残されたときの自己修復に使う
  const passedStation = usePassedStation();
  const canGoForward = useCanGoForward();
  const getStationNumberIndex = useStationNumberIndexFunc();
  const { arrivedThreshold, approachingThreshold } = useThreshold();
  const { isWrongDirection, isLoopLineWrongDirection } =
    useWrongDirectionDetector();
  const { held: visitHeld, correctedStation } = useStationVisitFix(true);

  const visit = useAtomValue(currentStationVisitAtom);
  const arrived = useAtomValue(displayArrivedAtom);
  const autoModeEnabled = useAtomValue(autoModeEnabledAtom);
  const supersededLocation = useAtomValue(supersededLocationAtom);
  const targetSpeed =
    etaTarget && nearestStation && sameStop(nearestStation, etaTarget)
      ? location?.coords.speed
      : null;
  const {
    arrivedThreshold: effectiveArrivedThreshold,
    approachingThreshold: effectiveApproachingThreshold,
  } =
    arrivedThreshold == null || approachingThreshold == null
      ? { arrivedThreshold: null, approachingThreshold: null }
      : gpsGeometry.effective(
          arrivedThreshold,
          approachingThreshold,
          accuracy,
          targetSpeed
        );

  const scope = useAtomValue(rideScopeAtom) ?? store.get(rideScopeAtom);
  const identity =
    useAtomValue(rideIdentityAtom) ?? store.get(rideIdentityAtom);
  // A new route invalidates a pending expiry. A refetch of the same service
  // keeps the original receipt time (#7754), including in auto mode.
  const previous = useRef<{
    service: symbol;
    fix: typeof location;
    stale: boolean;
  } | null>(null);
  const gpsApproach = useRef<{
    trace: ReturnType<typeof rideTrace>;
    stationId: number;
  } | null>(null);
  const receiptMs = useMemo(() => location && Date.now(), [location]);
  const [expiry, setExpiry] = useState<{
    fix: typeof location;
    epoch: number;
    at: number;
    input: ReturnType<typeof received>;
  } | null>(null);

  const sendApproachingNotification = useCallback(
    async (
      s: Station,
      notifyType: NotifyType,
      timing: Timing | undefined,
      batch?: NotificationBatch,
      beforeSend?: (current: boolean) => boolean
    ) => {
      const stationNumberIndex = getStationNumberIndex(s);
      const stationNumber =
        s.stationNumbers?.[stationNumberIndex]?.stationNumber;
      const stationNumberMaybeEmpty = `${
        stationNumber ? `(${stationNumber})` : ''
      }`;
      const station = `${isJapanese ? s.name : s.nameRoman}${stationNumberMaybeEmpty}`;
      const requested = () => {
        if (
          (s.line?.transportType === TransportType.Rail ||
            (s.line?.transportType ?? s.transportType) === TransportType.Bus) &&
          !store.get(autoModeEnabledAtom)
        )
          void observeRide(store, 'notification', Date.now(), {
            stationId: s.id ?? null,
            state: notifyType,
            event: 'requested',
            ...latency(store, timing),
          });
      };
      // A queued arrival can lose its reservation during presentation of
      // the first notice. Observe it only after the existing guard accepts it.
      if (!beforeSend) requested();
      await sendNotificationAsync(
        {
          title: translate('announcementTitle'),
          body: translate(
            notifyType === 'APPROACHING'
              ? 'notificationApproaching'
              : 'notificationArrived',
            { station }
          ),
        },
        batch,
        beforeSend &&
          ((current) => {
            const accepted = beforeSend(current);
            if (accepted && current) requested();
            return accepted;
          })
      );
    },
    [getStationNumberIndex, store]
  );

  useEffect(() => {
    if (!isDevApp) return;
    return () => store.set(effectiveThresholdsAtom, null);
  }, [store]);

  useEffect(() => {
    // A newer store transaction may already have replaced this render's
    // visit. Do not consume its notifications or schedule its deadline.
    if (
      scope !== store.get(rideScopeAtom) ||
      identity !== store.get(rideIdentityAtom) ||
      location !== store.get(locationAtom) ||
      (visit ?? undefined) !== store.get(currentStationVisitAtom)
    )
      return;
    // Neither the accuracy bonus alone nor an old radius is evidence of
    // arrival. Leave this fix and its notifications pending for a retry.
    if (
      effectiveArrivedThreshold == null ||
      effectiveApproachingThreshold == null
    ) {
      if (isDevApp) store.set(effectiveThresholdsAtom, null);
      return;
    }
    if (isDevApp)
      store.set(effectiveThresholdsAtom, {
        location,
        arrivedThreshold: effectiveArrivedThreshold,
        approachingThreshold: effectiveApproachingThreshold,
      });
    const last = previous.current;
    const engine = guidanceFor(store.get, !last);
    const { stations, correction } = scope;
    const stale = !!(
      last &&
      location &&
      last.fix === location &&
      (last.stale || last.service !== identity.service)
    );
    previous.current = { service: identity.service, fix: location, stale };
    // Even an unconfirmed fix belongs to this service. A later train change
    // must not revive it or clear the approach on the current service.
    if (approachingStation === 'hold') return;
    // Object identity is only available here. The ride engine checks the
    // measurement timestamp as well, including after a route refetch.
    const manual =
      correction &&
      correction.stations === stations &&
      correction.location === location;
    const held = stale
      ? 'stale-fix'
      : location && location === supersededLocation
        ? 'superseded'
        : manual
          ? 'manual-correction'
          : imuHold || store.get(holdingImuProgressAtom)
            ? 'imu-hold'
            : visitHeld
              ? 'visit-hold'
              : null;
    const departure = store.get(activeImuDepartureAtom);
    const pass = getIsPass(nearestStation, location?.timestamp);
    const clock =
      !!location &&
      expiry?.fix === location &&
      expiry.epoch === engine.status.epoch &&
      !autoModeEnabled &&
      location !== supersededLocation;
    const now = clock ? expiry.at : Date.now();
    const result = engine.send(
      {
        op: clock ? 'clock' : 'fix',
        fix: observation(location),
        receiptMs: receiptMs ?? now,
        heartbeat: NEEDS_LOCATION_HEARTBEAT,
        auto: !!autoModeEnabled,
        station: stopRef(stations, nearestStation),
        center: point(nearestStation),
        rail:
          (nearestStation?.line?.transportType ??
            nearestStation?.transportType) === TransportType.Rail,
        pass,
        recovery: !!recoveryStation,
        recoveredPlatform: !!(
          nearestStation &&
          recoveryVisit &&
          sameStop(nearestStation, recoveryVisit.arrived)
        ),
        imuSameStop: !!(
          nearestStation &&
          arrived &&
          visit?.source === 'imu' &&
          sameStop(visit.station, nearestStation)
        ),
        visitKey: visit
          ? `${visit.source}:${visit.station.groupId ?? visit.station.id ?? ''}:${visit.timestamp}`
          : null,
        visitTime: visit?.timestamp ?? null,
        radius: effectiveArrivedThreshold,
        approachRadius: effectiveApproachingThreshold,
        approach: stopRef(stations, approachingStation),
        approachPoint: point(approachingStation),
        passed: stopRef(stations, passedStation),
        held,
        guidance: {
          canGoForward,
          awaitingEta: !!departure?.etaDeparture,
          skippedFix: !!location?.skippedFix && !autoModeEnabled,
          etaApproach: stopRef(stations, etaApproachStation),
          imuArrival: stopRef(stations, imuArrivalStation),
          next: stopRef(stations, nextStation),
          targets: targetStationIds,
          warning:
            !wrongDirectionNotifyEnabled || stale
              ? null
              : isLoopLineWrongDirection
                ? 'loop'
                : isWrongDirection
                  ? 'reverse'
                  : null,
        },
        etaStart:
          departure?.etaDeparture && !departure.etaApproaching
            ? (departure.unresolvedRestart?.observedAtMs ??
              departure.etaDeparture.observedAtMs)
            : null,
        etaTargetMatches: !!(
          departure &&
          approachingStation?.id != null &&
          (approachingStation.id === departure.target.id ||
            (departure.target.groupId != null &&
              approachingStation.groupId === departure.target.groupId))
        ),
      },
      now
    );

    if (result.reason === 'stale') return;
    const input = clock
      ? expiry.input
      : last?.fix !== location
        ? fixReceipt(store, location)
        : undefined;
    const timing = decisionTime(store, input);
    const isArrived = result.state.arrived;
    const approach = etaApproachStation ?? approachingStation;
    const arrivalStation = imuArrivalStation ?? nearestStation;
    const batch: NotificationBatch | undefined =
      result.notices.length > 1
        ? { isCurrent: () => identity === store.get(rideIdentityAtom) }
        : undefined;
    for (const notice of result.notices) {
      const beforeSend =
        batch && notice !== result.notices[0]
          ? (current: boolean) => {
              const settings = store.get(notifyState);
              const enabled =
                notice.kind === 'arrival'
                  ? notice.station.id != null &&
                    settings.targetStationIds.includes(notice.station.id)
                  : settings.wrongDirectionNotifyEnabled;
              return engine.submitNotice(notice, current && enabled);
            }
          : undefined;
      if (notice.kind === 'approach' && approach) {
        void sendApproachingNotification(
          approach,
          'APPROACHING',
          etaApproachStation
            ? outputTime(store, 'transition', 'ARRIVING', approach.id)
            : timing,
          batch
        ).catch(() => {});
      } else if (notice.kind === 'arrival' && arrivalStation) {
        void sendApproachingNotification(
          arrivalStation,
          'ARRIVED',
          imuArrivalStation
            ? outputTime(store, 'transition', 'CURRENT', arrivalStation.id)
            : timing,
          batch,
          beforeSend
        ).catch(() => {});
      } else if (notice.kind === 'loop' || notice.kind === 'reverse') {
        void sendNotificationAsync(
          {
            title: translate('wrongDirectionNotificationTitle'),
            body: translate(
              notice.kind === 'loop'
                ? 'wrongDirectionLoopLineWarning'
                : 'wrongDirectionWarning'
            ),
          },
          batch,
          beforeSend
        ).catch(() => {});
      }
    }
    if (!result.acceptFix || !nearestStation) return;
    if (
      !autoModeEnabled &&
      result.state.approach &&
      approachingStation?.id != null &&
      approachingStation.line?.transportType === TransportType.Rail &&
      store.get(telemetryEnabledAtom)
    ) {
      const trace = rideTrace(store);
      if (
        gpsApproach.current?.trace !== trace ||
        gpsApproach.current.stationId !== approachingStation.id
      ) {
        gpsApproach.current = {
          trace,
          stationId: approachingStation.id,
        };
        void observeRide(store, 'approach', Date.now(), {
          source: 'gps',
          stationId: approachingStation.id,
          fixAt: location?.timestamp ?? null,
          accuracy: location?.coords.accuracy ?? null,
          speed: location?.coords.speed ?? null,
          afterEta: !!departure?.etaApproaching,
        });
      }
    } else gpsApproach.current = null;
    if (result.markEta && departure)
      withReceipt(store, input, () =>
        store.set(markImuEtaApproachAtom, departure)
      );
    const observedStation = isArrived
      ? nearestStation
      : result.reason === 'passed'
        ? passedStation
        : undefined;
    if (observedStation && location)
      store.set(
        observeStationVisitAtom,
        observedStation,
        location.timestamp,
        observedStation === correctedStation ? 'gps-correction' : 'gps'
      );
    if (
      isArrived &&
      departure &&
      location &&
      !pass &&
      withReceipt(store, input, () =>
        store.set(
          applyGpsRecoveryAtom,
          nearestStation,
          location,
          nextAfterNearest
        )
      )
    )
      return;

    withReceipt(store, input, () =>
      setStation((prev) => {
        const confirmedStation = result.state.approach
          ? approachingStation
          : null;
        const approaching = !!confirmedStation;
        const station =
          observedStation && prev.station?.id !== observedStation.id
            ? observedStation
            : prev.station;
        if (
          prev.approachingStation === confirmedStation &&
          prev.approaching === approaching &&
          prev.arrived === isArrived &&
          prev.station === station
        )
          return prev;
        return {
          ...prev,
          approaching,
          approachingStation: confirmedStation,
          arrived: isArrived,
          station,
        };
      })
    );
    if (
      store.get(lastGpsRecoveryAtom) &&
      location &&
      location === store.get(locationAtom)
    )
      store.set(lastUsableRecoveryFixAtom, location);
    if (isArrived && !pass)
      setNavigation((prev) =>
        prev.stationForHeader?.id !== nearestStation.id
          ? { ...prev, stationForHeader: nearestStation }
          : prev
      );

    const deadline = result.wakeAt;
    if (deadline == null || !location) return;
    const epoch = result.state.epoch;
    let timer: ReturnType<typeof setTimeout>;
    const check = () => {
      const at = Date.now();
      const fired = received(store, 'timer');
      if (
        at < location.timestamp ||
        store.get(rideScopeAtom) !== scope ||
        store.get(rideIdentityAtom) !== identity ||
        store.get(locationAtom) !== location ||
        store.get(supersededLocationAtom) === location ||
        store.get(autoModeEnabledAtom) ||
        engine.status.epoch !== epoch
      )
        return;
      if (deadline > at) timer = setTimeout(check, deadline - at);
      else setExpiry({ fix: location, epoch, at, input: fired });
    };
    check();
    return () => clearTimeout(timer);
  }, [
    scope,
    identity,
    location,
    visit,
    imuHold,
    visitHeld,
    nearestStation,
    expiry,
    autoModeEnabled,
    supersededLocation,
    receiptMs,
    recoveryStation,
    recoveryVisit,
    arrived,
    effectiveArrivedThreshold,
    effectiveApproachingThreshold,
    approachingStation,
    passedStation,
    canGoForward,
    etaApproachStation,
    imuArrivalStation,
    nextStation,
    targetStationIds,
    wrongDirectionNotifyEnabled,
    isLoopLineWrongDirection,
    isWrongDirection,
    sendApproachingNotification,
    correctedStation,
    nextAfterNearest,
    store,
    setStation,
    setNavigation,
  ]);
};
