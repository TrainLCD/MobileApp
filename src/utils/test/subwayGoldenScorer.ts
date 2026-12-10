export type SubwayGoldenCause =
  | 'initial'
  | 'fix'
  | 'phase'
  | 'motion'
  | 'correction'
  | 'timer';

export type SubwayHeaderPhase = 'CURRENT' | 'NEXT' | 'ARRIVING';

/**
 * 地下鉄案内の状態遷移を1フレーム分スナップショットしたゴールデン記録。
 * 言語サイクル（JA / KANA）のノイズを除いた意味的なヘッダー状態と、
 * 駅名テキストの整合性・内部ガード状態をまとめて検証できるようにする。
 */
export type SubwayGoldenFrame = {
  atMs: number;
  cause: SubwayGoldenCause;
  stationId: number | null;
  stationName: string | null;
  headerPhase: SubwayHeaderPhase | null;
  displayStationId: number | null;
  displayStationName: string | null;
  headerTextValid: boolean;
  arrived: boolean;
  approaching: boolean;
  imuTargetId: number | null;
  ambiguousStop: boolean;
  holdingProgress: boolean;
};

/** シナリオ上の正解停車区間（相対時刻 ms）。 */
export type SubwayGroundTruthStop = {
  stationId: number;
  arrivalMs: number;
  departureMs: number;
};

export type SubwayStopScore = {
  stationId: number;
  arrivalMs: number;
  departureMs: number;
  arrivalOffsetMs: number | null;
  departureOffsetMs: number | null;
  shownCurrentDuringDwell: boolean;
  wrongStationsDuringDwell: number[];
  pass: boolean;
};

export type SubwaySegmentScore = {
  startMs: number;
  endMs: number;
  orderMatches: boolean;
  results: SubwayStopScore[];
  allPassed: boolean;
};

export type ScoreSubwayRideOptions = {
  /** 実着・実発との許容誤差（ms、両端を含む）。既定は ±3000ms。 */
  toleranceMs?: number;
  /** 最終駅の停車をタイムライン末尾で閉じるかどうか。既定は true。 */
  closeFinalVisitAtEnd?: boolean;
};

type AutomaticVisit = {
  stationId: number;
  arrivalMs: number;
  departureMs: number | null;
  automatic: boolean;
};

const DEFAULT_TOLERANCE_MS = 3000;

/**
 * ゴールデン遷移履歴を正解の発着区間に対して採点する。
 *
 * 手動補正（cause === 'correction'）を境界として区間を分割し、
 * 手動操作で自動到着を偽装したり別区間の停車を補完したりできないようにする。
 */
export const scoreSubwayRide = (
  frames: readonly SubwayGoldenFrame[],
  stops: readonly SubwayGroundTruthStop[],
  options: ScoreSubwayRideOptions = {}
): SubwaySegmentScore[] => {
  const toleranceMs = options.toleranceMs ?? DEFAULT_TOLERANCE_MS;
  const closeFinalVisitAtEnd = options.closeFinalVisitAtEnd ?? true;
  const maxFrameMs = frames.at(-1)?.atMs ?? 0;
  const maxStopMs = stops.reduce(
    (max, stop) => Math.max(max, stop.departureMs),
    0
  );
  const timelineEndMs = Math.max(maxFrameMs, maxStopMs) + 1;

  const correctionTimes = frames
    .filter((frame) => frame.cause === 'correction')
    .map((frame) => frame.atMs);
  const boundaries = [0, ...correctionTimes, timelineEndMs];

  return boundaries.slice(1).map((endMs, index) => {
    const startMs = boundaries[index];
    const segmentStops = stops.filter(
      (stop) => stop.arrivalMs >= startMs && stop.departureMs < endMs
    );
    if (segmentStops.length === 0) {
      return {
        startMs,
        endMs,
        orderMatches: true,
        results: [],
        allPassed: true,
      };
    }

    const segmentFrames = frames.filter(
      (frame) => frame.atMs >= startMs && frame.atMs < endMs
    );

    const visits: AutomaticVisit[] = [];
    let active: AutomaticVisit | null = null;
    for (const frame of segmentFrames) {
      if (active && (!frame.arrived || frame.stationId !== active.stationId)) {
        active.departureMs = frame.atMs;
        active = null;
      }
      if (!active && frame.arrived && frame.stationId != null) {
        active = {
          stationId: frame.stationId,
          arrivalMs: frame.atMs,
          departureMs: null,
          automatic: frame.cause !== 'correction' && frame.cause !== 'initial',
        };
        visits.push(active);
      }
    }

    const windowStart = Math.max(
      startMs,
      segmentStops[0].arrivalMs - toleranceMs
    );
    const windowEnd = Math.min(
      endMs - 1,
      (segmentStops.at(-1)?.departureMs ?? endMs - 1) + toleranceMs
    );

    const automaticVisits = visits.filter(
      (visit) =>
        visit.automatic &&
        (visit.departureMs ?? endMs) >= windowStart &&
        visit.arrivalMs <= windowEnd
    );

    const orderMatches =
      automaticVisits.length === segmentStops.length &&
      segmentStops.every(
        (stop, idx) => automaticVisits[idx]?.stationId === stop.stationId
      );

    const results: SubwayStopScore[] = segmentStops.map((stop, idx) => {
      const visit = automaticVisits[idx];
      const isFinalStop = idx === segmentStops.length - 1;
      const arrivalOffsetMs =
        visit?.stationId === stop.stationId
          ? visit.arrivalMs - stop.arrivalMs
          : null;
      const effectiveDepartureMs =
        visit?.stationId === stop.stationId
          ? (visit.departureMs ??
            (isFinalStop && closeFinalVisitAtEnd ? stop.departureMs : null))
          : null;
      const departureOffsetMs =
        effectiveDepartureMs != null
          ? effectiveDepartureMs - stop.departureMs
          : null;

      const wrongStationsDuringDwell = visits
        .filter(
          (v) =>
            v.automatic &&
            v.stationId !== stop.stationId &&
            v.arrivalMs <= stop.departureMs - toleranceMs &&
            (v.departureMs ?? endMs) > stop.arrivalMs + toleranceMs
        )
        .map((v) => v.stationId);

      const shownCurrentDuringDwell = segmentFrames.some((frame, frameIdx) => {
        if (
          !frame.arrived ||
          frame.stationId !== stop.stationId ||
          frame.displayStationId !== stop.stationId ||
          frame.headerPhase !== 'CURRENT' ||
          !frame.headerTextValid
        ) {
          return false;
        }
        const nextFrameMs = segmentFrames[frameIdx + 1]?.atMs ?? endMs;
        return frame.atMs < stop.departureMs && nextFrameMs > stop.arrivalMs;
      });

      const pass =
        orderMatches &&
        wrongStationsDuringDwell.length === 0 &&
        shownCurrentDuringDwell &&
        arrivalOffsetMs != null &&
        Math.abs(arrivalOffsetMs) <= toleranceMs &&
        departureOffsetMs != null &&
        Math.abs(departureOffsetMs) <= toleranceMs;

      return {
        stationId: stop.stationId,
        arrivalMs: stop.arrivalMs,
        departureMs: stop.departureMs,
        arrivalOffsetMs,
        departureOffsetMs,
        shownCurrentDuringDwell,
        wrongStationsDuringDwell,
        pass,
      };
    });

    return {
      startMs,
      endMs,
      orderMatches,
      results,
      allPassed: results.every((result) => result.pass),
    };
  });
};

/** ゴールデン比較用に、主要な表示・制御フィールドだけを抽出した要約行を返す。 */
export const summarizeGoldenFrames = (frames: readonly SubwayGoldenFrame[]) =>
  frames.map((f) => ({
    atMs: f.atMs,
    cause: f.cause,
    station: f.stationName,
    header: f.headerPhase
      ? `${f.headerPhase}:${f.displayStationName ?? 'null'}`
      : null,
    headerTextValid: f.headerTextValid,
    arrived: f.arrived,
    approaching: f.approaching,
    imuTargetId: f.imuTargetId,
    ambiguousStop: f.ambiguousStop,
    holdingProgress: f.holdingProgress,
  }));
