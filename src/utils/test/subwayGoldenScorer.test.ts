import {
  type SubwayGoldenFrame,
  type SubwayGroundTruthStop,
  scoreSubwayRide,
} from './subwayGoldenScorer';

const makeFrame = (
  overrides: Partial<SubwayGoldenFrame> & Pick<SubwayGoldenFrame, 'atMs'>
): SubwayGoldenFrame => ({
  cause: 'phase',
  stationId: 1,
  stationName: '駅1',
  headerPhase: 'CURRENT',
  displayStationId: overrides.stationId ?? 1,
  displayStationName: overrides.stationName ?? '駅1',
  headerTextValid: true,
  arrived: true,
  approaching: false,
  imuTargetId: null,
  ambiguousStop: false,
  holdingProgress: false,
  ...overrides,
});

describe('scoreSubwayRide', () => {
  const stop: SubwayGroundTruthStop = {
    stationId: 2,
    arrivalMs: 100_000,
    departureMs: 120_000,
  };

  it('許容誤差（±3000ms）の境界を含めて合格とし、1msでも外れると不合格にする', () => {
    const evaluate = (arrivalMs: number, departureMs: number) =>
      scoreSubwayRide(
        [
          makeFrame({ atMs: 0, cause: 'initial', stationId: 1 }),
          makeFrame({
            atMs: 5_000,
            stationId: 1,
            arrived: false,
            headerPhase: 'NEXT',
            displayStationId: 2,
          }),
          makeFrame({
            atMs: arrivalMs,
            stationId: 2,
            arrived: true,
            headerPhase: 'CURRENT',
            displayStationId: 2,
          }),
          makeFrame({
            atMs: departureMs,
            stationId: 2,
            arrived: false,
            headerPhase: 'NEXT',
            displayStationId: 3,
          }),
        ],
        [stop]
      )[0].results[0];

    for (const a of [97_000, 103_000]) {
      for (const d of [117_000, 123_000]) {
        expect(evaluate(a, d).pass).toBe(true);
      }
    }
    for (const [a, d] of [
      [96_999, 120_000],
      [103_001, 120_000],
      [100_000, 116_999],
      [100_000, 123_001],
    ]) {
      expect(evaluate(a, d).pass).toBe(false);
    }
  });

  it('停車中に別駅の誤到着が混入した場合は、元に戻っても不合格にする', () => {
    const scored = scoreSubwayRide(
      [
        makeFrame({ atMs: 0, cause: 'initial', stationId: 1 }),
        makeFrame({
          atMs: 5_000,
          stationId: 1,
          arrived: false,
          headerPhase: 'NEXT',
          displayStationId: 2,
        }),
        makeFrame({ atMs: 100_000, stationId: 2, arrived: true }),
        makeFrame({ atMs: 108_000, stationId: 3, arrived: true }),
        makeFrame({ atMs: 109_000, stationId: 2, arrived: true }),
        makeFrame({
          atMs: 120_000,
          stationId: 2,
          arrived: false,
          headerPhase: 'NEXT',
          displayStationId: 3,
        }),
      ],
      [stop]
    );
    expect(scored[0].allPassed).toBe(false);
    expect(scored[0].results[0].wrongStationsDuringDwell).toEqual([3]);
  });

  it('手動補正を自動到着として採点せず、補正前後を別区間として評価する', () => {
    const scored = scoreSubwayRide(
      [
        makeFrame({ atMs: 0, cause: 'initial', stationId: 1 }),
        makeFrame({
          atMs: 100_000,
          cause: 'correction',
          stationId: 2,
          arrived: true,
        }),
        makeFrame({
          atMs: 120_000,
          cause: 'phase',
          stationId: 2,
          arrived: false,
          headerPhase: 'NEXT',
          displayStationId: 3,
        }),
      ],
      [stop]
    );
    expect(scored).toHaveLength(2);
    expect(scored[1].results[0].pass).toBe(false);
    expect(scored[1].results[0].arrivalOffsetMs).toBeNull();
  });

  it('停車中にCURRENTヘッダーが表示されない場合は不合格にする', () => {
    const scored = scoreSubwayRide(
      [
        makeFrame({ atMs: 0, cause: 'initial', stationId: 1 }),
        makeFrame({
          atMs: 100_000,
          stationId: 2,
          arrived: true,
          headerPhase: 'ARRIVING',
        }),
        makeFrame({
          atMs: 120_000,
          stationId: 2,
          arrived: false,
          headerPhase: 'NEXT',
          displayStationId: 3,
        }),
      ],
      [stop]
    );
    expect(scored[0].results[0].shownCurrentDuringDwell).toBe(false);
    expect(scored[0].results[0].pass).toBe(false);
  });
});
