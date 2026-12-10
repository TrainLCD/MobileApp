import type { DeviceMotionMeasurement } from 'expo-sensors';
import { LineType, StopCondition, TransportType } from '~/@types/graphql';
import type { RouteStop } from '~/lib/imuShadow';
import * as trackDistances from '~/lib/trackDistances';
import * as appVariant from '~/utils/isDevApp';
import {
  buildSubwayLegSensorEvents,
  createSubwayStation,
  replaySubwayGolden,
  type SubwayRouteBridge,
  type SubwaySensorBridge,
} from '~/utils/test/subwayGoldenHarness';
import {
  scoreSubwayRide,
  summarizeGoldenFrames,
} from '~/utils/test/subwayGoldenScorer';

let mockRoute: { stops: RouteStop[] } | null = null;
let mockTravelsInStoredOrder = true;
const mockMotionListeners = new Set<
  (measurement: DeviceMotionMeasurement) => void
>();
const mockFieldListeners = new Set<
  (timeMs: number, magnitude: number) => void
>();
const mockPressureListeners = new Set<
  (sample: { timestamp: number; pressure: number }) => void
>();

jest.mock('@react-navigation/native', () => ({
  useIsFocused: () => true,
}));

jest.mock('~/hooks/useEstimateArrivalTimesRoute', () => ({
  useEstimateArrivalTimesRoute: () => ({
    route: mockRoute,
    travelsInStoredOrder: mockTravelsInStoredOrder,
  }),
}));

jest.mock('~/lib/remoteConfig', () => ({
  isEtaAssistEnabled: () => true,
  getMaxPermitAccuracy: () => 3000,
  getEtaFallbackArrivalConfirmMarginSec: () => 0,
}));

jest.mock('~/lib/imuShadowSensor', () => ({
  ...jest.requireActual('~/lib/imuShadowSensor'),
  loadImuShadowSensor: async () => ({
    getPermissionsAsync: async () => ({ granted: true }),
    requestPermissionsAsync: async () => ({ granted: true }),
    isAvailableAsync: async () => true,
    setUpdateInterval: jest.fn(),
    addListener: (fn: (measurement: DeviceMotionMeasurement) => void) => {
      mockMotionListeners.add(fn);
      return {
        remove: () => {
          mockMotionListeners.delete(fn);
        },
      };
    },
  }),
  subscribeImuTrialField: async (
    receive: (timeMs: number, magnitude: number) => void
  ) => {
    mockFieldListeners.add(receive);
    return {
      remove: () => {
        mockFieldListeners.delete(receive);
      },
    };
  },
}));

jest.mock('expo-sensors', () => ({
  Barometer: {
    isAvailableAsync: async () => true,
    setUpdateInterval: jest.fn(),
    addListener: (
      fn: (sample: { timestamp: number; pressure: number }) => void
    ) => {
      mockPressureListeners.add(fn);
      return {
        remove: () => {
          mockPressureListeners.delete(fn);
        },
      };
    },
  },
}));

jest.mock('~/utils/rideObservation', () => ({
  observeRide: jest.fn(),
}));

jest.mock('~/utils/imuDecisionTelemetry', () => ({
  scheduleImuDecision: jest.fn(),
}));

jest.mock('~/utils/native/ios/sensitiveNotificationMoudle', () => ({
  __esModule: true,
  default: jest.fn(async () => {}),
}));

const routeBridge: SubwayRouteBridge = {
  setRoute: (route, travelsInStoredOrder) => {
    mockRoute = route;
    mockTravelsInStoredOrder = travelsInStoredOrder;
  },
};

const sensorBridge: SubwaySensorBridge = {
  emitMotion: (measurement) => {
    for (const listener of mockMotionListeners) listener(measurement);
  },
  emitField: (sensorMs, magnitude) => {
    for (const listener of mockFieldListeners) listener(sensorMs, magnitude);
  },
  emitPressure: (sensorSec, pressureHpa) => {
    for (const listener of mockPressureListeners) {
      listener({ timestamp: sensorSec, pressure: pressureHpa });
    }
  },
};

const buildOedoLine = () => {
  const lineId = 99301;
  const stations = [
    createSubwayStation(
      9930135,
      '練馬',
      'ネリマ',
      35.737705,
      139.654328,
      lineId
    ),
    createSubwayStation(
      9930136,
      '豊島園',
      'トシマエン',
      35.742567,
      139.648948,
      lineId
    ),
    createSubwayStation(
      9930137,
      '練馬春日町',
      'ネリマカスガチョウ',
      35.751452,
      139.640236,
      lineId
    ),
    createSubwayStation(
      9930138,
      '光が丘',
      'ヒカリガオカ',
      35.758429,
      139.628718,
      lineId
    ),
  ];
  const arrivalSec = [0, 78.314, 243.67, 403.714];
  const departureSec = [0, 114.314, 279.67, 403.714];
  const routeStops: RouteStop[] = stations.map((s, i) => ({
    stationId: s.id,
    stationGroupId: s.groupId,
    stopsHere: true,
    cumulativeMinutes: arrivalSec[i] / 60,
    departureCumulativeMinutes: departureSec[i] / 60,
  }));
  return { lineId, stations, routeStops };
};

const buildHanzomonLine = () => {
  const lineId = 28008;
  const stations = [
    createSubwayStation(
      2800804,
      '永田町',
      'ナガタチョウ',
      35.678757,
      139.740258,
      lineId
    ),
    createSubwayStation(
      2800805,
      '半蔵門',
      'ハンゾウモン',
      35.685703,
      139.74163,
      lineId
    ),
    createSubwayStation(
      2800806,
      '九段下',
      'クダンシタ',
      35.695589,
      139.751948,
      lineId
    ),
    createSubwayStation(
      2800807,
      '神保町',
      'ジンボウチョウ',
      35.695966,
      139.757606,
      lineId
    ),
  ];
  const arrivalMin = [0, 2, 4.5, 6.5];
  const departureMin = [0, 2.5, 5, 6.5];
  const routeStops: RouteStop[] = stations.map((s, i) => ({
    stationId: s.id,
    stationGroupId: s.groupId,
    stopsHere: true,
    cumulativeMinutes: arrivalMin[i],
    departureCumulativeMinutes: departureMin[i],
  }));
  return { lineId, stations, routeStops };
};

beforeEach(() => {
  jest.replaceProperty(appVariant, 'isCanaryApp', true);
  jest.spyOn(trackDistances, 'getTrackDistance').mockReturnValue(null);
});

afterEach(() => {
  mockMotionListeners.clear();
  mockFieldListeners.clear();
  mockPressureListeners.clear();
  jest.restoreAllMocks();
  jest.clearAllMocks();
});

describe('地下鉄対応ゴールデンテスト（実パイプライン結合）', () => {
  it('1. 純地下区間（GPS完全欠測）: 大江戸線 練馬→豊島園→練馬春日町→光が丘 の全駅発着ゴールデン', async () => {
    const { lineId, stations, routeStops } = buildOedoLine();
    const result = await replaySubwayGolden(
      {
        lineId,
        lineName: '都営大江戸線',
        direction: 'INBOUND',
        stations,
        routeStops,
        originId: 9930135,
        boundId: 9930138,
        events: [
          // 練馬発 → 豊島園着（ETA 78.314s、接近は 40% = 31.326s 前 → 46.988s 後）
          { atMs: 1_000, kind: 'phase', phase: 'running' },
          { atMs: 80_000, kind: 'phase', phase: 'stop' },
          // 豊島園発 → 練馬春日町着（ETA 129.356s、接近は 51.742s 前 → 77.614s 後）
          { atMs: 115_000, kind: 'phase', phase: 'running' },
          { atMs: 245_000, kind: 'phase', phase: 'stop' },
          // 練馬春日町発 → 光が丘着（ETA 124.044s、接近は 49.618s 前 → 74.426s 後）
          { atMs: 280_000, kind: 'phase', phase: 'running' },
          { atMs: 405_000, kind: 'phase', phase: 'stop' },
          { atMs: 420_000, kind: 'wait' },
        ],
      },
      routeBridge,
      sensorBridge
    );

    expect(summarizeGoldenFrames(result.frames)).toEqual([
      {
        atMs: 0,
        cause: 'initial',
        station: '練馬',
        header: 'CURRENT:練馬',
        headerTextValid: true,
        arrived: true,
        approaching: false,
        imuTargetId: null,
        ambiguousStop: false,
        holdingProgress: false,
      },
      {
        atMs: 1000,
        cause: 'phase',
        station: '練馬',
        header: 'NEXT:豊島園',
        headerTextValid: true,
        arrived: false,
        approaching: false,
        imuTargetId: 9930136,
        ambiguousStop: false,
        holdingProgress: true,
      },
      {
        atMs: 48000,
        cause: 'timer',
        station: '練馬',
        header: 'NEXT:豊島園',
        headerTextValid: true,
        arrived: false,
        approaching: true,
        imuTargetId: 9930136,
        ambiguousStop: false,
        holdingProgress: true,
      },
      {
        atMs: 51000,
        cause: 'timer',
        station: '練馬',
        header: 'ARRIVING:豊島園',
        headerTextValid: true,
        arrived: false,
        approaching: true,
        imuTargetId: 9930136,
        ambiguousStop: false,
        holdingProgress: true,
      },
      {
        atMs: 80000,
        cause: 'phase',
        station: '豊島園',
        header: 'CURRENT:豊島園',
        headerTextValid: true,
        arrived: true,
        approaching: false,
        imuTargetId: null,
        ambiguousStop: false,
        holdingProgress: true,
      },
      {
        atMs: 115000,
        cause: 'phase',
        station: '豊島園',
        header: 'NEXT:練馬春日町',
        headerTextValid: true,
        arrived: false,
        approaching: false,
        imuTargetId: 9930137,
        ambiguousStop: false,
        holdingProgress: true,
      },
      {
        atMs: 193000,
        cause: 'timer',
        station: '豊島園',
        header: 'NEXT:練馬春日町',
        headerTextValid: true,
        arrived: false,
        approaching: true,
        imuTargetId: 9930137,
        ambiguousStop: false,
        holdingProgress: true,
      },
      {
        atMs: 195000,
        cause: 'timer',
        station: '豊島園',
        header: 'ARRIVING:練馬春日町',
        headerTextValid: true,
        arrived: false,
        approaching: true,
        imuTargetId: 9930137,
        ambiguousStop: false,
        holdingProgress: true,
      },
      {
        atMs: 245000,
        cause: 'phase',
        station: '練馬春日町',
        header: 'CURRENT:練馬春日町',
        headerTextValid: true,
        arrived: true,
        approaching: false,
        imuTargetId: null,
        ambiguousStop: false,
        holdingProgress: true,
      },
      {
        atMs: 280000,
        cause: 'phase',
        station: '練馬春日町',
        header: 'NEXT:光が丘',
        headerTextValid: true,
        arrived: false,
        approaching: false,
        imuTargetId: 9930138,
        ambiguousStop: false,
        holdingProgress: true,
      },
      {
        atMs: 355000,
        cause: 'timer',
        station: '練馬春日町',
        header: 'NEXT:光が丘',
        headerTextValid: true,
        arrived: false,
        approaching: true,
        imuTargetId: 9930138,
        ambiguousStop: false,
        holdingProgress: true,
      },
      {
        atMs: 357000,
        cause: 'timer',
        station: '練馬春日町',
        header: 'ARRIVING:光が丘',
        headerTextValid: true,
        arrived: false,
        approaching: true,
        imuTargetId: 9930138,
        ambiguousStop: false,
        holdingProgress: true,
      },
      {
        atMs: 405000,
        cause: 'phase',
        station: '光が丘',
        header: 'CURRENT:光が丘',
        headerTextValid: true,
        arrived: true,
        approaching: false,
        imuTargetId: null,
        ambiguousStop: false,
        holdingProgress: true,
      },
    ]);

    const scored = scoreSubwayRide(result.frames, [
      { stationId: 9930136, arrivalMs: 80_000, departureMs: 115_000 },
      { stationId: 9930137, arrivalMs: 245_000, departureMs: 280_000 },
      { stationId: 9930138, arrivalMs: 405_000, departureMs: 420_000 },
    ]);
    expect(scored).toHaveLength(1);
    expect(scored[0].allPassed).toBe(true);
    expect(scored[0].orderMatches).toBe(true);
  });

  it.each(['ios', 'android'] as const)(
    '2. 地下の粗い測位（2000m・両駅包含）＋停車中測位揺れ維持（%s）: 半蔵門線 永田町→半蔵門→九段下',
    async (os) => {
      const { lineId, stations, routeStops } = buildHanzomonLine();
      const result = await replaySubwayGolden(
        {
          lineId,
          lineName: '東京メトロ半蔵門線',
          direction: 'INBOUND',
          stations,
          routeStops,
          originId: 2800804,
          boundId: 2800807,
          os,
          events: [
            // 発車前の粗い地下測位（永田町・半蔵門の双方を誤差2000m内に含む）
            {
              atMs: 500,
              kind: 'fix',
              fix: { latitude: 35.682455, longitude: 139.7408, accuracy: 2000 },
            },
            { atMs: 2_000, kind: 'phase', phase: 'running' },
            // 走行中にも同じ両駅包含の粗い測位が届くが、IMU発車表示を上書きしない
            {
              atMs: 30_000,
              kind: 'fix',
              fix: { latitude: 35.683, longitude: 139.741, accuracy: 2000 },
            },
            // ETA 120s の 40%（48s）前 = 発車72s後（atMs 74000）に「まもなく」
            {
              atMs: 118_000,
              kind: 'fix',
              fix: { latitude: 35.6851, longitude: 139.7415, accuracy: 2000 },
            },
            // IMU停車確定（118s経過 >= 72s）
            { atMs: 120_000, kind: 'phase', phase: 'stop' },
            // 停車中、半蔵門の到着圏をわずかに外れるが誤差円が重なる静止測位（speed=0）が届いても停車維持
            {
              atMs: 130_000,
              kind: 'fix',
              fix: {
                latitude: 35.6881,
                longitude: 139.74163,
                accuracy: 150,
                speed: 0,
              },
            },
            // 次区間発車 → 九段下到着（ETA 120s）
            { atMs: 150_000, kind: 'phase', phase: 'running' },
            { atMs: 268_000, kind: 'phase', phase: 'stop' },
            { atMs: 280_000, kind: 'wait' },
          ],
        },
        routeBridge,
        sensorBridge
      );

      // iOS / Android の測位パイプライン差にかかわらず、ユーザーに見える発着シーケンスは一致する
      // 120s: IMU停車で半蔵門到着（holdingProgress: true）
      // 130s: 誤差円が重なる静止測位でGPS保留が解けても、半蔵門の停車表示を維持
      // 268s: IMU停車で九段下到着
      const arrivedFrames = result.frames.filter(
        (f) => f.arrived && f.cause !== 'initial'
      );
      expect(
        arrivedFrames.map((f) => [
          f.atMs,
          f.stationName,
          f.headerPhase,
          f.holdingProgress,
        ])
      ).toEqual([
        [120_000, '半蔵門', 'CURRENT', true],
        [130_000, '半蔵門', 'CURRENT', false],
        [268_000, '九段下', 'CURRENT', true],
      ]);

      const scored = scoreSubwayRide(result.frames, [
        { stationId: 2800805, arrivalMs: 120_000, departureMs: 150_000 },
        { stationId: 2800806, arrivalMs: 268_000, departureMs: 280_000 },
      ]);
      expect(scored[0].allPassed).toBe(true);
    }
  );

  it('3. 手動現在駅補正からの自動案内再開: 永田町から半蔵門へ手動補正後、九段下へ自動到着する', async () => {
    const { lineId, stations, routeStops } = buildHanzomonLine();
    const result = await replaySubwayGolden(
      {
        lineId,
        lineName: '東京メトロ半蔵門線',
        direction: 'INBOUND',
        stations,
        routeStops,
        originId: 2800804,
        boundId: 2800807,
        events: [
          // 永田町寄りの粗い地下測位（永田町・半蔵門を包含し、半蔵門到着圏外）
          {
            atMs: 1_000,
            kind: 'fix',
            fix: { latitude: 35.682455, longitude: 139.735161, accuracy: 2000 },
          },
          // 補正前に誤った起点（永田町）で一度走行中になる
          { atMs: 2_000, kind: 'phase', phase: 'running' },
          // 利用者が半蔵門へ手動補正
          { atMs: 13_000, kind: 'correction', stationId: 2800805 },
          // 半蔵門からの実発車 → 粗い測位 → 九段下到着（ETA 120s）
          { atMs: 24_000, kind: 'phase', phase: 'running' },
          {
            atMs: 50_000,
            kind: 'fix',
            fix: { latitude: 35.69, longitude: 139.747, accuracy: 2100 },
          },
          { atMs: 130_000, kind: 'phase', phase: 'stop' },
          { atMs: 150_000, kind: 'wait' },
        ],
      },
      routeBridge,
      sensorBridge
    );

    expect(summarizeGoldenFrames(result.frames)).toEqual([
      {
        atMs: 0,
        cause: 'initial',
        station: '永田町',
        header: 'CURRENT:永田町',
        headerTextValid: true,
        arrived: true,
        approaching: false,
        imuTargetId: null,
        ambiguousStop: false,
        holdingProgress: false,
      },
      {
        atMs: 1000,
        cause: 'fix',
        station: '永田町',
        header: 'CURRENT:永田町',
        headerTextValid: true,
        arrived: false,
        approaching: false,
        imuTargetId: null,
        ambiguousStop: false,
        holdingProgress: false,
      },
      {
        atMs: 2000,
        cause: 'phase',
        station: '永田町',
        header: 'NEXT:半蔵門',
        headerTextValid: true,
        arrived: false,
        approaching: false,
        imuTargetId: 2800805,
        ambiguousStop: false,
        holdingProgress: true,
      },
      {
        atMs: 13000,
        cause: 'correction',
        station: '半蔵門',
        header: 'NEXT:九段下',
        headerTextValid: true,
        arrived: false,
        approaching: false,
        imuTargetId: null,
        ambiguousStop: false,
        holdingProgress: false,
      },
      {
        atMs: 24000,
        cause: 'phase',
        station: '半蔵門',
        header: 'NEXT:九段下',
        headerTextValid: true,
        arrived: false,
        approaching: false,
        imuTargetId: 2800806,
        ambiguousStop: false,
        holdingProgress: true,
      },
      {
        atMs: 96000,
        cause: 'timer',
        station: '半蔵門',
        header: 'NEXT:九段下',
        headerTextValid: true,
        arrived: false,
        approaching: true,
        imuTargetId: 2800806,
        ambiguousStop: false,
        holdingProgress: true,
      },
      {
        atMs: 99000,
        cause: 'timer',
        station: '半蔵門',
        header: 'ARRIVING:九段下',
        headerTextValid: true,
        arrived: false,
        approaching: true,
        imuTargetId: 2800806,
        ambiguousStop: false,
        holdingProgress: true,
      },
      {
        atMs: 130000,
        cause: 'phase',
        station: '九段下',
        header: 'CURRENT:九段下',
        headerTextValid: true,
        arrived: true,
        approaching: false,
        imuTargetId: null,
        ambiguousStop: false,
        holdingProgress: true,
      },
    ]);

    const scored = scoreSubwayRide(result.frames, [
      { stationId: 2800806, arrivalMs: 130_000, departureMs: 150_000 },
    ]);
    // 補正前後で2区間になり、補正後の九段下自動到着が合格する
    expect(scored).toHaveLength(2);
    expect(scored[1].allPassed).toBe(true);
  });

  it('4a. 駅間信号待ち（ETAの60%未満の早期停車）は保留し、再発車後の正規停車で到着する', async () => {
    const { lineId, stations, routeStops } = buildHanzomonLine();
    const result = await replaySubwayGolden(
      {
        lineId,
        lineName: '東京メトロ半蔵門線',
        direction: 'INBOUND',
        stations,
        routeStops,
        originId: 2800804,
        boundId: 2800807,
        events: [
          { atMs: 1_000, kind: 'phase', phase: 'running' },
          // 50s 経過（ETA 120s の 41.7% < 60%）で信号待ち停車 → 保留
          { atMs: 51_000, kind: 'phase', phase: 'stop' },
          // 10s 停車後に再発車（受付時刻 72s 到達前なので unresolvedRestart にならない）
          { atMs: 61_000, kind: 'phase', phase: 'running' },
          // 発車から 125s 経過で正規の駅停車 → 半蔵門到着
          { atMs: 126_000, kind: 'phase', phase: 'stop' },
          { atMs: 140_000, kind: 'wait' },
        ],
      },
      routeBridge,
      sensorBridge
    );

    // 51s の信号待ちでは駅が進まず、before-arrival-window が記録される
    expect(
      result.decisions.some(
        (d) => d.outcome === 'before-arrival-window' && d.targetId === 2800805
      )
    ).toBe(true);
    expect(
      result.frames.filter((f) => f.atMs >= 51_000 && f.atMs < 126_000)
    ).not.toContainEqual(expect.objectContaining({ arrived: true }));
    expect(result.frames.at(-1)).toMatchObject({
      atMs: 126_000,
      stationName: '半蔵門',
      headerPhase: 'CURRENT',
      arrived: true,
    });
  });

  it('4b. ETA60%未満の早期停車でも、次駅に収まる高精度GPS裏付け（15m・速度0）があれば即座に到着する', async () => {
    const { lineId, stations, routeStops } = buildHanzomonLine();
    const result = await replaySubwayGolden(
      {
        lineId,
        lineName: '東京メトロ半蔵門線',
        direction: 'INBOUND',
        stations,
        routeStops,
        originId: 2800804,
        boundId: 2800807,
        events: [
          { atMs: 1_000, kind: 'phase', phase: 'running' },
          // 50s 後（ETA 120s の 41.7%）に半蔵門直上の高精度静止測位
          {
            atMs: 49_000,
            kind: 'fix',
            fix: {
              latitude: 35.685703,
              longitude: 139.74163,
              accuracy: 15,
              speed: 0,
            },
          },
          { atMs: 51_000, kind: 'phase', phase: 'stop' },
          { atMs: 60_000, kind: 'wait' },
        ],
      },
      routeBridge,
      sensorBridge
    );

    // 高精度GPSが半蔵門の到着圏内であることを裏付け、早期停車で到着が確定する
    const arrivedFrame = result.frames.find((f) => f.stationId === 2800805);
    expect(arrivedFrame).toMatchObject({
      stationId: 2800805,
      stationName: '半蔵門',
      headerPhase: 'CURRENT',
      headerTextValid: true,
      arrived: true,
    });
    expect(arrivedFrame?.atMs).toBeLessThanOrEqual(51_000);
  });

  it('5a. 途中駅の見逃しによる遅延停車（Ambiguous Stop）は駅名を保留し、明確なGPS測位で復帰する', async () => {
    const { lineId, stations, routeStops } = buildOedoLine();
    const result = await replaySubwayGolden(
      {
        lineId,
        lineName: '都営大江戸線',
        direction: 'INBOUND',
        stations,
        routeStops,
        originId: 9930135,
        boundId: 9930138,
        events: [
          // 練馬発（豊島園 ETA 78.3s、練馬春日町 ETA 243.7s）
          { atMs: 1_000, kind: 'phase', phase: 'running' },
          // 222.2s 経過して初停車 → 豊島園より練馬春日町に近いため駅名保留（ambiguous-stop）
          { atMs: 223_243, kind: 'phase', phase: 'stop' },
          { atMs: 230_000, kind: 'wait' },
          // 練馬春日町で高精度GPSを取得 → 保留解除して練馬春日町へ復帰
          {
            atMs: 235_000,
            kind: 'fix',
            fix: {
              latitude: 35.751452,
              longitude: 139.640236,
              accuracy: 20,
              speed: 0,
            },
          },
          { atMs: 245_000, kind: 'wait' },
        ],
      },
      routeBridge,
      sensorBridge
    );

    // 223_243ms の曖昧停車で接近を取り消し、同期的に NEXT:豊島園 へ戻して練馬起点のまま次駅案内を続ける
    const heldFrame = result.frames.find((f) => f.ambiguousStop);
    expect(heldFrame).toMatchObject({
      atMs: 223_243,
      stationName: '練馬',
      headerPhase: 'NEXT',
      displayStationName: '豊島園',
      headerTextValid: true,
      arrived: false,
      approaching: false,
      ambiguousStop: true,
    });
    expect(
      result.decisions.some((d) => d.holdReason === 'ambiguous-stop')
    ).toBe(true);

    // 235_000ms の明確なGPS測位で練馬春日町へ復帰し、保留が解ける
    expect(result.frames.at(-1)).toMatchObject({
      atMs: 235_000,
      stationName: '練馬春日町',
      headerPhase: 'CURRENT',
      displayStationName: '練馬春日町',
      headerTextValid: true,
      arrived: true,
      ambiguousStop: false,
    });
  });

  it('5b. 受付窓をまたぐ保留停車後の再発車（Unresolved Restart）で接近を取り消し、手動補正後に次駅へ進む', async () => {
    const { lineId, stations, routeStops } = buildOedoLine();
    const result = await replaySubwayGolden(
      {
        lineId,
        lineName: '都営大江戸線',
        direction: 'INBOUND',
        stations,
        routeStops,
        originId: 9930135,
        boundId: 9930138,
        events: [
          { atMs: 1_000, kind: 'phase', phase: 'running' },
          // 40s 経過（ETA 78.3s の 60% = 47s 未満）で早期停車 → 保留
          { atMs: 41_000, kind: 'phase', phase: 'stop' },
          // そのまま 55s 経過後に再発車（受付時刻をまたいだため接近案内を取り消し）
          { atMs: 56_000, kind: 'phase', phase: 'running' },
          // 再発車から 90s 後に停車（豊島園→練馬春日町 129.4s の 60% = 77.6s 超過）→ 曖昧停車
          { atMs: 146_000, kind: 'phase', phase: 'stop' },
          // 利用者が練馬春日町へ手動補正 → 保留解除
          { atMs: 155_000, kind: 'correction', stationId: 9930137 },
          // 補正後に光が丘へ自動走行（粗い地下測位が届いて手動補正時の測位参照から切り替わる）→ 光が丘到着
          { atMs: 170_000, kind: 'phase', phase: 'running' },
          {
            atMs: 200_000,
            kind: 'fix',
            fix: {
              latitude: 35.754,
              longitude: 139.635,
              accuracy: 2000,
            },
          },
          { atMs: 295_000, kind: 'phase', phase: 'stop' },
          { atMs: 310_000, kind: 'wait' },
        ],
      },
      routeBridge,
      sensorBridge
    );

    // 再発車（56s）時点で接近表示が取り消されている
    const afterRestart = result.frames
      .filter((f) => f.atMs >= 56_000 && f.atMs < 146_000)
      .at(-1);
    expect(afterRestart).toMatchObject({
      stationName: '練馬',
      approaching: false,
      arrived: false,
    });

    // 146s で曖昧停車になり、155s の手動補正で練馬春日町へ復帰、295s で光が丘へ自動到着
    expect(
      result.frames.some((f) => f.atMs === 146_000 && f.ambiguousStop)
    ).toBe(true);
    expect(
      result.frames.some(
        (f) =>
          f.atMs === 155_000 &&
          f.cause === 'correction' &&
          f.stationName === '練馬春日町' &&
          !f.ambiguousStop
      )
    ).toBe(true);
    expect(result.frames.at(-1)).toMatchObject({
      atMs: 295_000,
      stationName: '光が丘',
      headerPhase: 'CURRENT',
      arrived: true,
    });
  });

  it('6. 停車見逃し後の2駅包含・粗いGPS復帰と後方巻き戻り防止: 豊島園見逃し→練馬春日町復帰→後方揺れ保留→光が丘到着', async () => {
    const { lineId, stations, routeStops } = buildOedoLine();
    // 練馬春日町のやや南東（35.7508, 139.6410）で精度 1250m の粗い測位:
    // 練馬春日町（~100m <= 225m 最小到着圏）と豊島園（~1165m > 350m 最大到着圏、<= 1250m 誤差円）
    // の2駅のみが誤差円内に入り、光が丘（~1395m > 1250m）と練馬（~1885m > 1250m）は誤差円外。
    const result = await replaySubwayGolden(
      {
        lineId,
        lineName: '都営大江戸線',
        direction: 'INBOUND',
        stations,
        routeStops,
        originId: 9930135,
        boundId: 9930138,
        events: [
          // 練馬発（豊島園を見逃したまま走行）
          { atMs: 1_000, kind: 'phase', phase: 'running' },
          // 練馬春日町の予定到着時刻（244.67s）前（200s）では2駅包含測位を保留
          {
            atMs: 200_000,
            kind: 'fix',
            fix: {
              latitude: 35.7508,
              longitude: 139.641,
              accuracy: 1250,
              direct: true,
            },
          },
          // 練馬春日町の予定到着時刻（244.67s）以降（250s）の同じ2駅包含測位で1件復帰
          {
            atMs: 250_000,
            kind: 'fix',
            fix: {
              latitude: 35.7508,
              longitude: 139.641,
              accuracy: 1250,
              direct: true,
            },
          },
          // 復帰直後、測位の中心が後方の豊島園側へ寄っても誤差円が練馬春日町を含む間は巻き戻さない
          {
            atMs: 265_000,
            kind: 'fix',
            fix: {
              latitude: 35.744,
              longitude: 139.647,
              accuracy: 1250,
              direct: true,
            },
          },
          // 光が丘へ到着する明確な測位で通常通り次駅へ進む
          {
            atMs: 410_000,
            kind: 'fix',
            fix: {
              latitude: 35.758429,
              longitude: 139.628718,
              accuracy: 25,
              speed: 0,
              direct: true,
            },
          },
          { atMs: 420_000, kind: 'wait' },
        ],
      },
      routeBridge,
      sensorBridge
    );

    // 200s 時点ではまだ練馬のまま（予定時刻前の早期復帰を防止）
    const beforeRecovery = result.frames
      .filter((f) => f.atMs <= 249_000)
      .at(-1);
    expect(beforeRecovery).toMatchObject({
      stationName: '練馬',
      arrived: false,
      holdingProgress: true,
    });

    // 250s で練馬春日町へ復帰
    const recovered = result.frames.find(
      (f) => f.atMs === 250_000 && f.stationName === '練馬春日町'
    );
    expect(recovered).toMatchObject({
      stationName: '練馬春日町',
      headerPhase: 'CURRENT',
      displayStationName: '練馬春日町',
      headerTextValid: true,
      arrived: true,
    });

    // 265s の後方揺れで豊島園へ巻き戻らず、練馬春日町を保持する
    const duringRollbackAttempt = result.frames
      .filter((f) => f.atMs >= 250_000 && f.atMs < 410_000)
      .every((f) => f.stationName === '練馬春日町');
    expect(duringRollbackAttempt).toBe(true);
    expect(
      result.frames.some((f) => f.atMs === 265_000 && f.holdingProgress)
    ).toBe(true);

    // 410s で光が丘へ正常に進む
    expect(result.frames.at(-1)).toMatchObject({
      atMs: 410_000,
      stationName: '光が丘',
      headerPhase: 'CURRENT',
      arrived: true,
    });
  });

  it.each(['ios', 'android'] as const)(
    '7. 地下→地上直通運転（通過駅スキップ・接続駅エイリアス・地上GPS復帰）（%s）',
    async (os) => {
      const subwayLineId = 28010;
      const surfaceLineId = 22001;
      const stations = [
        createSubwayStation(
          2801006,
          '小竹向原',
          'コタケムカイハラ',
          35.74336,
          139.67956,
          subwayLineId
        ),
        createSubwayStation(
          2200802,
          '新桜台',
          'シンサクラダイ',
          35.743,
          139.669,
          subwayLineId,
          { stopCondition: StopCondition.Not }
        ),
        // 接続駅（練馬）: 同一 groupId の連続2行（進入側・退出側）を1回の停車として扱う
        createSubwayStation(
          2200803,
          '練馬',
          'ネリマ',
          35.737705,
          139.654328,
          subwayLineId,
          { groupId: 9930135 }
        ),
        createSubwayStation(
          2200106,
          '練馬',
          'ネリマ',
          35.737705,
          139.654328,
          surfaceLineId,
          {
            groupId: 9930135,
            line: {
              id: surfaceLineId,
              lineType: LineType.Normal,
              transportType: TransportType.Rail,
            },
          }
        ),
        createSubwayStation(
          2200107,
          '中村橋',
          'ナカムラバシ',
          35.73652,
          139.63732,
          surfaceLineId,
          {
            line: {
              id: surfaceLineId,
              lineType: LineType.Normal,
              transportType: TransportType.Rail,
            },
          }
        ),
      ];
      const routeStops: RouteStop[] = [
        {
          stationId: 2801006,
          stationGroupId: 2801006,
          stopsHere: true,
          cumulativeMinutes: 0,
          departureCumulativeMinutes: 0,
        },
        {
          stationId: 2200802,
          stationGroupId: 2200802,
          stopsHere: false,
          cumulativeMinutes: 1.5,
          departureCumulativeMinutes: 1.5,
        },
        {
          stationId: 2200803,
          stationGroupId: 9930135,
          stopsHere: true,
          cumulativeMinutes: 3,
          departureCumulativeMinutes: 3.5,
        },
        {
          stationId: 2200106,
          stationGroupId: 9930135,
          stopsHere: true,
          cumulativeMinutes: 3,
          departureCumulativeMinutes: 3.5,
        },
        {
          stationId: 2200107,
          stationGroupId: 2200107,
          stopsHere: true,
          cumulativeMinutes: 5.5,
          departureCumulativeMinutes: 5.5,
        },
      ];

      // 練馬発車後、地上へ出た連続高精度GPS（12点以上の安定履歴で地下モードから通常フィルタへ復帰）
      const surfaceFixes = Array.from({ length: 16 }, (_, i) => {
        const progress = (i + 1) / 16;
        return {
          atMs: 220_000 + i * 5_000,
          kind: 'fix' as const,
          fix: {
            latitude: 35.737705 + (35.73652 - 35.737705) * progress,
            longitude: 139.654328 + (139.63732 - 139.654328) * progress,
            accuracy: 20,
            speed: i < 14 ? 14 : 0,
          },
        };
      });

      const result = await replaySubwayGolden(
        {
          lineId: subwayLineId,
          lineName: '副都心線・西武線直通',
          direction: 'INBOUND',
          stations,
          routeStops,
          originId: 2801006,
          boundId: 2200107,
          os,
          events: [
            // 地下の粗い測位（1500m）で地下モード入り
            {
              atMs: 500,
              kind: 'fix',
              fix: { latitude: 35.74336, longitude: 139.67956, accuracy: 1600 },
            },
            // 小竹向原発 → 通過駅「新桜台」を飛ばして接続駅「練馬」へ IMU 到着（ETA 180s）
            { atMs: 1_000, kind: 'phase', phase: 'running' },
            { atMs: 182_000, kind: 'phase', phase: 'stop' },
            // 練馬発（直通地上区間へ）
            { atMs: 212_000, kind: 'phase', phase: 'running' },
            ...surfaceFixes,
            { atMs: 310_000, kind: 'wait' },
          ],
        },
        routeBridge,
        sensorBridge
      );

      // 通過駅「新桜台」は一度も現在駅・表示駅にならない
      expect(
        result.frames.some(
          (f) => f.stationName === '新桜台' || f.displayStationName === '新桜台'
        )
      ).toBe(false);

      // 練馬へのIMU到着後、地上GPS復帰により中村橋へGPS到着する
      const arrivedStations = result.frames
        .filter((f) => f.arrived && f.cause !== 'initial')
        .map((f) => f.stationName);
      expect(arrivedStations[0]).toBe('練馬');
      expect(arrivedStations.at(-1)).toBe('中村橋');
      expect(result.frames.at(-1)).toMatchObject({
        stationName: '中村橋',
        headerPhase: 'CURRENT',
        displayStationName: '中村橋',
        headerTextValid: true,
        arrived: true,
      });
    }
  );

  it('8. 実センサー波形（10Hz DeviceMotion + 磁気抑制 + 気圧）フルパイプライン・ゴールデン', async () => {
    const { lineId, stations, routeStops } = buildOedoLine();
    // 練馬→豊島園（ETA 78.314s）を実センサー波形のみで走行:
    // 2s で発車加速、85s で停車静止（走行中は磁場変動で誤停車を抑制、停車後に磁場・気圧とも安定）
    const leg1SensorEvents = buildSubwayLegSensorEvents({
      startMs: 0,
      departAtSec: 2,
      stopAtSec: 85,
      endAtSec: 102,
      withMagneticField: true,
      withBarometer: true,
    });

    const result = await replaySubwayGolden(
      {
        lineId,
        lineName: '都営大江戸線',
        direction: 'INBOUND',
        stations,
        routeStops,
        originId: 9930135,
        boundId: 9930138,
        imuMode: 'sensor',
        magneticGuidance: true,
        barometerObservation: true,
        events: leg1SensorEvents,
      },
      routeBridge,
      sensorBridge
    );

    // 実センサーから 発車(NEXT) → ETA接近(ARRIVING) → 停車確定(CURRENT 豊島園) まで一気通貫で遷移する
    const phases = result.frames.map((f) => ({
      station: f.stationName,
      header: `${f.headerPhase}:${f.displayStationName}`,
      arrived: f.arrived,
      approaching: f.approaching,
      headerTextValid: f.headerTextValid,
    }));

    expect(phases[0]).toEqual({
      station: '練馬',
      header: 'CURRENT:練馬',
      arrived: true,
      approaching: false,
      headerTextValid: true,
    });
    expect(phases).toContainEqual({
      station: '練馬',
      header: 'NEXT:豊島園',
      arrived: false,
      approaching: false,
      headerTextValid: true,
    });
    expect(phases).toContainEqual({
      station: '練馬',
      header: 'ARRIVING:豊島園',
      arrived: false,
      approaching: true,
      headerTextValid: true,
    });
    expect(phases.at(-1)).toEqual({
      station: '豊島園',
      header: 'CURRENT:豊島園',
      arrived: true,
      approaching: false,
      headerTextValid: true,
    });

    // 発車・停車が走行中の誤検出なく実発着時刻付近で確定していること
    const departureFrame = result.frames.find((f) => !f.arrived);
    const arrivalFrame = result.frames.find(
      (f) => f.stationId === 9930136 && f.arrived
    );
    expect(departureFrame?.atMs).toBeGreaterThanOrEqual(2_000);
    expect(departureFrame?.atMs).toBeLessThanOrEqual(5_500);
    expect(arrivalFrame?.atMs).toBeGreaterThanOrEqual(85_000);
    expect(arrivalFrame?.atMs).toBeLessThanOrEqual(96_000);

    // 磁気併用と気圧観測の証跡が IMU 判定診断へ記録されていること
    const appliedDecision = result.decisions.find(
      (d) => d.outcome === 'arrival-applied'
    );
    expect(appliedDecision).toMatchObject({
      originId: 9930135,
      targetId: 9930136,
      source: 'sensor',
      magneticGuidance: true,
      barometer: expect.objectContaining({
        status: expect.stringMatching(/^(STABLE|VARIABLE)$/),
      }),
    });
  });
});
