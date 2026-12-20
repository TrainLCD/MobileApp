import * as Notifications from 'expo-notifications';
import getDistance from 'geolib/es/getDistance';
import isPointWithinRadius from 'geolib/es/isPointWithinRadius';
import { useAtomValue, useSetAtom, useStore } from 'jotai';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { type Station, TransportType } from '~/@types/graphql';
import { ARRIVED_GRACE_PERIOD_MS } from '~/constants';
import {
  LOCATION_TIME_INTERVAL,
  NEEDS_LOCATION_HEARTBEAT,
} from '~/constants/location';
import { gpsComparison } from '~/lib/gpsRust';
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
import { locationAtom, supersededLocationAtom } from '~/store/atoms/location';
import { manualStationCorrectionAtom } from '~/store/atoms/manualStationCorrection';
import {
  activeImuDepartureAtom,
  confirmedGpsRecoveryAtom,
  currentStationVisitAtom,
  displayArrivedAtom,
  etaApproachStationAtom,
  imuEtaTargetAtom,
  lastGpsRecoveryAtom,
  markImuEtaApproachAtom,
  observeStationVisitAtom,
  stationsAtom,
} from '~/store/atoms/station';
import {
  freshRailSpeed,
  MAX_STOP_SPEED_MPS,
  MIN_RAIL_MOVING_SPEED_MPS,
  railSpeedValidUntil,
} from '~/utils/railStopSpeed';
import navigationState, {
  autoModeEnabledAtom,
} from '../store/atoms/navigation';
import notifyState from '../store/atoms/notify';
import stationState from '../store/atoms/station';
import { isJapanese, translate } from '../translation';
import {
  getAccuracyBonus,
  getEffectiveArrivalThreshold,
} from '../utils/accuracyBonus';
import getIsPass from '../utils/isPass';
import sendNotificationAsync from '../utils/native/ios/sensitiveNotificationMoudle';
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

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowAlert: true,
    shouldPlaySound: true,
    shouldSetBadge: false,
    shouldShowBanner: true,
    shouldShowList: true,
  }),
});

export const useRefreshStation = (): void => {
  const store = useStore();
  const setStation = useSetAtom(stationState);
  const setNavigation = useSetAtom(navigationState);
  const location = useAtomValue(locationAtom);
  const latitude = location?.coords.latitude;
  const longitude = location?.coords.longitude;
  const accuracy = location?.coords.accuracy;

  const imuHold = useAtomValue(holdingImuProgressAtom);
  const nextStation = useNextStation();
  const nextStationId = nextStation?.id ?? null;
  // 接近判定は最後に到着した駅起点の次駅ではなく、現在地起点で実際に接近して
  // いる停車駅を基準にすることで、到着取りこぼし等による次駅ずれを自己修復する。
  const approachingStation = useApproachingStation();
  const approachingNotifiedIdRef = useRef<number | null>(null);
  const arrivedNotifiedIdRef = useRef<number | null>(null);
  const lastArrivedTimeRef = useRef<number>(0);
  const lastArrivedStationIdRef = useRef<number | null>(null);
  const outsideFix = useRef<{
    visitKey: string;
    timestamp: number;
    distance: number;
  } | null>(null);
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
  // 同一の次駅区間で逆方向通知が複数回鳴るのを防ぐため、通知済みの次駅IDを記憶する。
  // isWrongDirection の単なる false 復帰ではリセットせず、次駅が変わるまで保持する。
  const lastNotifiedWrongDirectionStationIdRef = useRef<number | null>(null);

  const { held, correctedStation } = useStationVisitFix(true);
  const holdingProgress = imuHold || held;
  const visit = useAtomValue(currentStationVisitAtom);
  const arrived = useAtomValue(displayArrivedAtom);
  const autoModeEnabled = useAtomValue(autoModeEnabledAtom);
  const supersededLocation = useAtomValue(supersededLocationAtom);
  // GPS精度に応じた実効閾値を算出する。補正の式はDevOverlayの診断表示と共有する
  // (呼び出し側で組み直すと、持ち出した実効閾値が実際の判定と食い違う)
  const accuracyBonus = useMemo(() => getAccuracyBonus(accuracy), [accuracy]);

  const targetSpeed =
    etaTarget && nearestStation && sameStop(nearestStation, etaTarget)
      ? location?.coords.speed
      : null;
  const effectiveArrivedThreshold = getEffectiveArrivalThreshold(
    arrivedThreshold,
    accuracy,
    targetSpeed
  );
  const effectiveApproachingThreshold = approachingThreshold + accuracyBonus;
  useEffect(() => {
    if (__DEV__)
      gpsComparison()?.effective(
        { arrivedThreshold, approachingThreshold },
        accuracy,
        targetSpeed,
        {
          arrivedThreshold: effectiveArrivedThreshold,
          approachingThreshold: effectiveApproachingThreshold,
        }
      );
  }, [
    arrivedThreshold,
    approachingThreshold,
    accuracy,
    targetSpeed,
    effectiveArrivedThreshold,
    effectiveApproachingThreshold,
  ]);

  // iOSの到着判定では測位を受け取った時点の速度を使う。駅情報の更新だけで
  // 走行中の速度が失効したり、低速時の再判定を迂回したりしないようにする。
  const speedAtReceipt = useMemo(
    () => freshRailSpeed(location, Date.now()),
    [location]
  );
  const arrival = useMemo(() => {
    if (holdingProgress) return false;
    if (latitude == null || longitude == null || !nearestStation) {
      return true;
    }

    // グレース期間は到着を引き起こした駅にのみ適用する
    // 別の駅に対してtrueを返すと誤って駅が進んでしまう
    const inGracePeriod =
      Date.now() - lastArrivedTimeRef.current < ARRIVED_GRACE_PERIOD_MS;
    if (
      inGracePeriod &&
      nearestStation.id === lastArrivedStationIdRef.current
    ) {
      return true;
    }

    if (nearestStation.latitude == null || nearestStation.longitude == null) {
      return true;
    }

    // 到着圏はGPS精度のみで決める。かつては精度劣化(>200m)時にETA仮想時計が同じ駅の
    // 停車を示すなら到着圏を広げるR1(#6366)を併用していたが、Remote Configで有効化して
    // 実走させたところ到着判定がむしろ悪化したため撤去した(R1は最大500mまで到着圏を
    // 広げるので、ETAが実際の運行とずれた区間では駅から遠い地点で到着が確定する)。
    // ETAは測位の棄却(#6939)にのみ使い、到着判定を広げる用途には使わない。
    const point = { latitude, longitude };
    const center = {
      latitude: nearestStation.latitude,
      longitude: nearestStation.longitude,
    };
    const within = isPointWithinRadius(
      point,
      center,
      effectiveArrivedThreshold
    );
    if (
      (nearestStation.line?.transportType ?? nearestStation.transportType) ===
        TransportType.Rail &&
      !getIsPass(nearestStation, location?.timestamp)
    ) {
      const speed =
        within && NEEDS_LOCATION_HEARTBEAT
          ? speedAtReceipt
          : freshRailSpeed(location, Date.now());
      // A stationary or speedless fix just outside the radius can still overlap
      // the confirmed IMU arrival. Do not carry that visit to a distant fix.
      const overlapsStoppedVisit =
        !within &&
        arrived &&
        visit?.source === 'imu' &&
        (speed == null || speed <= MAX_STOP_SPEED_MPS) &&
        accuracy != null &&
        Number.isFinite(accuracy) &&
        accuracy > 0 &&
        getDistance(point, center) <= effectiveArrivedThreshold + accuracy;
      // Keep an IMU arrival through brief positioning jitter during the initial
      // grace period while the error circle still overlaps the arrival radius
      // and speed does not indicate motion.
      const imuAge = visit ? Date.now() - visit.timestamp : -1;
      if (
        overlapsStoppedVisit &&
        visit &&
        sameStop(visit.station, nearestStation) &&
        imuAge >= 0 &&
        imuAge < ARRIVED_GRACE_PERIOD_MS
      ) {
        return true;
      }
      const atSameStop =
        (lastArrivedStationIdRef.current != null &&
          nearestStation.id === lastArrivedStationIdRef.current) ||
        ((within || overlapsStoppedVisit) &&
          arrived &&
          visit?.source === 'imu' &&
          sameStop(visit.station, nearestStation));
      if (
        within &&
        !atSameStop &&
        speed != null &&
        speed > MAX_STOP_SPEED_MPS
      ) {
        // iOSでは停止までの移動が10mに満たないと次の測位が届かない。
        // 明らかな走行中の測位は、配信が途絶えただけで到着に変えない (#7675)。
        return NEEDS_LOCATION_HEARTBEAT && speed < MIN_RAIL_MOVING_SPEED_MPS
          ? 'waiting-for-speed-expiry'
          : false;
      }
      // 地下で駅の取りこぼしを復元した区間には、復元側の測位判定を使う。
      if (
        !within &&
        atSameStop &&
        location &&
        !(recoveryVisit && sameStop(nearestStation, recoveryVisit.arrived))
      ) {
        if (speed != null) return speed <= MAX_STOP_SPEED_MPS;
        // 配信が遅れた測位を発車確認の2点目にしない。
        const age = Date.now() - location.timestamp;
        if (!Number.isFinite(age) || age < 0 || age > LOCATION_TIME_INTERVAL)
          return true;
        const distance = getDistance(point, center);
        const visitKey = visit
          ? `${visit.source}:${visit.station.groupId ?? visit.station.id ?? ''}:${visit.timestamp}`
          : `gps:${nearestStation.id ?? ''}:${lastArrivedTimeRef.current}`;
        const previous =
          outsideFix.current?.visitKey === visitKey ? outsideFix.current : null;
        if (
          !previous ||
          location.timestamp <= previous.timestamp ||
          distance <= previous.distance
        )
          return {
            outside: { visitKey, timestamp: location.timestamp, distance },
          };
        return false;
      }
    }
    return within ? { observedAtMs: Date.now() } : false;
  }, [
    location,
    speedAtReceipt,
    recoveryVisit,
    arrived,
    visit,
    effectiveArrivedThreshold,
    accuracy,
    latitude,
    longitude,
    nearestStation,
    holdingProgress,
  ]);
  const [speedExpiry, setSpeedExpiry] = useState<{
    fix: NonNullable<typeof location>;
    observedAtMs: number;
  } | null>(null);
  const waitingForSpeedExpiry = arrival === 'waiting-for-speed-expiry';
  const canRecheckSpeed =
    waitingForSpeedExpiry &&
    !autoModeEnabled &&
    location !== supersededLocation;
  // タイマー発火と同じ描画で棄却やモード変更が反映される場合もある。
  const expiredArrival =
    canRecheckSpeed && speedExpiry?.fix === location ? speedExpiry : null;
  const isArrived = waitingForSpeedExpiry ? !!expiredArrival : Boolean(arrival);
  const observedAtMs =
    typeof arrival === 'object'
      ? arrival.observedAtMs
      : expiredArrival?.observedAtMs;

  useEffect(() => {
    if (!canRecheckSpeed || !location) return;
    // 測位から10秒ちょうどまでは有効。遅延配信でも受信時刻から待ち直さない。
    const expiresAt = Math.floor(railSpeedValidUntil(location)) + 1;
    let timer: ReturnType<typeof setTimeout>;
    const check = () => {
      const now = Date.now();
      if (now < location.timestamp) return;
      const remaining = expiresAt - now;
      if (remaining > 0) {
        timer = setTimeout(check, remaining);
        return;
      }
      const correction = store.get(manualStationCorrectionAtom);
      if (
        store.get(locationAtom) !== location ||
        store.get(supersededLocationAtom) === location ||
        store.get(autoModeEnabledAtom) ||
        (correction?.location === location &&
          correction.stations === store.get(stationsAtom))
      )
        return;
      setSpeedExpiry({ fix: location, observedAtMs: now });
    };
    check();
    return () => clearTimeout(timer);
  }, [canRecheckSpeed, location, store]);

  const isApproaching = useMemo((): boolean => {
    if (
      latitude == null ||
      longitude == null ||
      approachingStation == null ||
      approachingStation.latitude == null ||
      approachingStation.longitude == null
    ) {
      return false;
    }

    return isPointWithinRadius(
      { latitude, longitude },
      {
        latitude: approachingStation.latitude as number,
        longitude: approachingStation.longitude as number,
      },
      effectiveApproachingThreshold
    );
  }, [effectiveApproachingThreshold, latitude, longitude, approachingStation]);

  const sendApproachingNotification = useCallback(
    async (s: Station, notifyType: NotifyType) => {
      const stationNumberIndex = getStationNumberIndex(s);
      const stationNumber =
        s.stationNumbers?.[stationNumberIndex]?.stationNumber;
      const stationNumberMaybeEmpty = `${
        stationNumber ? `(${stationNumber})` : ''
      }`;
      const station = `${isJapanese ? s.name : s.nameRoman}${stationNumberMaybeEmpty}`;
      await sendNotificationAsync({
        title: translate('announcementTitle'),
        body: translate(
          notifyType === 'APPROACHING'
            ? 'notificationApproaching'
            : 'notificationArrived',
          { station }
        ),
      });
    },
    [getStationNumberIndex]
  );

  useEffect(() => {
    const gpsAvailable =
      canGoForward &&
      location === store.get(locationAtom) &&
      (visit ?? undefined) === store.get(currentStationVisitAtom) &&
      !holdingProgress &&
      !store.get(holdingImuProgressAtom);
    const approach =
      etaApproachStation ??
      (gpsAvailable &&
      isApproaching &&
      !store.get(activeImuDepartureAtom)?.etaDeparture
        ? approachingStation
        : null);
    const arrivalStation =
      imuArrivalStation ?? (gpsAvailable && isArrived ? nearestStation : null);
    if (
      approach?.id != null &&
      targetStationIds.includes(approach.id) &&
      approach.id !== approachingNotifiedIdRef.current
    ) {
      void sendApproachingNotification(approach, 'APPROACHING').catch(() => {});
      approachingNotifiedIdRef.current = approach.id;
    }
    if (
      arrivalStation?.id != null &&
      targetStationIds.includes(arrivalStation.id) &&
      arrivalStation.id !== arrivedNotifiedIdRef.current
    ) {
      void sendApproachingNotification(arrivalStation, 'ARRIVED').catch(
        () => {}
      );
      arrivedNotifiedIdRef.current = arrivalStation.id;
    }
  }, [
    canGoForward,
    location,
    etaApproachStation,
    imuArrivalStation,
    holdingProgress,
    visit,
    store,
    isApproaching,
    isArrived,
    approachingStation,
    nearestStation,
    sendApproachingNotification,
    targetStationIds,
  ]);

  useEffect(() => {
    // 次駅が変わった場合は通知済みフラグをクリアし、新しい区間で再通知できるようにする
    if (
      lastNotifiedWrongDirectionStationIdRef.current !== null &&
      lastNotifiedWrongDirectionStationIdRef.current !== nextStationId
    ) {
      lastNotifiedWrongDirectionStationIdRef.current = null;
    }

    if (
      !wrongDirectionNotifyEnabled ||
      (!isWrongDirection && !isLoopLineWrongDirection) ||
      nextStationId == null ||
      lastNotifiedWrongDirectionStationIdRef.current === nextStationId
    ) {
      return;
    }

    const bodyKey = isLoopLineWrongDirection
      ? 'wrongDirectionLoopLineWarning'
      : 'wrongDirectionWarning';
    sendNotificationAsync({
      title: translate('wrongDirectionNotificationTitle'),
      body: translate(bodyKey),
    }).catch(() => {});
    lastNotifiedWrongDirectionStationIdRef.current = nextStationId;
  }, [
    isWrongDirection,
    isLoopLineWrongDirection,
    nextStationId,
    wrongDirectionNotifyEnabled,
  ]);

  useEffect(() => {
    if (
      !nearestStation ||
      location !== store.get(locationAtom) ||
      (visit ?? undefined) !== store.get(currentStationVisitAtom) ||
      holdingProgress ||
      store.get(holdingImuProgressAtom)
    ) {
      return;
    }

    const correction = store.get(manualStationCorrectionAtom);
    if (
      correction &&
      correction.location === location &&
      correction.stations === store.get(stationsAtom)
    ) {
      return;
    }

    const departure = store.get(activeImuDepartureAtom);
    if (
      departure?.etaDeparture &&
      !departure.etaApproaching &&
      location &&
      location.timestamp >
        (departure.unresolvedRestart?.observedAtMs ??
          departure.etaDeparture.observedAtMs) &&
      Date.now() - location.timestamp <= LOCATION_TIME_INTERVAL &&
      isApproaching &&
      !isArrived &&
      !getIsPass(nearestStation, location?.timestamp) &&
      approachingStation?.id != null &&
      (approachingStation.id === departure.target.id ||
        (departure.target.groupId != null &&
          approachingStation.groupId === departure.target.groupId))
    ) {
      store.set(markImuEtaApproachAtom, departure);
    }

    if (typeof arrival === 'object' && arrival.outside) {
      if (
        !outsideFix.current ||
        outsideFix.current.visitKey !== arrival.outside.visitKey ||
        arrival.outside.timestamp > outsideFix.current.timestamp
      )
        outsideFix.current = arrival.outside;
    } else {
      outsideFix.current = null;
    }
    if (!isArrived) lastArrivedStationIdRef.current = null;
    if (observedAtMs != null) {
      lastArrivedTimeRef.current = observedAtMs;
      lastArrivedStationIdRef.current = nearestStation.id ?? null;
    }
    const observedStation = isArrived ? nearestStation : passedStation;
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
      !getIsPass(nearestStation, location?.timestamp) &&
      store.set(
        applyGpsRecoveryAtom,
        nearestStation,
        location,
        nextAfterNearest
      )
    )
      return;

    // 値が変わらない場合はprevをそのまま返し、新オブジェクト生成による
    // 全購読者への不要な再レンダー通知を避ける
    setStation((prev) => {
      const approaching =
        !isArrived &&
        !getIsPass(nearestStation, location?.timestamp) &&
        isApproaching;
      // 到着していない間に、到着圏を取りこぼした通過駅を通り過ぎていたら現在駅を進める。
      // 到着は扱わない(arrivedはfalseのまま)ので、到着通知・ETAの基準駅は動かない。
      const station = (() => {
        if (isArrived) {
          return prev.station?.id !== nearestStation.id
            ? nearestStation
            : prev.station;
        }
        if (passedStation && prev.station?.id !== passedStation.id) {
          return passedStation;
        }
        return prev.station;
      })();
      const confirmedStation = approaching ? approachingStation : null;
      if (
        prev.approachingStation === confirmedStation &&
        prev.approaching === approaching &&
        prev.arrived === isArrived &&
        prev.station === station
      ) {
        return prev;
      }
      return {
        ...prev,
        approaching,
        approachingStation: confirmedStation,
        arrived: isArrived,
        station,
      };
    });

    const recovery = store.get(lastGpsRecoveryAtom);
    if (recovery && location && location === store.get(locationAtom)) {
      store.set(lastUsableRecoveryFixAtom, location);
    }

    if (isArrived && !getIsPass(nearestStation, location?.timestamp)) {
      setNavigation((prev) =>
        prev.stationForHeader?.id !== nearestStation.id
          ? { ...prev, stationForHeader: nearestStation }
          : prev
      );
    }
  }, [
    isApproaching,
    isArrived,
    nearestStation,
    nextAfterNearest,
    passedStation,
    correctedStation,
    approachingStation,
    arrival,
    observedAtMs,
    holdingProgress,
    visit,
    location,
    store,
    setNavigation,
    setStation,
  ]);
};
