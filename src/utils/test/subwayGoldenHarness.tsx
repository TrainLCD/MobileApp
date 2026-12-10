import { act, render } from '@testing-library/react-native';
import type { LocationObject } from 'expo-location';
import type { DeviceMotionMeasurement } from 'expo-sensors';
import { Provider } from 'jotai';
import { useEffect } from 'react';
import { AppState, Platform } from 'react-native';
import { LineType, type Station, TransportType } from '~/@types/graphql';
import { EnabledImuArrival } from '~/components/DevImuArrival';
import type { CommonHeaderProps } from '~/components/Header.types';
import { useEtaAnchor } from '~/hooks/useEtaAnchor';
import { useEtaFallback } from '~/hooks/useEtaFallback';
import { useFirstStop } from '~/hooks/useFirstStop';
import { useHeaderCommonData } from '~/hooks/useHeaderCommonData';
import { useManualCurrentStation } from '~/hooks/useManualCurrentStation';
import { useRefreshStation } from '~/hooks/useRefreshStation';
import { useTransitionHeaderState } from '~/hooks/useTransitionHeaderState';
import type { RouteStop } from '~/lib/imuShadow';
import type { StopTrialPhase } from '~/lib/imuStopTrial';
import type { LineDirection } from '~/models/Bound';
import { store as appStore } from '~/store';
import { etaAnchorAtom, etaStopsAtom } from '~/store/atoms/etaFallback';
import {
  lastGpsRecoveryAtom,
  lastUsableRecoveryFixAtom,
} from '~/store/atoms/gpsProgress';
import { holdingImuProgressAtom } from '~/store/atoms/imuArrival';
import {
  backgroundTrialHandoffAtom,
  barometerObservationAtom,
  barometerWindowAtom,
  imuMagneticGuidanceAtom,
  imuRecordingActiveAtom,
  imuShadowEnabledAtom,
  recordedGuidanceLegAtom,
  recordedRidePhaseAtom,
} from '~/store/atoms/imuShadow';
import { selectedLineAtom } from '~/store/atoms/line';
import {
  backgroundLocationTrackingAtom,
  locationAtom,
  resetLocationState,
} from '~/store/atoms/location';
import { manualStationCorrectionAtom } from '~/store/atoms/manualStationCorrection';
import navigationState from '~/store/atoms/navigation';
import stationState, {
  ambiguousImuStopAtom,
  displayApproachingAtom,
  displayArrivedAtom,
  imuEtaTargetAtom,
  lastImuArrivalAtom,
  stationAtom,
} from '~/store/atoms/station';
import tuningState from '~/store/atoms/tuning';
import { setI18nConfig } from '~/translation';
import {
  handleTrackingLocation,
  resetTrackingLocationDedup,
} from '~/utils/handleTrackingLocation';
import {
  getImuDecisionDiagnostics,
  type TimedImuDecision,
} from '~/utils/imuDecisionDiagnostics';
import katakanaToHiragana from '~/utils/kanaToHiragana';
import { getLocationPipelineCounts } from '~/utils/locationPipelineStats';
import { createLine, createStation } from './factories';
import type {
  SubwayGoldenCause,
  SubwayGoldenFrame,
  SubwayHeaderPhase,
} from './subwayGoldenScorer';

export type SubwayGoldenFix = {
  latitude: number;
  longitude: number;
  accuracy: number | null;
  speed?: number | null;
  /** 測位の観測時刻（シナリオ開始からの相対 ms）。省略時は配信時刻と同じ。 */
  fixAtMs?: number;
  /** true のとき handleTrackingLocation を経由せず locationAtom へ直接書き込む。 */
  direct?: boolean;
};

export type SubwayGoldenEvent =
  | { atMs: number; kind: 'fix'; fix: SubwayGoldenFix }
  | {
      atMs: number;
      kind: 'phase';
      phase: StopTrialPhase;
      sensorMs?: number;
    }
  | {
      atMs: number;
      kind: 'motion';
      measurement: DeviceMotionMeasurement;
    }
  | {
      atMs: number;
      kind: 'field';
      sensorMs: number;
      magnitude: number;
    }
  | {
      atMs: number;
      kind: 'pressure';
      sensorSec: number;
      pressureHpa: number;
    }
  | {
      atMs: number;
      kind: 'correction';
      stationId: number;
    }
  | {
      atMs: number;
      kind: 'wait';
    };

export type SubwaySensorBridge = {
  emitMotion: (measurement: DeviceMotionMeasurement) => void;
  emitField: (sensorMs: number, magnitude: number) => void;
  emitPressure: (sensorSec: number, pressureHpa: number) => void;
};

export type SubwayRouteBridge = {
  setRoute: (
    route: { stops: RouteStop[] } | null,
    travelsInStoredOrder: boolean
  ) => void;
};

export type SubwayGoldenScenario = {
  lineId: number;
  lineName?: string;
  direction: LineDirection;
  stations: Station[];
  routeStops: RouteStop[];
  originId: number;
  boundId: number;
  /** 既定は 'ios'。 */
  os?: 'ios' | 'android';
  /** 既定は 'recorded'（recordedRidePhaseAtom 経由）。実センサー波形では 'sensor'。 */
  imuMode?: 'recorded' | 'sensor';
  /** 磁気による停車抑制を有効にするか（既定 false）。 */
  magneticGuidance?: boolean;
  /** 気圧補助を有効にするか（既定 false）。 */
  barometerObservation?: boolean;
  /** 初期時刻（Unix ms）。既定は平日の 2026-12-08T01:00:00Z。 */
  epochMs?: number;
  events: SubwayGoldenEvent[];
};

export type SubwayGoldenResult = {
  frames: SubwayGoldenFrame[];
  decisions: TimedImuDecision[];
  pipelineCounts: ReturnType<typeof getLocationPipelineCounts>;
};

export const createSubwayStation = (
  id: number,
  name: string,
  nameKatakana: string,
  latitude: number,
  longitude: number,
  lineId: number,
  overrides: Parameters<typeof createStation>[1] = {}
): Station =>
  createStation(id, {
    name,
    nameKatakana,
    latitude,
    longitude,
    transportType: TransportType.Rail,
    ...overrides,
    line: {
      id: lineId,
      lineType: LineType.Subway,
      transportType: TransportType.Rail,
      ...overrides.line,
    },
  });

/**
 * 共有 Jotai store と位置パイプライン内部状態をすべて初期化する。
 * テスト間で前回の測位・IMU・手動補正が持ち越されないようにする。
 */
export const resetSubwayGuidanceStore = () => {
  resetLocationState();
  resetTrackingLocationDedup();
  appStore.set(etaAnchorAtom, null);
  appStore.set(etaStopsAtom, []);
  appStore.set(lastImuArrivalAtom, null);
  appStore.set(lastGpsRecoveryAtom, null);
  appStore.set(lastUsableRecoveryFixAtom, null);
  appStore.set(manualStationCorrectionAtom, null);
  appStore.set(selectedLineAtom, null);
  appStore.set(imuRecordingActiveAtom, false);
  appStore.set(recordedRidePhaseAtom, null);
  appStore.set(recordedGuidanceLegAtom, undefined);
  appStore.set(backgroundTrialHandoffAtom, null);
  appStore.set(barometerWindowAtom, null);
  appStore.set(barometerObservationAtom, false);
  appStore.set(imuMagneticGuidanceAtom, false);
  appStore.set(imuShadowEnabledAtom, false);
  appStore.set(backgroundLocationTrackingAtom, false);
  appStore.set(stationState, {
    arrived: true,
    approaching: false,
    approachingStation: null,
    station: null,
    stations: [],
    stationsCache: [],
    pendingStation: null,
    pendingStations: [],
    selectedDirection: null,
    selectedBound: null,
    wantedDestination: null,
  });
  appStore.set(navigationState, (prev) => ({
    ...prev,
    headerState: 'CURRENT',
    bottomState: 'LINE',
    stationForHeader: null,
    leftStations: [],
    trainType: null,
    firstStop: false,
    autoModeEnabled: false,
    enabledLanguages: ['JA'],
  }));
  appStore.set(tuningState, (prev) => ({
    ...prev,
    headerTransitionInterval: 3000,
    devOverlayEnabled: false,
  }));
};

type HarnessRefs = {
  header: CommonHeaderProps | null;
  selectStation: ((station: Station) => void) | null;
};

function SubwayGuidanceHarness({ refs }: { refs: HarnessRefs }) {
  useRefreshStation();
  useEtaAnchor();
  useEtaFallback();
  useFirstStop(true);
  useTransitionHeaderState();
  const header = useHeaderCommonData();
  const { selectStation } = useManualCurrentStation();

  refs.header = header;
  refs.selectStation = selectStation;

  useEffect(() => {
    refs.header = header;
  }, [header, refs]);

  useEffect(() => {
    refs.selectStation = selectStation;
  }, [selectStation, refs]);

  return <EnabledImuArrival />;
}

const isHeaderTextConsistent = (
  header: CommonHeaderProps | null,
  phase: SubwayHeaderPhase | null
): boolean => {
  if (!header || !phase) return false;
  const shown =
    phase === 'CURRENT' ? header.currentStation : header.displayNextStation;
  if (!shown) return false;
  const expectedKanji = shown.name;
  const expectedKana = katakanaToHiragana(shown.nameKatakana);
  return (
    header.stationText === expectedKanji || header.stationText === expectedKana
  );
};

const readFrame = (
  atMs: number,
  cause: SubwayGoldenCause,
  refs: HarnessRefs
): SubwayGoldenFrame => {
  const station = appStore.get(stationAtom);
  const header = refs.header;
  const headerPhase = header
    ? (header.headerState.split('_')[0] as SubwayHeaderPhase)
    : null;
  const displayed =
    headerPhase === 'CURRENT'
      ? (header?.currentStation ?? null)
      : (header?.displayNextStation ?? null);

  return {
    atMs,
    cause,
    stationId: station?.id ?? null,
    stationName: station?.name ?? null,
    headerPhase,
    displayStationId: displayed?.id ?? null,
    displayStationName: displayed?.name ?? null,
    headerTextValid: isHeaderTextConsistent(header, headerPhase),
    arrived: appStore.get(displayArrivedAtom),
    approaching: appStore.get(displayApproachingAtom),
    imuTargetId: appStore.get(imuEtaTargetAtom)?.id ?? null,
    ambiguousStop: appStore.get(ambiguousImuStopAtom),
    holdingProgress: appStore.get(holdingImuProgressAtom),
  };
};

const hasStateChanged = (
  prev: SubwayGoldenFrame | undefined,
  next: SubwayGoldenFrame
): boolean =>
  !prev ||
  prev.stationId !== next.stationId ||
  prev.headerPhase !== next.headerPhase ||
  prev.displayStationId !== next.displayStationId ||
  prev.headerTextValid !== next.headerTextValid ||
  prev.arrived !== next.arrived ||
  prev.approaching !== next.approaching ||
  prev.imuTargetId !== next.imuTargetId ||
  prev.ambiguousStop !== next.ambiguousStop ||
  prev.holdingProgress !== next.holdingProgress;

const SENSOR_BOOT_OFFSET_MS = 10_000;

/**
 * 1駅間の 10 Hz DeviceMotion + 磁気 + 気圧イベント列を生成する。
 * 発車加速 → 走行振動 → 駅進入の惰行 → 最終制動 → 停車静止 の実列車プロファイルにより、
 * 実モデルの stop-forest.json がそのまま発車・停車を判定できる決定論的な波形を作る。
 */
export const buildSubwayLegSensorEvents = (options: {
  startMs: number;
  /** 発車加速開始（startMs からの相対秒）。既定 2 秒。 */
  departAtSec?: number;
  /** 停車静止の開始（startMs からの相対秒）。既定 85 秒。 */
  stopAtSec?: number;
  /** 波形終了（startMs からの相対秒）。既定 102 秒。 */
  endAtSec?: number;
  /** 走行中の磁場変動を含めるか。 */
  withMagneticField?: boolean;
  /** 気圧データ（1 Hz）を含めるか。 */
  withBarometer?: boolean;
}): SubwayGoldenEvent[] => {
  const {
    startMs,
    departAtSec = 2,
    stopAtSec = 85,
    endAtSec = 102,
    withMagneticField = true,
    withBarometer = false,
  } = options;
  const events: SubwayGoldenEvent[] = [];
  const totalTicks = Math.round(endAtSec * 10);
  const coastStartSec = stopAtSec - 15;
  const finalBrakeStartSec = stopAtSec - 5;

  for (let tick = 0; tick <= totalTicks; tick++) {
    const sec = tick / 10;
    const atMs = startMs + tick * 100;
    const sensorMs = SENSOR_BOOT_OFFSET_MS + atMs;
    const sensorSec = sensorMs / 1000;
    const alt = tick % 2 === 0 ? 1 : -1;

    let x = 0;
    let y = 0;
    let z = 0;
    let rotAlpha = 0;

    if (sec >= departAtSec && sec < departAtSec + 3.5) {
      // 発車加速: 進行軸方向へ持続した 0.65 m/s²
      x = 0.65;
      y = alt * 0.06;
      z = alt * 0.06;
      rotAlpha = 1.2;
    } else if (sec >= departAtSec + 3.5 && sec < coastStartSec) {
      // 地下走行中の高周波振動（特徴量基準窓 [24,15] を走行分布にする）
      x = alt * 0.5 + Math.sin(tick * 0.7) * 0.2;
      y = -alt * 0.35 + Math.cos(tick * 1.1) * 0.15;
      z = alt * 0.5 + Math.sin(tick * 1.3) * 0.2;
      rotAlpha = 5.0 + Math.sin(tick * 0.9) * 2.0;
    } else if (sec >= coastStartSec && sec < finalBrakeStartSec) {
      // 駅進入前の惰行・緩減速
      x = -0.15 + alt * 0.1;
      y = -alt * 0.08;
      z = alt * 0.1;
      rotAlpha = 1.5;
    } else if (sec >= finalBrakeStartSec && sec < stopAtSec) {
      // 停止位置に向けた最終制動
      x = -0.9 + alt * 0.08;
      y = -alt * 0.06;
      z = alt * 0.08;
      rotAlpha = 0.8;
    } else {
      // 駅停車中の静止状態
      x = 0;
      y = 0;
      z = 0;
      rotAlpha = 0;
    }

    if (withMagneticField) {
      // 走行・回生中は直流き電の磁場変動（SD > FIELD_CUTOFF ≒ 1.43 µT）、停止直前の空気制動〜停車中は安定
      const runningField = sec >= departAtSec && sec < stopAtSec - 2.5;
      const magnitude = runningField ? 45 + (tick % 2 === 0 ? 8 : -8) : 45;
      events.push({
        atMs,
        kind: 'field',
        sensorMs,
        magnitude,
      });
    }

    if (withBarometer && tick % 10 === 0) {
      // トンネル走行中は微気圧変動、停車中は安定
      const runningPressure = sec >= departAtSec && sec < stopAtSec;
      const pressureHpa = runningPressure
        ? 1013.2 + Math.sin(sec * 0.5) * 0.35
        : 1013.2;
      events.push({
        atMs,
        kind: 'pressure',
        sensorSec,
        pressureHpa,
      });
    }

    events.push({
      atMs,
      kind: 'motion',
      measurement: {
        acceleration: { x, y, z, timestamp: sensorSec },
        accelerationIncludingGravity: {
          x,
          y,
          z: z + 9.81,
          timestamp: sensorSec,
        },
        rotationRate: {
          alpha: rotAlpha,
          beta: 0,
          gamma: 0,
          timestamp: sensorSec,
        },
      } as DeviceMotionMeasurement,
    });
  }

  return events;
};

/**
 * 地下鉄シナリオを実パイプライン全体でリプレイし、ゴールデン遷移履歴を返す。
 */
export const replaySubwayGolden = async (
  scenario: SubwayGoldenScenario,
  routeBridge: SubwayRouteBridge,
  sensorBridge: SubwaySensorBridge
): Promise<SubwayGoldenResult> => {
  const {
    lineId,
    lineName = 'Subway Golden Line',
    direction,
    stations,
    routeStops,
    originId,
    boundId,
    os = 'ios',
    imuMode = 'recorded',
    magneticGuidance = false,
    barometerObservation = false,
    // 2026-12-08 (火・平日) 10:00 JST
    epochMs = Date.UTC(2026, 11, 8, 1, 0, 0),
    events,
  } = scenario;

  const origin = stations.find((s) => s.id === originId);
  const bound = stations.find((s) => s.id === boundId);
  if (!origin || !bound) {
    throw new Error(
      `Invalid origin (${originId}) or bound (${boundId}) station ID`
    );
  }

  const originalOS = Platform.OS;
  const previousAppState = AppState.currentState;
  const previousDecision = getImuDecisionDiagnostics().recent.at(-1);

  jest.useFakeTimers();
  jest.setSystemTime(epochMs);
  Object.defineProperty(Platform, 'OS', { value: os, configurable: true });
  AppState.currentState = 'active';
  setI18nConfig();

  resetSubwayGuidanceStore();
  const travelsInStoredOrder = direction === 'INBOUND';
  routeBridge.setRoute({ stops: routeStops }, travelsInStoredOrder);

  appStore.set(
    selectedLineAtom,
    createLine(lineId, {
      nameShort: lineName,
      nameFull: lineName,
      lineType: LineType.Subway,
      transportType: TransportType.Rail,
    })
  );
  appStore.set(stationState, {
    arrived: true,
    approaching: false,
    approachingStation: null,
    station: origin,
    stations,
    stationsCache: [stations],
    pendingStation: null,
    pendingStations: [],
    selectedDirection: direction,
    selectedBound: bound,
    wantedDestination: null,
  });
  appStore.set(navigationState, (prev) => ({
    ...prev,
    headerState: 'CURRENT',
    bottomState: 'LINE',
    stationForHeader: origin,
    leftStations: [],
    trainType: null,
    firstStop: false,
    autoModeEnabled: false,
    enabledLanguages: ['JA'],
  }));
  appStore.set(imuShadowEnabledAtom, true);
  appStore.set(imuMagneticGuidanceAtom, magneticGuidance);
  appStore.set(barometerObservationAtom, barometerObservation);
  appStore.set(imuRecordingActiveAtom, imuMode === 'recorded');

  const refs: HarnessRefs = { header: null, selectStation: null };
  const frames: SubwayGoldenFrame[] = [];
  const recordIfChanged = (cause: SubwayGoldenCause) => {
    const next = readFrame(Date.now() - epochMs, cause, refs);
    if (hasStateChanged(frames.at(-1), next)) {
      frames.push(next);
    }
  };

  const view = render(
    <Provider store={appStore}>
      <SubwayGuidanceHarness refs={refs} />
    </Provider>
  );

  try {
    // 初期マウント時の非同期センサー購読（DeviceMotion / Magnetometer / Barometer）をすべて完了させる。
    await act(async () => {
      for (let i = 0; i < 6; i++) {
        await Promise.resolve();
      }
    });
    recordIfChanged('initial');

    const advanceTo = (targetMs: number) => {
      const targetWall = epochMs + targetMs;
      while (Date.now() < targetWall) {
        const remaining = targetWall - Date.now();
        // ETA接近タイマーやヘッダー更新間隔の中間遷移を逃さないよう 1 秒刻みで進める。
        const step = Math.min(remaining, 1000);
        act(() => {
          jest.advanceTimersByTime(step);
        });
        recordIfChanged('timer');
      }
    };

    const sorted = [...events].sort((a, b) => a.atMs - b.atMs);
    for (const event of sorted) {
      if (event.atMs > Date.now() - epochMs) {
        advanceTo(event.atMs);
      }

      switch (event.kind) {
        case 'fix': {
          const { latitude, longitude, accuracy, speed, fixAtMs, direct } =
            event.fix;
          const location: LocationObject = {
            timestamp: epochMs + (fixAtMs ?? event.atMs),
            coords: {
              latitude,
              longitude,
              accuracy,
              speed: speed ?? null,
              altitude: null,
              altitudeAccuracy: null,
              heading: null,
            },
          };
          act(() => {
            if (direct) {
              appStore.set(locationAtom, location);
            } else {
              handleTrackingLocation(location);
            }
          });
          recordIfChanged('fix');
          break;
        }
        case 'phase': {
          act(() => {
            appStore.set(recordedRidePhaseAtom, {
              phase: event.phase,
              timeMs: SENSOR_BOOT_OFFSET_MS + (event.sensorMs ?? event.atMs),
            });
          });
          recordIfChanged('phase');
          break;
        }
        case 'motion': {
          act(() => {
            sensorBridge.emitMotion(event.measurement);
          });
          recordIfChanged('motion');
          break;
        }
        case 'field': {
          act(() => {
            sensorBridge.emitField(event.sensorMs, event.magnitude);
          });
          break;
        }
        case 'pressure': {
          act(() => {
            sensorBridge.emitPressure(event.sensorSec, event.pressureHpa);
          });
          break;
        }
        case 'correction': {
          const target = stations.find((s) => s.id === event.stationId);
          if (!target) {
            throw new Error(
              `Unknown correction station ID: ${event.stationId}`
            );
          }
          act(() => {
            refs.selectStation?.(target);
          });
          recordIfChanged('correction');
          break;
        }
        case 'wait': {
          recordIfChanged('timer');
          break;
        }
      }
    }

    const recent = getImuDecisionDiagnostics().recent;
    const decisions = recent.slice(
      previousDecision ? recent.indexOf(previousDecision) + 1 : 0
    );

    return {
      frames,
      decisions,
      pipelineCounts: getLocationPipelineCounts(),
    };
  } finally {
    view.unmount();
    resetSubwayGuidanceStore();
    routeBridge.setRoute(null, true);
    AppState.currentState = previousAppState;
    Object.defineProperty(Platform, 'OS', {
      value: originalOS,
      configurable: true,
    });
    jest.useRealTimers();
  }
};
