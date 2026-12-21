import * as Location from 'expo-location';
import getDistance from 'geolib/es/getDistance';
import { useAtomValue } from 'jotai';
import { useCallback, useEffect, useMemo, useRef } from 'react';
import type { GetTrainRouteQueryVariables } from '~/@types/graphql';
import { LOCATION_TASK_NAME } from '~/constants';
import {
  GET_CONNECTED_TRAIN_ROUTE,
  GET_ESTIMATED_CONNECTED_TRAIN_ROUTE,
  GET_ESTIMATED_TRAIN_ROUTE,
  GET_TRAIN_ROUTE,
} from '~/lib/graphql/queries';
import { store } from '~/store';
import { locationAtom } from '~/store/atoms/location';
import { manualStationCorrectionAtom } from '~/store/atoms/manualStationCorrection';
import { autoModeEnabledAtom } from '~/store/atoms/navigation';
import { resetFirstSpeechAtom } from '~/store/atoms/speech';
import {
  alignTrainRouteSegments,
  buildRouteLegInputs,
  type RouteLegInput,
} from '~/utils/currentLineGroupStations';
import {
  planLegTimings,
  type StopTiming,
  speedProfileForDuration,
  toStopTiming,
} from '~/utils/trainRouteTiming';
import { generateTrainSpeedProfile } from '~/utils/trainSpeed';
import {
  selectedBoundAtom,
  selectedDirectionAtom,
  stationAtom,
  stationsAtom,
} from '../store/atoms/station';
import dropEitherJunctionStation from '../utils/dropJunctionStation';
import getIsPass from '../utils/isPass';
import { useAutoModeEstimatedEnabled } from './useAutoModeEstimatedEnabled';
import { useCurrentTrainType } from './useCurrentTrainType';
import { useGraphQLQuery } from './useGraphQLQuery';
import { useLoopLine } from './useLoopLine';

// 終点到着後、方面を逆転して折り返すまでの待機時間。
// step のインターバルが1秒間隔のため、ティック数（≒秒数）としてそのまま扱う。
const TERMINAL_DWELL_TICKS = 60;

// 途中の停車駅で止まるティック数の下限。到着の判定を通すため、駅に着いたら
// 少なくともこれだけ止まる。見込みの無い区間(Legacy の値で走る区間や、推定が
// 通過扱いにしている駅)では、この値だけ止まる(見込みに合わせる前と同じ長さ)。
const MIN_DWELL_TICKS = 2;

type TrainRouteSegment = {
  station?: {
    id?: number | null;
    groupId?: number | null;
    trackDistanceFromPrevious?: number | null;
  } | null;
  distanceFromPrevious?: number | null;
  maxAcceleration?: number | null;
  maxDeceleration?: number | null;
  maxSpeed?: number | null;
  arrivalCumulativeMinutes?: number | null;
  departureCumulativeMinutes?: number | null;
};
type TrainRouteData = {
  trainRoute: { segments?: TrainRouteSegment[] | null };
};
type ConnectedTrainRouteVariables = {
  fromStationId: number;
  toStationId: number;
  legs: RouteLegInput[];
};

// 乗換駅は前の区間の降車と次の区間の乗車の 2 行で返る。駅リストには降車の行を残し、
// 出発の見込みだけを乗車の行から取る。乗換の徒歩と待ち時間は、その駅での停車になる
const mergeJunctionSegments = (
  first: TrainRouteSegment,
  last: TrainRouteSegment
): TrainRouteSegment => ({
  ...first,
  departureCumulativeMinutes: last.departureCumulativeMinutes,
});

// locationAtom は書くたびに新しいオブジェクトへ置き換わり、座標を購読する走行画面の
// フックが一斉に再評価される。終点での停車や経路の取得待ちの間は毎ティック同じ座標・
// speed=0 を書くことになるため、緯度・経度・海抜高度・速度・方位・精度が前回と同じなら書かない。
// 実機の iOS も停車中は変位ゲート(distanceInterval)で測位が届かないので、それに揃う。
const setSimulatedLocation = (next: Location.LocationObject): void => {
  const prev = store.get(locationAtom)?.coords;
  const { coords } = next;
  if (
    prev &&
    prev.latitude === coords.latitude &&
    prev.longitude === coords.longitude &&
    prev.mslAltitude === coords.mslAltitude &&
    prev.speed === coords.speed &&
    prev.heading === coords.heading &&
    prev.accuracy === coords.accuracy
  ) {
    return;
  }
  store.set(locationAtom, next);
};

export const useSimulationMode = (): void => {
  const currentStation = useAtomValue(stationAtom);
  const rawStations = useAtomValue(stationsAtom);
  const selectedDirection = useAtomValue(selectedDirectionAtom);
  const autoModeEnabled = useAtomValue(autoModeEnabledAtom);
  const manualCorrection = useAtomValue(manualStationCorrectionAtom);
  const handledCorrectionRef = useRef(manualCorrection);

  const currentStationRef = useRef(currentStation);
  currentStationRef.current = currentStation;

  const trainType = useCurrentTrainType();
  const { isLoopLine } = useLoopLine();

  const segmentIndexRef = useRef(0);
  const childIndexRef = useRef(0);
  const speedProfilesRef = useRef<number[][]>([]);
  // 区間ごとの、着いた駅で止まるティック数(終点は使わない)
  const dwellTicksRef = useRef<number[]>([]);
  const segmentProgressDistanceRef = useRef(0);
  const dwellPendingRef = useRef(false);
  // 終点到着後、方面を逆転して折り返すまで終点で停車し続けたティック数
  const terminalDwellCountRef = useRef(0);
  // 方面逆転中フラグ。新しい進行方向の速度プロファイルが再生成されるまで
  // 終点で停車したまま待機し、旧方向のプロファイル/ジオメトリでの誤stepを防ぐ。
  const reversingRef = useRef(false);
  // 区間ごとの (waypoints, cumulativeDistances) キャッシュ。
  // step() は毎秒呼ばれる。区間が変わらない限り cumulativeDistances は同じなので、
  // waypoints 毎の getDistance / reduce を毎ティック走らせる必要は無い。
  type SegmentGeometry = {
    waypoints: { latitude: number; longitude: number }[];
    cumulativeDistances: number[];
    totalDistance: number;
  };
  const segmentGeometryCacheRef = useRef<SegmentGeometry[]>([]);

  const stations = useMemo(
    () => dropEitherJunctionStation(rawStations, selectedDirection),
    [rawStations, selectedDirection]
  );

  const maybeRevsersedStations = useMemo(
    () =>
      // ループ線では INBOUND/OUTBOUND の進行方向が非ループ線と逆になる
      (
        isLoopLine
          ? selectedDirection !== 'INBOUND'
          : selectedDirection === 'INBOUND'
      )
        ? stations
        : stations.slice().reverse(),
    [stations, selectedDirection, isLoopLine]
  );

  const enabled = useMemo(() => {
    return autoModeEnabled;
  }, [autoModeEnabled]);

  // シミュレーション区間全体 (先頭駅→末尾駅) の距離・最高速度・加減速度を
  // バックエンドから取得し、路線種別/種別ベースの定数テーブルを廃してサーバー側の
  // 実測値に委譲する。
  const fromStationId = maybeRevsersedStations[0]?.id;
  const toStationId = maybeRevsersedStations.at(-1)?.id;

  // 経路検索の乗換経路は系統ごとの駅をつないだ駅リストになっている。1 系統を前提に
  // した trainRoute では引けないので区間(legs)を渡す。終点で折り返した後(OUTBOUND)も
  // 同じ区間を逆順にして渡す(乗換経路は useLoopLine が環状線として扱わない)。
  // 乗換駅は前後の路線の駅として 2 回並んでおり、dropEitherJunctionStation で片方を
  // 落とした駅リストでは区間の境目を取れないので、落とす前の駅リストから組み立てる
  const isReversed = selectedDirection === 'OUTBOUND';
  const routeLegs = useMemo(
    () =>
      selectedDirection && !isLoopLine
        ? buildRouteLegInputs(rawStations, isReversed)
        : null,
    [rawStations, selectedDirection, isReversed, isLoopLine]
  );
  const canFetchTrainRoute =
    enabled &&
    fromStationId != null &&
    toStationId != null &&
    fromStationId !== toStationId;

  // auto_mode_estimated_enabled が true なら、区間の値を到着時間推定のモデル
  // (model: Estimated)で取り、ETA と同じ時間で走らせる。model を知らない StationAPI では
  // クエリ全体がエラーになるので、そのときだけ従来の問い合わせ(Legacy)に戻す。
  // false・未配信なら最初から Legacy で引く
  const singleVariables = {
    fromStationId: fromStationId ?? 0,
    toStationId: toStationId ?? 0,
    lineGroupId: trainType?.groupId,
  };
  const connectedVariables: ConnectedTrainRouteVariables = {
    fromStationId: routeLegs?.[0]?.fromStationId ?? 0,
    toStationId: routeLegs?.at(-1)?.toStationId ?? 0,
    legs: routeLegs ?? [],
  };
  const skipSingle = !canFetchTrainRoute || !!routeLegs;
  const skipConnected = !canFetchTrainRoute || !routeLegs;
  const estimatedEnabled = useAutoModeEstimatedEnabled();

  const { data: estimatedSingleData, error: estimatedSingleError } =
    useGraphQLQuery<TrainRouteData, GetTrainRouteQueryVariables>(
      GET_ESTIMATED_TRAIN_ROUTE,
      { variables: singleVariables, skip: skipSingle || !estimatedEnabled }
    );
  const { data: legacySingleData, error: legacySingleError } = useGraphQLQuery<
    TrainRouteData,
    GetTrainRouteQueryVariables
  >(GET_TRAIN_ROUTE, {
    variables: singleVariables,
    skip: skipSingle || (estimatedEnabled && !estimatedSingleError),
  });
  const { data: estimatedConnectedData, error: estimatedConnectedError } =
    useGraphQLQuery<TrainRouteData, ConnectedTrainRouteVariables>(
      GET_ESTIMATED_CONNECTED_TRAIN_ROUTE,
      {
        variables: connectedVariables,
        skip: skipConnected || !estimatedEnabled,
      }
    );
  const { data: legacyConnectedData, error: legacyConnectedError } =
    useGraphQLQuery<TrainRouteData, ConnectedTrainRouteVariables>(
      GET_CONNECTED_TRAIN_ROUTE,
      {
        variables: connectedVariables,
        skip: skipConnected || (estimatedEnabled && !estimatedConnectedError),
      }
    );

  // skip していても同じ queryKey のキャッシュがあれば data が返るので、どちらを使うかは
  // フラグとエラーで決める
  const useLegacySingle = !estimatedEnabled || !!estimatedSingleError;
  const useLegacyConnected = !estimatedEnabled || !!estimatedConnectedError;
  const singleTrainRouteData: TrainRouteData | undefined = useLegacySingle
    ? legacySingleData
    : estimatedSingleData;
  const connectedTrainRouteData = useLegacyConnected
    ? legacyConnectedData
    : estimatedConnectedData;
  const estimatedTrainRouteError = !estimatedEnabled
    ? undefined
    : routeLegs
      ? estimatedConnectedError
      : estimatedSingleError;
  const legacyTrainRouteError = routeLegs
    ? legacyConnectedError
    : legacySingleError;

  // 単一系統の直通でも乗換経路でも、接続駅は路線ごとに返るため進行順の駅リストに揃える
  const trainRouteSegments = useMemo((): TrainRouteSegment[] | null => {
    const data = routeLegs ? connectedTrainRouteData : singleTrainRouteData;
    const segments = data?.trainRoute?.segments;
    return segments
      ? alignTrainRouteSegments(
          segments,
          maybeRevsersedStations,
          mergeJunctionSegments
        )
      : null;
  }, [
    routeLegs,
    singleTrainRouteData,
    connectedTrainRouteData,
    maybeRevsersedStations,
  ]);

  const resolveStartIndex = useCallback((): number => {
    const cs = currentStationRef.current;
    const directIndex = maybeRevsersedStations.findIndex(
      (s) => s.id === cs?.id
    );
    if (directIndex !== -1 && !getIsPass(maybeRevsersedStations[directIndex])) {
      return directIndex;
    }

    // 対象路線に含まれない駅の場合、座標から路線上の最寄り停車駅を探す
    if (cs?.latitude != null && cs?.longitude != null) {
      let minDistance = Number.POSITIVE_INFINITY;
      let nearestIndex = 0;
      for (let idx = 0; idx < maybeRevsersedStations.length; idx++) {
        const s = maybeRevsersedStations[idx];
        if (getIsPass(s)) {
          continue;
        }
        if (s.latitude != null && s.longitude != null) {
          const d = getDistance(
            {
              latitude: cs.latitude,
              longitude: cs.longitude,
            },
            { latitude: s.latitude, longitude: s.longitude }
          );
          if (d < minDistance) {
            minDistance = d;
            nearestIndex = idx;
          }
        }
      }
      return nearestIndex;
    }

    return 0;
  }, [maybeRevsersedStations]);

  useEffect(() => {
    if (!enabled) {
      return;
    }

    const stopLocationUpdates = async () => {
      const hasStarted =
        await Location.hasStartedLocationUpdatesAsync(LOCATION_TASK_NAME);
      if (hasStarted) {
        await Location.stopLocationUpdatesAsync(LOCATION_TASK_NAME);
      }
    };

    stopLocationUpdates();
  }, [enabled]);

  // trainRoute クエリのエラーをログに記録。Estimated のエラーは Legacy に戻して
  // 走り続けられるので警告に留める
  useEffect(() => {
    if (estimatedTrainRouteError) {
      console.warn(
        '[useSimulationMode] trainRoute(model: Estimated) query error; falling back to Legacy:',
        estimatedTrainRouteError
      );
    }
  }, [estimatedTrainRouteError]);
  useEffect(() => {
    if (legacyTrainRouteError) {
      console.error(
        '[useSimulationMode] trainRoute query error:',
        legacyTrainRouteError
      );
    }
  }, [legacyTrainRouteError]);

  useEffect(() => {
    const segments = trainRouteSegments;
    if (!segments || segments.length === 0) {
      // 駅リストが変わって新しい trainRoute がまだ無い(取得中・取得失敗)ときに
      // 旧経路のプロファイル/ジオメトリを残すと、新しい駅リストの位置で旧経路を
      // 走ってしまう。消しておけば、タイマーは新しいプロファイルが揃うまで停車して待つ
      speedProfilesRef.current = [];
      dwellTicksRef.current = [];
      segmentGeometryCacheRef.current = [];
      return;
    }

    // 進行順に照合済みの segments を、駅IDではなく配列位置で参照する。
    // 同一駅IDが非隣接位置に複数回出現するケース(接続駅の再登場等)があり、
    // ID をキーにしたルックアップだと後勝ちで別位置の値を誤って使ってしまうため。
    const speedProfiles: number[][] = new Array(maybeRevsersedStations.length);
    const segmentGeometry: SegmentGeometry[] = new Array(
      maybeRevsersedStations.length
    );
    const dwellTicks: number[] = new Array(maybeRevsersedStations.length).fill(
      MIN_DWELL_TICKS
    );
    const emptyGeometry: SegmentGeometry = {
      waypoints: [],
      cumulativeDistances: [],
      totalDistance: 0,
    };

    // 到着・出発の見込み(model: Estimated)があれば、停車駅から次の停車駅までを
    // その時間で走り切る巡航速度で走り、推定の停車時間だけ止まる。ETA と同じ時間に
    // なる。1 駅でも見込みが無ければ(Legacy の値・バスの経路)、従来どおり
    // 区間の最高速度で走る
    const stopIndices: number[] = [];
    maybeRevsersedStations.forEach((s, i) => {
      if (s && !getIsPass(s)) {
        stopIndices.push(i);
      }
    });
    const timings: (StopTiming | null)[] = segments.map(toStopTiming);
    const legTimings =
      timings.length === maybeRevsersedStations.length
        ? planLegTimings(timings, stopIndices)
        : null;
    const legTimingByStart = new Map(
      (legTimings ?? []).map((leg, j) => [stopIndices[j], leg])
    );
    // 始点の出発からの、計画上の出発時刻と、実際に走らせた時間(秒 = ティック)。
    // 区間ごとの 1 秒未満の端数は、計画上の到着時刻に合わせて次の区間で吸収するので、
    // 終点までに積み上がらない
    let plannedDepartureSec = 0;
    let elapsedSec = 0;

    for (
      let curMapIndex = 0;
      curMapIndex < maybeRevsersedStations.length;
      curMapIndex++
    ) {
      const cur = maybeRevsersedStations[curMapIndex];
      if (!cur || getIsPass(cur)) {
        // 通過駅は速度プロファイル生成対象外
        speedProfiles[curMapIndex] = [];
        segmentGeometry[curMapIndex] = emptyGeometry;
        continue;
      }

      // 次の停車駅インデックスを線形探索
      let nextStationIndex = -1;
      for (let i = curMapIndex + 1; i < maybeRevsersedStations.length; i++) {
        const s = maybeRevsersedStations[i];
        if (s && !getIsPass(s)) {
          nextStationIndex = i;
          break;
        }
      }
      if (nextStationIndex === -1) {
        speedProfiles[curMapIndex] = [];
        segmentGeometry[curMapIndex] = emptyGeometry;
        continue;
      }
      const next = maybeRevsersedStations[nextStationIndex];
      const arrivalSegment = segments[nextStationIndex];
      if (
        !next ||
        cur.latitude == null ||
        cur.longitude == null ||
        next.latitude == null ||
        next.longitude == null ||
        arrivalSegment?.maxSpeed == null ||
        arrivalSegment?.maxAcceleration == null ||
        arrivalSegment?.maxDeceleration == null
      ) {
        speedProfiles[curMapIndex] = [];
        segmentGeometry[curMapIndex] = emptyGeometry;
        // 走らせない区間のぶん、計画の時刻を進めて次の区間の基準にする
        const skippedLeg = legTimingByStart.get(curMapIndex);
        if (skippedLeg) {
          plannedDepartureSec += skippedLeg.runSec + (skippedLeg.dwellSec ?? 0);
          elapsedSec = plannedDepartureSec;
        }
        continue;
      }

      // step() で参照する waypoints と累積距離を一度だけ計算してキャッシュする。
      // 距離は駅ごとの trackDistanceFromPrevious(直前の駅からの線路の長さ)を積算する。
      // 線路データの無い区間や乗換経路の各区間の先頭では null になるので、
      // distanceFromPrevious(駅の座標どうしの直線距離)で代える。
      // 位置は駅の座標を直線で結んだ上を動かすため、カーブの多い区間では
      // 報告する速度(coords.speed)より座標の変位の方が小さくなる。
      const waypoints: { latitude: number; longitude: number }[] = [
        {
          latitude: cur.latitude as number,
          longitude: cur.longitude as number,
        },
      ];
      const cumulative: number[] = [0];
      let distanceForNextStation = 0;
      for (let idx = curMapIndex + 1; idx <= nextStationIndex; idx++) {
        const wp = maybeRevsersedStations[idx];
        if (!wp || wp.latitude == null || wp.longitude == null) {
          continue;
        }
        const segment = segments[idx];
        distanceForNextStation +=
          segment?.station?.trackDistanceFromPrevious ??
          segment?.distanceFromPrevious ??
          0;
        waypoints.push({
          latitude: wp.latitude as number,
          longitude: wp.longitude as number,
        });
        cumulative.push(distanceForNextStation);
      }

      segmentGeometry[curMapIndex] = {
        waypoints,
        cumulativeDistances: cumulative,
        totalDistance: distanceForNextStation,
      };

      const legTiming = legTimingByStart.get(curMapIndex);
      const isFinalLeg = nextStationIndex === stopIndices.at(-1);
      let timedProfile: number[] | null = null;
      if (legTiming) {
        const plannedArrivalSec = plannedDepartureSec + legTiming.runSec;
        plannedDepartureSec = plannedArrivalSec + (legTiming.dwellSec ?? 0);
        timedProfile =
          speedProfileForDuration({
            distance: distanceForNextStation,
            seconds: plannedArrivalSec - elapsedSec,
            accel: arrivalSegment.maxAcceleration,
            decel: arrivalSegment.maxDeceleration,
          })?.profile ?? null;
        // 推定が通過扱いにしている駅では停車時間の見込みが無いので、下限だけ止まる
        if (!isFinalLeg) {
          dwellTicks[curMapIndex] = Math.max(
            MIN_DWELL_TICKS,
            legTiming.dwellSec ?? 0
          );
        }
      }

      const speedProfile =
        timedProfile ??
        generateTrainSpeedProfile({
          distance: distanceForNextStation,
          maxSpeed: arrivalSegment.maxSpeed,
          accel: arrivalSegment.maxAcceleration,
          decel: arrivalSegment.maxDeceleration,
          interval: 1,
        });
      elapsedSec +=
        speedProfile.length + (isFinalLeg ? 0 : dwellTicks[curMapIndex]);

      let profileDistance = 0;
      for (let i = 0; i < speedProfile.length; i++) {
        profileDistance += speedProfile[i] ?? 0;
      }
      if (profileDistance === 0) {
        speedProfiles[curMapIndex] = speedProfile.map(() => 0);
      } else {
        const ratio = distanceForNextStation / profileDistance;
        const corrected = new Array<number>(speedProfile.length);
        for (let i = 0; i < speedProfile.length; i++) {
          corrected[i] = (speedProfile[i] ?? 0) * ratio;
        }
        speedProfiles[curMapIndex] = corrected;
      }
    }

    segmentIndexRef.current = resolveStartIndex();
    speedProfilesRef.current = speedProfiles;
    dwellTicksRef.current = dwellTicks;
    segmentGeometryCacheRef.current = segmentGeometry;
    childIndexRef.current = 0;
    segmentProgressDistanceRef.current = 0;
    dwellPendingRef.current = false;
    terminalDwellCountRef.current = 0;
    // 新しい方向の速度プロファイルが揃ったので折り返し待機を解除する
    reversingRef.current = false;
  }, [maybeRevsersedStations, trainRouteSegments, resolveStartIndex]);

  const step = useCallback(
    (speed: number) => {
      if (maybeRevsersedStations.length === 0) {
        return;
      }

      // 駅リスト更新でsegmentIndexが不正化しても自動進行が止まらないように正規化する
      const normalizedSegmentIndex = Math.min(
        Math.max(segmentIndexRef.current, 0),
        maybeRevsersedStations.length - 1
      );
      if (normalizedSegmentIndex !== segmentIndexRef.current) {
        segmentIndexRef.current = normalizedSegmentIndex;
        childIndexRef.current = 0;
        segmentProgressDistanceRef.current = 0;
      }

      const geometry = segmentGeometryCacheRef.current[normalizedSegmentIndex];
      // geometry が空 (= 当該駅から先に停車駅が無い / 通過駅) の場合は終端扱い
      if (!geometry || geometry.waypoints.length === 0) {
        segmentIndexRef.current = 0;
        childIndexRef.current = 0;
        segmentProgressDistanceRef.current = 0;
        const firstStation = maybeRevsersedStations[0];
        if (firstStation?.latitude != null && firstStation?.longitude != null) {
          setSimulatedLocation({
            timestamp: Date.now(),
            coords: {
              latitude: firstStation.latitude,
              longitude: firstStation.longitude,
              accuracy: 0,
              altitude: null,
              mslAltitude: null,
              altitudeAccuracy: null,
              speed: 0,
              heading: null,
            },
          });
        }
        return;
      }

      const { waypoints, cumulativeDistances, totalDistance } = geometry;
      const progressedDistance = segmentProgressDistanceRef.current + speed;
      const nextProgressDistance = Math.min(progressedDistance, totalDistance);
      const moveDistance = Math.max(
        0,
        nextProgressDistance - segmentProgressDistanceRef.current
      );

      // 累積距離は単調増加なので二分探索で targetWaypointIndex を求める。
      // findIndex の線形走査より小さい区間でも O(log n) で済む。
      let lo = 0;
      let hi = cumulativeDistances.length - 1;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if ((cumulativeDistances[mid] ?? 0) >= nextProgressDistance) {
          hi = mid;
        } else {
          lo = mid + 1;
        }
      }
      const targetWaypointIndex = lo;

      const targetWaypoint = waypoints[targetWaypointIndex];
      if (!targetWaypoint) {
        return;
      }

      let targetLatitude = targetWaypoint.latitude;
      let targetLongitude = targetWaypoint.longitude;

      if (targetWaypointIndex > 0) {
        const prevWaypoint = waypoints[targetWaypointIndex - 1];
        const prevDistance = cumulativeDistances[targetWaypointIndex - 1] ?? 0;
        const targetDistance = cumulativeDistances[targetWaypointIndex] ?? 0;
        const distanceDelta = targetDistance - prevDistance;

        if (prevWaypoint && distanceDelta > 0) {
          const ratio = (nextProgressDistance - prevDistance) / distanceDelta;
          targetLatitude =
            prevWaypoint.latitude +
            (targetWaypoint.latitude - prevWaypoint.latitude) * ratio;
          targetLongitude =
            prevWaypoint.longitude +
            (targetWaypoint.longitude - prevWaypoint.longitude) * ratio;
        }
      }

      setSimulatedLocation({
        timestamp: Date.now(),
        coords: {
          latitude: targetLatitude,
          longitude: targetLongitude,
          accuracy: 0,
          altitude: null,
          mslAltitude: null,
          altitudeAccuracy: null,
          speed: moveDistance,
          heading: null,
        },
      });
      segmentProgressDistanceRef.current = nextProgressDistance;
    },
    [maybeRevsersedStations]
  );

  useEffect(() => {
    if (!enabled || stations.length === 0) {
      return;
    }

    // アプリが認識している現在駅から開始位置を決定
    const targetIndex = resolveStartIndex();
    const targetStation = maybeRevsersedStations[targetIndex];

    if (targetStation?.latitude != null && targetStation?.longitude != null) {
      setSimulatedLocation({
        timestamp: Date.now(),
        coords: {
          accuracy: null,
          altitude: null,
          mslAltitude: null,
          altitudeAccuracy: null,
          speed: null,
          heading: null,
          latitude: targetStation.latitude,
          longitude: targetStation.longitude,
        },
      });
      segmentIndexRef.current = targetIndex;
      childIndexRef.current = 0;
      segmentProgressDistanceRef.current = 0;
    }
  }, [enabled, stations.length, maybeRevsersedStations, resolveStartIndex]);

  // 通常の到着による現在駅更新ではリセットせず、手動選択だけを走行位置に反映する。
  useEffect(() => {
    if (handledCorrectionRef.current === manualCorrection) return;
    if (
      !enabled ||
      !manualCorrection ||
      manualCorrection.stations !== rawStations
    ) {
      handledCorrectionRef.current = manualCorrection;
      return;
    }
    const selected = manualCorrection.station;
    // 同じ駅IDが経路内に再登場しても、選択した出現位置を維持する。
    const selectedIndex = maybeRevsersedStations.indexOf(selected);
    const directIndex =
      selectedIndex >= 0
        ? selectedIndex
        : maybeRevsersedStations.findIndex((s) => s.id === selected.id);
    // 経路上の接続駅は進行方向によって片側の駅オブジェクトが除かれる。
    const targetIndex =
      directIndex >= 0 || !manualCorrection.stations.includes(selected)
        ? directIndex
        : maybeRevsersedStations.findIndex(
            (s) => s.groupId === selected.groupId
          );
    const target = maybeRevsersedStations[targetIndex];
    if (
      targetIndex < 0 ||
      target.latitude == null ||
      target.longitude == null
    ) {
      handledCorrectionRef.current = manualCorrection;
      return;
    }

    // 通過駅には独立した速度列がないので、その駅を含む停車駅間の途中へ移す。
    let segmentIndex = targetIndex;
    while (
      segmentIndex > 0 &&
      getIsPass(maybeRevsersedStations[segmentIndex])
    ) {
      segmentIndex -= 1;
    }
    const geometry = segmentGeometryCacheRef.current[segmentIndex];
    if (!trainRouteSegments?.length || !geometry) return; // 経路取得後に再試行する。
    const waypointIndex =
      maybeRevsersedStations
        .slice(segmentIndex, targetIndex + 1)
        .filter((s) => s.latitude != null && s.longitude != null).length - 1;
    const distance = geometry.cumulativeDistances[waypointIndex] ?? 0;
    const speeds = speedProfilesRef.current[segmentIndex] ?? [];
    let childIndex = 0;
    let elapsedDistance = 0;
    while (
      childIndex < speeds.length &&
      elapsedDistance + speeds[childIndex] <= distance
    ) {
      elapsedDistance += speeds[childIndex];
      childIndex += 1;
    }
    segmentIndexRef.current = segmentIndex;
    childIndexRef.current = childIndex;
    segmentProgressDistanceRef.current = distance;
    dwellPendingRef.current = false;
    terminalDwellCountRef.current = 0;
    reversingRef.current = false;
    handledCorrectionRef.current = manualCorrection;
    setSimulatedLocation({
      timestamp: Date.now(),
      coords: {
        latitude: target.latitude,
        longitude: target.longitude,
        accuracy: 0,
        altitude: null,
        mslAltitude: null,
        altitudeAccuracy: null,
        speed: 0,
        heading: null,
      },
    });
  }, [
    enabled,
    manualCorrection,
    rawStations,
    maybeRevsersedStations,
    trainRouteSegments,
  ]);

  useEffect(() => {
    if (!enabled || !selectedDirection) {
      return;
    }

    const intervalId = setInterval(() => {
      const i = childIndexRef.current;

      const speeds = speedProfilesRef.current[segmentIndexRef.current] ?? [];

      // 方面逆転中は新方向の速度プロファイルが再生成されるまで終点で停車して待つ。
      // 旧方向のプロファイル/ジオメトリで step すると位置が飛ぶため、ここで待機する。
      // trainRoute の取得中や取得失敗で速度プロファイルが1区間も無い間も同じく待つ。
      // 次の停車駅が見つからないので終点に着いたと判定され、1分後に方面が反転してしまう
      if (
        reversingRef.current ||
        !speedProfilesRef.current.some((seg) => seg.length > 0)
      ) {
        const prev = store.get(locationAtom);
        if (prev) {
          setSimulatedLocation({
            timestamp: Date.now(),
            coords: {
              ...prev.coords,
              speed: 0,
              heading: null,
            },
          });
        }
        return;
      }

      if (dwellPendingRef.current) {
        const prev = store.get(locationAtom);
        if (prev) {
          setSimulatedLocation({
            timestamp: Date.now(),
            coords: {
              ...prev.coords,
              speed: 0,
              heading: null,
            },
          });
        }
        const nextSegmentIndex = speedProfilesRef.current.findIndex(
          (seg, idx) => seg.length > 0 && idx > segmentIndexRef.current
        );

        if (nextSegmentIndex === -1) {
          if (isLoopLine) {
            // ループ線には折り返す終点が無いため、従来どおり先頭に戻って
            // 同一方向のまま周回を続ける。
            const firstStation = maybeRevsersedStations[0];
            if (
              prev &&
              firstStation?.latitude != null &&
              firstStation?.longitude != null
            ) {
              setSimulatedLocation({
                timestamp: Date.now(),
                coords: {
                  ...prev.coords,
                  latitude: firstStation.latitude,
                  longitude: firstStation.longitude,
                  speed: 0,
                  heading: null,
                },
              });
            }
            segmentIndexRef.current = 0;
            childIndexRef.current = 0;
            segmentProgressDistanceRef.current = 0;
            dwellPendingRef.current = false;
            return;
          }

          // 終点に到達。すぐには折り返さず、約1分間そのまま停車してから
          // 方面(selectedDirection / selectedBound)を逆転させて折り返す。
          if (terminalDwellCountRef.current < TERMINAL_DWELL_TICKS) {
            terminalDwellCountRef.current += 1;
            return;
          }

          // 待機完了 → 方面を逆転する。maybeRevsersedStations と trainRoute は
          // どちらも selectedDirection に依存して再計算されるため、方向を反転すれば
          // 終点始発の折り返し運転として自然にシミュレーションが継続する。
          terminalDwellCountRef.current = 0;
          dwellPendingRef.current = false;
          reversingRef.current = true;
          const reversedDirection =
            selectedDirection === 'INBOUND' ? 'OUTBOUND' : 'INBOUND';
          // 反転後の進行方向は現在の maybeRevsersedStations の逆順になるため、
          // 折り返し後の行き先(selectedBound)は現在の始発駅にあたる先頭要素。
          store.set(selectedBoundAtom, maybeRevsersedStations[0] ?? null);
          store.set(selectedDirectionAtom, reversedDirection);
          // 折り返し後は新しい行き先として初回放送(この電車は〜行きです)を再発火させる。
          // resetFirstSpeechAtom を進めると useTTS 側で firstSpeech が true に戻り、
          // 行き先変更 + 発車後(arrived=false)に初回TTSが改めて再生される。
          store.set(resetFirstSpeechAtom, store.get(resetFirstSpeechAtom) + 1);
          return;
        }

        segmentIndexRef.current = nextSegmentIndex;
        childIndexRef.current = 0;
        segmentProgressDistanceRef.current = 0;
        dwellPendingRef.current = false;
        return;
      }

      if (i >= speeds.length) {
        // 駅に着いてから dwellTicks だけ止まる。最後の 2 ティックは、停車の印を立てる
        // ティックと次の区間へ移るティック(上の dwellPendingRef の分岐)にあたる
        const dwell =
          dwellTicksRef.current[segmentIndexRef.current] ?? MIN_DWELL_TICKS;
        if (i - speeds.length < dwell - MIN_DWELL_TICKS) {
          const prev = store.get(locationAtom);
          if (prev) {
            setSimulatedLocation({
              timestamp: Date.now(),
              coords: { ...prev.coords, speed: 0, heading: null },
            });
          }
          childIndexRef.current += 1;
          return;
        }
        dwellPendingRef.current = true;
        return;
      }

      const speed = speeds[i];

      step(speed);
      childIndexRef.current += 1;
    }, 1000);

    return () => {
      clearInterval(intervalId);
    };
  }, [enabled, isLoopLine, maybeRevsersedStations, selectedDirection, step]);
};
