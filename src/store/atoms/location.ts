import type * as Location from 'expo-location';
import getDistance from 'geolib/es/getDistance';
import { atom } from 'jotai';
import { Platform } from 'react-native';
import type { LineType } from '~/@types/graphql';
import { MAX_PERMIT_ACCURACY } from '~/constants/location';
import { BAD_ACCURACY_THRESHOLD } from '~/constants/threshold';
import { gpsComparison, gpsEngine } from '~/lib/gpsRust';
import { getEtaPositionNow } from '~/utils/etaPhaseNow';
import { isBeyondEtaProgress } from '~/utils/etaProgressBound';
import type { LocationProcessingOutcome } from '~/utils/locationDeliveryDiagnostics';
import {
  countAcceptedLocation,
  countLocationRejectedByAccuracy,
  countLocationRejectedByEta,
  countLocationRejectedBySpeed,
  resetLocationPipelineStats,
} from '~/utils/locationPipelineStats';
import { store } from '..';
import { etaAnchorAtom } from './etaFallback';
import { locationAtom } from './gpsProgress';
import stationState, { confirmedGpsRecoveryAtom } from './station';

const MAX_ACCURACY_HISTORY = 12;

// 物理的にありえない速度でのジャンプを棄却する閾値(m/s ≒ 360km/h)
const MAX_PLAUSIBLE_SPEED = 100;

// 速度フィルタが連続して棄却できる回数の上限。棄却しても基準座標は更新しないため、
// 基準側が実際の現在地から乖離している場合は正常な測位が延々と弾かれ、位置が
// 永久に凍結する。この回数に達したら「基準の方が誤っている」と判断し、届いた
// 測位で基準を張り直す。
const MAX_CONSECUTIVE_SPEED_REJECTIONS = 5;

// 基準座標がこれ以上古い場合、EMAの基準としては意味を持たないため、速度フィルタを
// 通過したうえでスムージングせず新しい測位へスナップし、基準を張り直す。
// バックグラウンド測位の抑止(「常に許可」未設定)やトンネルで測位が数十分途切れた
// あと、EMAで混ぜると新しい測位のα割しか反映されず、残った遅れがそのまま次の
// 変位へ乗って再び速度超過になる、という復帰不能ループを防ぐ。
const STALE_REFERENCE_MS = 30_000;

// 固定αのEMAの追従遅れは、定速・一定間隔のとき ((1-α)/α)·v·Δt で、配信間隔Δtに比例する。
// 旧実装は精度ごとに固定のαを返していたため、Δtが変わると遅れも比例して変わった。
// 実際 #6395 でAndroidの更新間隔を5秒→10秒へ緩めた際、遅れがそのまま倍増し、
// 到着判定と「まもなく」表示が駅の直前までずれ込んだ（#6916）。
//
// 固定αは iOS の配信間隔(distanceInterval基準で概ね1Hz)を前提に調整された値なので、
// その前提を「追従遅れ時間(秒)」として取り出し、Δtからαを毎回組み立て直す。
// α = Δt / (Δt + T) とすると定速時の追従遅れは常にT秒ぶんの距離に収まり、
// 配信間隔が変わっても遅れが変わらない。Δt=1秒では旧実装のαと完全に一致する。
const LEGACY_ALPHA_INTERVAL_SEC = 1;

// 旧実装のαが1秒間隔で持っていた追従遅れ時間(秒)へ変換する
const legacyAlphaToLagSec = (alpha: number): number =>
  ((1 - alpha) / alpha) * LEGACY_ALPHA_INTERVAL_SEC;

// 精度がBAD_ACCURACY_THRESHOLDを超える帯だけは間隔正規化せず固定αを維持する。
// この帯では測位ノイズ(σ≒accuracy)が到着圏に対して大きく、スムージングが判定の
// 安定性そのものを担っている。正規化してαを上げると追従遅れは詰まるが、平滑後の
// 座標が到着圏を出入りして到着表示がばたつく。片町線快速のGPXにσ=250mを乗せて
// 10秒間隔で流すと、1区間で到着判定が3回立った(location.gpxLag.test.ts)。
// 追従遅れと安定性の積は配信間隔で決まるため、10秒間隔・σ=250mでは許容遅れを
// どこに置いても両立しない。精度が良い帯(σが到着圏に対して十分小さい)に限って
// 正規化する。
const LOW_ACCURACY_ALPHA = 0.3;

// getDistanceの既定分解能(1m)で0〜1mの更新だけを同位置の再観測として扱う。
// 報告精度(最大数km)を半径に使うと駅間移動や粗い座標の揺れまで再観測になる。
// これは測位精度や実際の停車を保証する値ではなく、平滑化の遅れを詰める条件。
const COARSE_REPEAT_DISTANCE_M = 1;

// GPS精度に応じた許容追従遅れ(秒)を返す（精度が良いほど新しい値を信頼して遅れを詰める）
const getSmoothingLagSec = (accuracy: number | null): number => {
  if (accuracy != null && accuracy > 0 && accuracy < 50) {
    return legacyAlphaToLagSec(0.8);
  }
  return legacyAlphaToLagSec(0.6);
};

// GPS精度と配信間隔に応じたスムージング重みを返す
const getSmoothingAlpha = (accuracy: number | null, dtSec: number): number => {
  // 間隔が測れない場合はスムージングせず新しい測位へスナップする。
  // 遅れを持たせる根拠が無いのに古い座標を混ぜると、位置が理由なく後ろへ引かれる。
  if (!Number.isFinite(dtSec) || dtSec <= 0) {
    return 1;
  }
  if (accuracy != null && accuracy >= BAD_ACCURACY_THRESHOLD) {
    return LOW_ACCURACY_ALPHA;
  }
  return dtSec / (dtSec + getSmoothingLagSec(accuracy));
};

// 精度履歴の安定性を変動係数(CV)で判定する
const MIN_STABILITY_SAMPLES = 4;
const MAX_STABLE_CV = 0.5;

const isAccuracyStable = (history: number[]): boolean => {
  if (history.length < MIN_STABILITY_SAMPLES) {
    return false;
  }
  const mean = history.reduce((sum, v) => sum + v, 0) / history.length;
  if (mean <= 0 || mean >= BAD_ACCURACY_THRESHOLD) {
    return false;
  }
  const variance =
    history.reduce((sum, v) => sum + (v - mean) ** 2, 0) / history.length;
  const stddev = Math.sqrt(variance);
  return stddev / mean < MAX_STABLE_CV;
};

export { locationAtom };
// MAX_PERMIT_ACCURACYフィルタで棄却される測位も含めた、継続測位の生の値。
// handleTrackingLocation経由でwatch/background双方が更新し、DevOverlayの診断表示で
// 「フィルタで棄却された精度」も確認できるようにする。
// 本番では系統検知またはIMU記録に必要な間だけ更新する。
export const rawLocationAtom = atom<Location.LocationObject | null>(null);
export const accuracyHistoryAtom = atom<number[]>([]);
const undergroundLocationAtom = atom(false);
export const backgroundLocationTrackingAtom = atom(false);

// 直近の継続測位がMAX_PERMIT_ACCURACYを超え、ワープ対策フィルタで棄却されたかを表す。
// 棄却時は座標を捨てる（=locationAtomが前回値で凍結する）ため、精度の悪化は
// locationAtom側の精度には現れない。この事実を別フラグとして残すことで、到着判定など
// 下流の処理が「現在位置を信用できない＝走行中」と扱えるようにする。
export const locationAccuracyOutlierAtom = atom(false);

// 新しい測位を棄却しても表示位置は据え置く。精度外れ値フラグは速度・ETAの
// 棄却時にも解除されるため、再判定に使えなくなった位置を参照で区別する。
export const supersededLocationAtom = atom<Location.LocationObject | null>(
  null
);

// 直近のsetLocationが下した平滑化の判定。診断表示専用で、パイプラインの判定には使わない。
// 地下の挙動を調べるとき、locationAtomの値だけではどちらの経路を通ったか分からず、
// 条件を外から組み直すと判定と食い違うため、結果そのものを残す。
//
// 結果(skipSmoothing)と入力(lineType)を1つのオブジェクトで持つ。別々のatomにすると、
// lineTypeは測位と無関係に変わる(stationAtomの更新)ため、判定後に路線が変わった状態で
// 持ち出したときに「判定時のskipSmoothing」と「持ち出し時のlineType」という別の瞬間の
// 値が並び、両者で検算できなくなる。
export type SmoothingDecision = {
  skipSmoothing: boolean;
  lineType: LineType | null;
};

const INITIAL_SMOOTHING_DECISION: SmoothingDecision = {
  skipSmoothing: false,
  lineType: null,
};

export const smoothingDecisionAtom = atom<SmoothingDecision>(
  INITIAL_SMOOTHING_DECISION
);

// DevOverlay は補正後の半径を再計算せず、駅判定と同じ測位の結果だけを使う。
export const effectiveThresholdsAtom = atom<{
  location: Location.LocationObject | null;
  arrivedThreshold: number;
  approachingThreshold: number;
} | null>(null);

// EMAスムージングの基準として使う「最後にフィルタ処理を通過した位置」
// iOS以外の地下向け処理中は粗い座標を混ぜず、復帰時に別途確認して張り直す
const lastFilteredLocationAtom = atom<Location.LocationObject | null>(null);

// 速度フィルタの基準として使う「最後に受理した“生の”座標」。
// EMA後の座標を基準にすると、EMAの追従遅れ(定速時 ((1-α)/α)·v·dt)が変位へ上乗せ
// され、算出速度が実速度の 1/α 倍に膨らむ。実効的なしきい値が α×360km/h まで下がり、
// 精度が良くても288km/h、精度200m超では108km/hで棄却が始まるため、新幹線の320km/h
// 走行が丸ごと弾かれて位置が凍結していた。速度判定は生座標同士で行う。
const lastRawLocationAtom = atom<Location.LocationObject | null>(null);

// iOSは路線種別によらず同じ基準で粗い測位を処理する。生採用の点も記録し、
// 次の粗い測位のEMAへ使う。精度回復時は下で基準を張り直して誤棄却を防ぐ。
// 他OSの地下向け処理のスキップが維持する基準と棄却回数は共有しない。
const lastIosFilteredLocationAtom = atom<Location.LocationObject | null>(null);
const lastIosRawLocationAtom = atom<Location.LocationObject | null>(null);
// 連続棄却の上限も基準ごとに数え、一方の棄却で他方の再同期を誘発しない。
const consecutiveSpeedRejections = { standard: 0, ios: 0 };

// 通常フィルタの基準とは別に、地下から復帰する際の良好な測位を確認する。
// ETAを通過した精度200m未満の点だけを候補とし、2点間の速度を検証する。
// 表示位置・EMA・通常の連続棄却回数には、確認前の候補を混ぜない。
type RecoveryState = {
  pending: boolean;
  candidate: Location.LocationObject | null;
};
const recoveryState: Record<'standard' | 'ios', RecoveryState> = {
  standard: { pending: false, candidate: null },
  ios: { pending: false, candidate: null },
};

// テスト用: モジュール内部の状態をリセットする
export const resetLocationState = () => {
  store.set(locationAtom, null);
  store.set(rawLocationAtom, null);
  store.set(accuracyHistoryAtom, []);
  store.set(undergroundLocationAtom, false);
  store.set(lastFilteredLocationAtom, null);
  store.set(lastRawLocationAtom, null);
  store.set(locationAccuracyOutlierAtom, false);
  store.set(supersededLocationAtom, null);
  store.set(smoothingDecisionAtom, INITIAL_SMOOTHING_DECISION);
  store.set(effectiveThresholdsAtom, null);
  store.set(lastIosFilteredLocationAtom, null);
  store.set(lastIosRawLocationAtom, null);
  consecutiveSpeedRejections.standard = 0;
  consecutiveSpeedRejections.ios = 0;
  recoveryState.standard = { pending: false, candidate: null };
  recoveryState.ios = { pending: false, candidate: null };
  resetEtaBoundHold();
  resetLocationPipelineStats();
  if (gpsEngine) gpsEngine.resetFilter();
  else gpsComparison()?.resetFilter();
};

// ワープ対策フィルタによる棄却有無を記録する。handleTrackingLocationから
// フィルタ判定の都度呼び出すこと。
export const setLocationAccuracyOutlier = (isOutlier: boolean) => {
  if (isOutlier) store.set(supersededLocationAtom, store.get(locationAtom));
  store.set(locationAccuracyOutlierAtom, isOutlier);
};

// MAX_PERMIT_ACCURACYフィルタで棄却される測位も含め、生の測位値を記録する。
// startLocationUpdatesAsync経路ではフィルタがsetLocation到達前に値を捨てるため、
// フィルタ前に本関数を呼ぶことで生の精度をDevOverlayから観測できるようにする。
// 走行画面の診断表示・系統検知・IMU記録で使う。
export const setRawLocation = (location: Location.LocationObject) => {
  store.set(rawLocationAtom, location);
};

// スムージングせず測位をそのまま反映し、EMA基準・速度フィルタ基準の双方を張り直す。
// 基準が無い(初回起動・地下鉄からの復帰)、基準が古すぎる、基準が誤っていると判断した
// 場合に使う。基準を両方とも生の測位へ揃えるのが要点で、片方だけ残すと次回の変位に
// 古い遅れが乗って誤棄却の引き金になる。
const resyncLocationReference = (
  location: Location.LocationObject,
  updatedHistory: number[],
  ios = false
) => {
  store.set(locationAtom, location);
  store.set(
    ios ? lastIosFilteredLocationAtom : lastFilteredLocationAtom,
    location
  );
  store.set(ios ? lastIosRawLocationAtom : lastRawLocationAtom, location);
  store.set(accuracyHistoryAtom, updatedHistory);
  consecutiveSpeedRejections[ios ? 'ios' : 'standard'] = 0;
  countAcceptedLocation();
};

// ETAの進行量上限から外れた測位を、何駅ぶんまで許容するか。単位は「停車駅」で、
// 通過駅は数に入れない(isBeyondEtaProgressにその日の停車駅を渡す)。
// ETAは停車時間や加減速の見積もりぶん実際とずれるので、隣の停車駅1つぶんの余裕を持たせる。
const ETA_BOUND_TOLERANCE_STATIONS = 1;

// ETAによる棄却を続けてよい上限(ms)。ETA側が誤っている場合に位置が凍結し続けないための保険。
const ETA_BOUND_MAX_HOLD_MS = 90_000;

let etaBoundHoldStartedAtMs = 0;

// 上限時間に達して「ETA側が誤っている」と判断した状態。値は判断した時点のETAの文脈
// (アンカー駅・種別・対象駅)で、同じ文脈が続くあいだは棄却を再開しない。
// 1件だけ受理して棄却を再開すると、範囲外の測位が上限時間ごとに1件しか通らず、
// 位置が実質凍結したままになる(=保険が機能しない)。
let etaBoundBypassedContext: string | null = null;

const resetEtaBoundHold = () => {
  etaBoundHoldStartedAtMs = 0;
  etaBoundBypassedContext = null;
};

/**
 * ETAが許す進行量を超えた測位か。超えていれば受理せず、位置を据え置く。
 * ETAは位置を進めない(#6369の方針)ので、棄却にのみ使う。
 */
const isImplausibleByEta = (location: Location.LocationObject): boolean => {
  const anchor = store.get(etaAnchorAtom);
  const position = getEtaPositionNow(location.timestamp);
  if (!anchor || !position) {
    resetEtaBoundHold();
    return false;
  }
  const { phase, anchorRouteIndex, targetRouteIndex } = position;
  const targetStationId =
    phase.kind === 'DWELLING' ? phase.stationId : phase.targetStationId;

  // アンカーが張り直された(次駅へ到着した等)ならETAは新しい観測に基づくので、
  // 打ち切り状態を解除して再び信用する。
  const context = `${anchor.stationId}:${anchor.kind}:${targetStationId}:${targetRouteIndex ?? ''}`;
  if (etaBoundBypassedContext !== null && etaBoundBypassedContext !== context) {
    resetEtaBoundHold();
  }

  const beyond = isBeyondEtaProgress({
    stations: store.get(stationState).stations,
    anchorStationId: anchor.stationId,
    targetStationId,
    latitude: location.coords.latitude,
    longitude: location.coords.longitude,
    toleranceStations: ETA_BOUND_TOLERANCE_STATIONS,
    // 許容は停車駅単位で数える。stationsは通過駅を含むため、ETA側の停車駅リストを
    // 渡さないと急行の通過駅ぶんだけ許容が目減りする。
    scheduledStops: position.stops,
    anchorRouteIndex,
    targetRouteIndex,
    nextAfterTerminal: store.get(confirmedGpsRecoveryAtom)?.nextStation,
  });
  if (!beyond) {
    // 範囲内の測位が届いた＝ETAと実測が再び噛み合った
    resetEtaBoundHold();
    return false;
  }
  if (etaBoundBypassedContext === context) {
    return false;
  }
  if (
    etaBoundHoldStartedAtMs === 0 ||
    location.timestamp < etaBoundHoldStartedAtMs
  ) {
    etaBoundHoldStartedAtMs = location.timestamp;
  }
  if (location.timestamp - etaBoundHoldStartedAtMs >= ETA_BOUND_MAX_HOLD_MS) {
    etaBoundBypassedContext = context;
    etaBoundHoldStartedAtMs = 0;
    return false;
  }
  return true;
};

// 受理した測位が反映される唯一の入口。継続測位の正常系に加え、ワンショット取得や
// 手動選択(StationSearchModal/useInitialNearbyStation/Privacy等)もここを通る。
export const setLocation = (
  location: Location.LocationObject
): LocationProcessingOutcome => {
  const outcome = gpsEngine
    ? finishNativeLocation(location)
    : filterLocation(location);
  if (outcome !== 'accepted') {
    store.set(supersededLocationAtom, store.get(locationAtom));
  } else if (store.get(supersededLocationAtom)) {
    store.set(supersededLocationAtom, null);
  }
  return outcome;
};

// Begin has already consumed the OS timestamp and checked the delivery limit.
// Advance the ETA hold exactly once, then publish only the Rust decision.
function finishNativeLocation(
  location: Location.LocationObject
): LocationProcessingOutcome {
  const hold = etaBoundHoldStartedAtMs;
  const bypass = etaBoundBypassedContext;
  let result: ReturnType<typeof gpsEngine.finish>;
  try {
    result = gpsEngine.finish(
      location,
      Platform.OS === 'ios',
      isImplausibleByEta(location)
    );
  } catch (error) {
    etaBoundHoldStartedAtMs = hold;
    etaBoundBypassedContext = bypass;
    throw error;
  }
  const { outcome, point, history, skipSmoothing } = result;
  store.set(locationAccuracyOutlierAtom, false);
  const lineType = store.get(stationState).station?.line?.lineType ?? null;
  const previous = store.get(smoothingDecisionAtom);
  if (
    previous.lineType !== lineType ||
    previous.skipSmoothing !== skipSmoothing
  )
    store.set(smoothingDecisionAtom, { lineType, skipSmoothing });
  if (outcome === 'accepted') {
    if (!point) throw new Error('Missing accepted GPS point');
    const { latitude, longitude } = location.coords;
    store.set(
      locationAtom,
      latitude === point.latitude && longitude === point.longitude
        ? location
        : { ...location, coords: { ...location.coords, ...point } }
    );
    countAcceptedLocation();
  } else if (outcome === 'rejectedByEta') countLocationRejectedByEta();
  else if (outcome === 'rejectedBySpeed') countLocationRejectedBySpeed();
  else if (outcome === 'rejectedByAccuracy') countLocationRejectedByAccuracy();
  store.set(accuracyHistoryAtom, history);
  return outcome;
}

const filterLocation = (
  location: Location.LocationObject
): LocationProcessingOutcome => {
  // 新しい測位を受け取った時点で「直近の測位が精度外れ値だった」状態は解消されるため、
  // ここで外れ値フラグを解除する。解除をhandleTrackingLocationだけに置くと、継続測位で
  // 一度立ったフラグがdirect setLocation経由の良好な測位では解除されず、arrivedがfalseに
  // 張り付く。座標棄却(speedフィルタ)で早期returnする経路でも精度自体は良好なため、
  // フィルタ判定より前で解除する。
  store.set(locationAccuracyOutlierAtom, false);

  const currentHistory = store.get(accuracyHistoryAtom);
  const newAccuracy = location.coords.accuracy;

  const updatedHistory =
    newAccuracy != null && Number.isFinite(newAccuracy) && newAccuracy >= 0
      ? [...currentHistory, newAccuracy].slice(-MAX_ACCURACY_HISTORY)
      : currentHistory;

  // #5670の直接採用は、通常の許容上限(MAX_PERMIT_ACCURACY)内では維持する。
  // リモート設定で上限を緩和した帯まで直接採用すると、iOSの粗い測位の揺れが
  // そのまま到着・発車になる。この帯だけ既存の低精度EMAと速度フィルタへ通す。
  // 地下区間は路線種別で判定できないため、iOSでは精度だけで条件を決める。
  // 路線種別で限定せず、全種別の精度履歴で判定する。
  const currentLineType = store.get(stationState).station?.line?.lineType;
  const isIosTracking = Platform.OS === 'ios';
  const isCoarseIosLocation =
    isIosTracking &&
    newAccuracy != null &&
    Number.isFinite(newAccuracy) &&
    newAccuracy > MAX_PERMIT_ACCURACY;
  // 路線種別ではなく、1500m以上の測位を地下向け処理の入口とする。
  // 復帰中は履歴が安定するまで既存の直接採用を維持する。
  const hasUndergroundAccuracy = updatedHistory.some(
    (accuracy) => accuracy >= MAX_PERMIT_ACCURACY
  );
  const wasUndergroundLocation = store.get(undergroundLocationAtom);
  const isUndergroundLocation =
    (hasUndergroundAccuracy || wasUndergroundLocation) &&
    !isAccuracyStable(updatedHistory);
  store.set(undergroundLocationAtom, isUndergroundLocation);
  const skipSmoothing = isUndergroundLocation && !isCoarseIosLocation;
  const filteredReferenceAtom = isIosTracking
    ? lastIosFilteredLocationAtom
    : lastFilteredLocationAtom;
  const rawReferenceAtom = isIosTracking
    ? lastIosRawLocationAtom
    : lastRawLocationAtom;
  const rejectionKey = isIosTracking ? 'ios' : 'standard';
  const recovery = recoveryState[rejectionKey];
  if (isUndergroundLocation && !wasUndergroundLocation) {
    recovery.pending = true;
    recovery.candidate = null;
  }
  const isGoodAccuracy =
    newAccuracy != null &&
    Number.isFinite(newAccuracy) &&
    newAccuracy >= 0 &&
    newAccuracy < BAD_ACCURACY_THRESHOLD;
  const filteredPrev = store.get(filteredReferenceAtom);
  const rawPrev = store.get(rawReferenceAtom);

  // 判定の結果と入力を、同じ瞬間の組として残す。DevOverlayの診断表示から
  // 「いま平滑化を省略しているか」と「その根拠」を読めるようにするためで、
  // 同じ条件を呼び出し側で組み直すと判定と表示が別々に育って食い違う。
  // 値が変わらないときは書かない。毎回新しいオブジェクトを入れると、購読側が
  // 測位のたびに再レンダーする。
  const prevDecision = store.get(smoothingDecisionAtom);
  if (
    prevDecision.skipSmoothing !== skipSmoothing ||
    prevDecision.lineType !== (currentLineType ?? null)
  ) {
    store.set(smoothingDecisionAtom, {
      skipSmoothing,
      lineType: currentLineType ?? null,
    });
  }

  // ETAが許す進行量を超えた測位は、どちらの経路へも通さない
  if (isImplausibleByEta(location)) {
    recovery.candidate = null;
    store.set(accuracyHistoryAtom, updatedHistory);
    countLocationRejectedByEta();
    return 'rejectedByEta';
  }

  // スキップ時は生座標を反映する。iOSでは次の粗い測位用に基準も更新する。
  // 良好な点は復帰確認用にも保存する。他OSの通常フィルタの基準にはまだ混ぜない。
  if (skipSmoothing) {
    recovery.candidate = isGoodAccuracy ? location : null;
    if (isIosTracking) {
      // 駅で精度が戻った点は即時反映し、次の粗い測位もこの位置を基準にする。
      // 過去の地上位置を残すと、次の低精度EMAが駅から後方へ引き戻す。
      resyncLocationReference(location, updatedHistory, isIosTracking);
      return 'accepted';
    }
    store.set(locationAtom, location);
    store.set(accuracyHistoryAtom, updatedHistory);
    countAcceptedLocation();
    return 'accepted';
  }

  // 精度履歴だけが安定しても、ETAで棄却されていれば基準は古いまま。
  // 復帰確認はETAの後に置き、直近の良好な候補との速度が妥当な場合だけ再同期する。
  // 候補が無い場合や単発のジャンプは保留し、次の測位で確認する。
  // 配信間隔が長くても速度で検証する。時間だけで候補を失効させると、
  // 低頻度の配信が続く間は確認できず、永久に位置が凍結する。
  if (recovery.pending && !isUndergroundLocation) {
    // 確認を終えるまでは、精度不足の点を通常フィルタへ渡さない。
    // 連続棄却の上限やEMAを経由した、確認前の基準更新を防ぐ。
    // 候補は保持し、精度不足を挟んだ異常ジャンプでも置き換えない。
    if (!isGoodAccuracy) {
      store.set(accuracyHistoryAtom, updatedHistory);
      countLocationRejectedByAccuracy();
      return 'rejectedByAccuracy';
    }
    const candidate = recovery.candidate;
    const elapsed = candidate ? location.timestamp - candidate.timestamp : 0;
    if (
      candidate &&
      elapsed > 0 &&
      getDistance(candidate.coords, location.coords) / (elapsed / 1000) <=
        MAX_PLAUSIBLE_SPEED
    ) {
      recovery.pending = false;
      recovery.candidate = null;
      resyncLocationReference(location, updatedHistory, isIosTracking);
      return 'accepted';
    }
    // 既存候補から飛んだ点で候補を上書きすると、その近傍の異常測位が
    // 続いただけで再同期してしまう。候補がないときだけ確認を始める。
    // 時計の巻き戻りで旧候補との時間差が使えなくなった場合も確認を始め直す。
    // 重複・順序逆転の配信は共通入口で棄却済み。ここでは位置を即時採用しない。
    if (candidate == null || elapsed <= 0) recovery.candidate = location;
    store.set(accuracyHistoryAtom, updatedHistory);
    countLocationRejectedBySpeed();
    return 'rejectedBySpeed';
  }
  if (!isGoodAccuracy) recovery.candidate = null;

  // 基準が無い場合（初回起動時や地下鉄→地上の復帰直後）
  if (filteredPrev == null || rawPrev == null) {
    resyncLocationReference(location, updatedHistory, isIosTracking);
    return 'accepted';
  }

  // #5665で避けた「ノイズの多い地下測位を基準に、正常な復帰点を棄却する」
  // 回帰を防ぐ。精度が回復した測位は低精度EMAへ混ぜず、その点から再開する。
  if (
    isIosTracking &&
    newAccuracy != null &&
    newAccuracy >= 0 &&
    newAccuracy < BAD_ACCURACY_THRESHOLD &&
    rawPrev.coords.accuracy != null &&
    rawPrev.coords.accuracy > MAX_PERMIT_ACCURACY
  ) {
    resyncLocationReference(location, updatedHistory, isIosTracking);
    return 'accepted';
  }

  // 前回の座標が存在する場合、速度ベースの異常値フィルタを適用する。
  // 基準は「生の前回座標」であってEMA後の座標ではない（lastRawLocationAtom参照）。
  //
  // 測位が長く途切れたあとでも、このフィルタは先に必ず通す。意味を失うのはEMAの方
  // (下のSTALE_REFERENCE_MS判定)だけで、変位÷経過時間という速度の妥当性検査は
  // 経過時間が延びても成立するため。ここを飛ばすと、間隔が空いた直後の1点に限って
  // ワープ対策が無効になる。
  const dt = (location.timestamp - rawPrev.timestamp) / 1000; // 秒
  let isRepeatedRawPosition = false;
  if (dt > 0) {
    const dist = getDistance(
      {
        latitude: rawPrev.coords.latitude,
        longitude: rawPrev.coords.longitude,
      },
      {
        latitude: location.coords.latitude,
        longitude: location.coords.longitude,
      }
    );
    isRepeatedRawPosition = dist <= COARSE_REPEAT_DISTANCE_M;
    const speed = dist / dt;

    // 物理的にありえない速度の場合は座標を棄却し、前回値を維持する
    if (speed > MAX_PLAUSIBLE_SPEED) {
      consecutiveSpeedRejections[rejectionKey] += 1;
      // 棄却が続くのは基準側が誤っている可能性が高い。位置が凍結したまま
      // 復帰できなくなるのを避けるため、上限に達したら基準を張り直す。
      if (
        consecutiveSpeedRejections[rejectionKey] >=
        MAX_CONSECUTIVE_SPEED_REJECTIONS
      ) {
        resyncLocationReference(location, updatedHistory, isIosTracking);
        return 'accepted';
      }
      store.set(accuracyHistoryAtom, updatedHistory);
      countLocationRejectedBySpeed();
      return 'rejectedBySpeed';
    }
  }

  consecutiveSpeedRejections[rejectionKey] = 0;

  // 速度としては妥当だが基準が古すぎる場合、EMAの基準としては使えないため
  // スムージングせず生の座標へスナップして基準を張り直す。長く途切れたあとに
  // EMAで混ぜると新しい測位のα割しか反映されず、残った遅れが次回の変位へ乗って
  // 再棄却…という復帰不能ループの原因になる。
  if (location.timestamp - rawPrev.timestamp >= STALE_REFERENCE_MS) {
    resyncLocationReference(location, updatedHistory, isIosTracking);
    return 'accepted';
  }

  // EMA(指数移動平均)で座標をスムージングする
  // 精度が良いほど、また配信間隔が空くほどαが大きくなり、新しい測位値をより信頼する。
  // 間隔で正規化することで、追従遅れが配信間隔に依存しなくなる。
  // #7276の単発ジャンプ抑制と#6917の低精度ノイズ対策は維持する。
  // iOSの粗い生座標が再観測された場合だけ、配信間隔によるEMAの遅れを詰める。
  // 基準は棄却した入力ではなく採用済み生座標。駅との距離やETAの発停車は使わない。
  // 1秒未満の連続配信では従来の係数を維持する。1秒なら補正後も0.3と一致する。
  const canNormalizeCoarseRepeat =
    isCoarseIosLocation &&
    rawPrev.coords.accuracy != null &&
    Number.isFinite(rawPrev.coords.accuracy) &&
    rawPrev.coords.accuracy > MAX_PERMIT_ACCURACY &&
    dt >= LEGACY_ALPHA_INTERVAL_SEC &&
    isRepeatedRawPosition;
  const alpha = canNormalizeCoarseRepeat
    ? dt / (dt + legacyAlphaToLagSec(LOW_ACCURACY_ALPHA))
    : getSmoothingAlpha(newAccuracy, dt);
  const smoothedLat =
    alpha * location.coords.latitude +
    (1 - alpha) * filteredPrev.coords.latitude;
  const smoothedLon =
    alpha * location.coords.longitude +
    (1 - alpha) * filteredPrev.coords.longitude;

  const smoothedLocation: Location.LocationObject = {
    ...location,
    coords: {
      ...location.coords,
      latitude: smoothedLat,
      longitude: smoothedLon,
    },
  };

  store.set(locationAtom, smoothedLocation);
  store.set(filteredReferenceAtom, smoothedLocation);
  // 速度フィルタの基準はスムージング前の生座標を保持する
  store.set(rawReferenceAtom, location);
  store.set(accuracyHistoryAtom, updatedHistory);
  countAcceptedLocation();
  return 'accepted';
};
