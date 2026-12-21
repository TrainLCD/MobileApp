import type * as Location from 'expo-location';
import { MAX_PERMIT_ACCURACY } from '~/constants/location';
import { store } from '~/store';
import { shadowRecordingActiveAtom } from '~/store/atoms/imuShadow';
import {
  setLocation,
  setLocationAccuracyOutlier,
  setRawLocation,
} from '~/store/atoms/location';
import { servicePatternDetectionEnabledAtom } from '~/store/atoms/servicePatternMismatch';
import {
  getMsSinceLastTrackedLocation,
  getTrackedLocationAgeMs,
  handleTrackingLocation,
  isNewTrackingLocation,
  resetTrackingLocationDedup,
  setOneShotLocation,
} from './handleTrackingLocation';
import {
  getLocationInputDisplacementHistory,
  getLocationPipelineCounts,
  resetLocationPipelineStats,
} from './locationPipelineStats';

jest.mock('~/store/atoms/location', () => ({
  setLocation: jest.fn(),
  setRawLocation: jest.fn(),
  setLocationAccuracyOutlier: jest.fn(),
}));

let mockIsDevApp = false;
jest.mock('./isDevApp', () => ({
  get isDevApp() {
    return mockIsDevApp;
  },
}));

const mockSetLocation = setLocation as jest.Mock;
const mockSetRawLocation = setRawLocation as jest.Mock;
const mockSetLocationAccuracyOutlier = setLocationAccuracyOutlier as jest.Mock;

const makeLocationAt = (
  latitude: number,
  longitude: number,
  accuracy: number | null,
  timestamp = 1000
): Location.LocationObject => ({
  coords: {
    latitude,
    longitude,
    accuracy,
    altitude: 0,
    mslAltitude: null,
    altitudeAccuracy: 0,
    heading: 0,
    speed: 0,
  },
  timestamp,
});

const makeLocation = (
  accuracy: number | null,
  timestamp = 1000
): Location.LocationObject => makeLocationAt(35.0, 139.0, accuracy, timestamp);

describe('handleTrackingLocation', () => {
  it('補完測位の重複判定は継続測位で進んだ最新時刻を参照する', () => {
    handleTrackingLocation(makeLocation(30, 1000));
    expect(isNewTrackingLocation(1000)).toBe(false);
    expect(isNewTrackingLocation(999)).toBe(false);
    expect(isNewTrackingLocation(1001)).toBe(true);
    handleTrackingLocation(makeLocation(30, 2000));
    expect(isNewTrackingLocation(1500)).toBe(false);
    expect(isNewTrackingLocation(2001)).toBe(true);
  });

  it('時計の巻き戻し時は共通入口と同じく過去の重複基準を無効にする', () => {
    jest.spyOn(Date, 'now').mockReturnValue(100_000);
    handleTrackingLocation(makeLocation(30, 100_000));
    jest.spyOn(Date, 'now').mockReturnValue(80_000);
    expect(isNewTrackingLocation(80_000)).toBe(true);
    handleTrackingLocation(makeLocation(30, 80_000));
    expect(mockSetLocation).toHaveBeenLastCalledWith({
      ...makeLocation(30, 80_000),
      locationTimestampMs: 80_000,
    });
    expect(isNewTrackingLocation(80_000)).toBe(false);
  });

  beforeEach(() => {
    jest.clearAllMocks();
    jest.restoreAllMocks();
    mockIsDevApp = false;
    resetTrackingLocationDedup();
  });

  it('精度がMAX_PERMIT_ACCURACY以下ならsetLocationに渡す（外れ値フラグの解除はsetLocationに委譲）', () => {
    const loc = makeLocation(MAX_PERMIT_ACCURACY);
    handleTrackingLocation(loc);

    expect(mockSetLocation).toHaveBeenCalledWith({
      ...loc,
      locationTimestampMs: Math.trunc(loc.timestamp),
    });
    // 解除はsetLocation側に集約したため、本関数からは外れ値フラグを操作しない
    expect(mockSetLocationAccuracyOutlier).not.toHaveBeenCalled();
  });

  it('精度がMAX_PERMIT_ACCURACYを超える測位はsetLocationに渡さず外れ値フラグを立てる', () => {
    const loc = makeLocation(MAX_PERMIT_ACCURACY + 1);
    handleTrackingLocation(loc);

    expect(mockSetLocation).not.toHaveBeenCalled();
    expect(mockSetLocationAccuracyOutlier).toHaveBeenCalledWith(true);
  });

  it('精度がnullの測位はフィルタせずsetLocationに渡す', () => {
    const loc = makeLocation(null);
    handleTrackingLocation(loc);

    expect(mockSetLocation).toHaveBeenCalledWith({
      ...loc,
      locationTimestampMs: Math.trunc(loc.timestamp),
    });
  });

  it('isDevApp時はフィルタで棄却される測位も生の値として記録する', () => {
    mockIsDevApp = true;
    const loc = makeLocation(MAX_PERMIT_ACCURACY + 500);
    handleTrackingLocation(loc);

    // 生の値は記録するが、フィルタにより通常の位置情報としては採用しない
    expect(mockSetRawLocation).toHaveBeenCalledWith(loc);
    expect(mockSetLocation).not.toHaveBeenCalled();
  });

  it('本番ビルド（isDevApp=false）では生の値を記録しない', () => {
    mockIsDevApp = false;
    const loc = makeLocation(30);
    handleTrackingLocation(loc);

    expect(mockSetRawLocation).not.toHaveBeenCalled();
    expect(mockSetLocation).toHaveBeenCalledWith({
      ...loc,
      locationTimestampMs: Math.trunc(loc.timestamp),
    });
  });

  it.each([servicePatternDetectionEnabledAtom, shadowRecordingActiveAtom])(
    '本番で系統検知またはIMU記録中は生の測位を更新する',
    (enabledAtom) => {
      store.set(enabledAtom, true);
      try {
        const loc = makeLocation(MAX_PERMIT_ACCURACY + 500);
        handleTrackingLocation(loc);
        expect(mockSetRawLocation).toHaveBeenCalledWith(loc);
      } finally {
        store.set(enabledAtom, false);
      }
    }
  );

  describe('重複・順序逆転した測位の破棄（Android 16の2系統配信対策）', () => {
    it('同一タイムスタンプの測位は2回目以降を破棄する', () => {
      const loc = makeLocation(30, 1000);
      handleTrackingLocation(loc);
      handleTrackingLocation({ ...loc });

      expect(mockSetLocation).toHaveBeenCalledTimes(1);
    });

    it('処理済みより古いタイムスタンプの測位（遅延バッチ再配信）は破棄する', () => {
      handleTrackingLocation(makeLocation(30, 5000));
      handleTrackingLocation(makeLocation(30, 3000));

      expect(mockSetLocation).toHaveBeenCalledTimes(1);
      expect(mockSetLocation).toHaveBeenCalledWith(
        expect.objectContaining({ timestamp: 5000 })
      );
    });

    it('新しいタイムスタンプの測位は通常どおり処理する', () => {
      handleTrackingLocation(makeLocation(30, 1000));
      handleTrackingLocation(makeLocation(30, 2000));

      expect(mockSetLocation).toHaveBeenCalledTimes(2);
    });

    it('破棄した測位は生の値としても記録しない（DevOverlayにも重複を流さない）', () => {
      mockIsDevApp = true;
      const loc = makeLocation(30, 1000);
      handleTrackingLocation(loc);
      handleTrackingLocation({ ...loc });

      expect(mockSetRawLocation).toHaveBeenCalledTimes(1);
    });

    it('システム時計が巻き戻された場合はガードをリセットして測位を受理する', () => {
      // 処理済みタイムスタンプが現在時刻より大きく未来 = 時計巻き戻り発生とみなす
      const futureTs = Date.now() + 60_000;
      handleTrackingLocation(makeLocation(30, futureTs));
      // 巻き戻り後の測位（現在時刻ベース）は futureTs より古いが、凍結せず受理される
      handleTrackingLocation(makeLocation(30, Date.now()));

      expect(mockSetLocation).toHaveBeenCalledTimes(2);
    });
  });

  // 配信からの経過時間は測位そのものの古さとは分けて記録する。
  // 受信後の経過時間は端末時計の変更に影響されないmonotonicNowで測る。
  describe('ワンショット測位の時刻判定', () => {
    it('古い応答・同時刻を継続測位の後に反映しない', () => {
      handleTrackingLocation(makeLocation(30, 5000));
      mockSetLocation.mockClear();
      setOneShotLocation(makeLocation(30, 4000));
      setOneShotLocation(makeLocation(30, 5000));
      expect(mockSetLocation).not.toHaveBeenCalled();
      setOneShotLocation(makeLocation(30, 6000));
      expect(mockSetLocation).toHaveBeenCalledWith(makeLocation(30, 6000));
      expect(isNewTrackingLocation(6000)).toBe(false);
      mockSetLocation.mockClear();
      handleTrackingLocation(makeLocation(30, 5500));
      handleTrackingLocation(makeLocation(30, 6000));
      expect(mockSetLocation).not.toHaveBeenCalled();
      handleTrackingLocation(makeLocation(30, 6001));
      expect(mockSetLocation).toHaveBeenCalledWith({
        ...makeLocation(30, 6001),
        locationTimestampMs: 6001,
      });
    });

    it('最大許容精度フィルタや継続測位の配信記録を適用しない', () => {
      const location = makeLocation(MAX_PERMIT_ACCURACY + 1, 5000);
      setOneShotLocation(location);
      expect(mockSetLocation).toHaveBeenCalledWith(location);
      expect(getMsSinceLastTrackedLocation()).toBeNull();
      expect(getTrackedLocationAgeMs()).toBeNull();
      expect(mockSetRawLocation).not.toHaveBeenCalled();
      expect(mockSetLocationAccuracyOutlier).not.toHaveBeenCalled();
    });

    it('新旧どちらのワンショット応答でも補完測位の時計を進めない', () => {
      jest.useFakeTimers();
      try {
        jest.setSystemTime(100_000);
        handleTrackingLocation(makeLocation(30, 66_000));
        jest.advanceTimersByTime(5000);
        setOneShotLocation(makeLocation(30, 105_000));
        setOneShotLocation(makeLocation(30, 60_000));
        expect(getMsSinceLastTrackedLocation()).toBe(5000);
        expect(getTrackedLocationAgeMs()).toBe(39_000);
      } finally {
        jest.useRealTimers();
      }
    });

    it('時計の巻き戻り後は新しい時刻基準で受理する', () => {
      jest.spyOn(Date, 'now').mockReturnValue(100_000);
      setOneShotLocation(makeLocation(30, 100_000));
      jest.spyOn(Date, 'now').mockReturnValue(80_000);
      setOneShotLocation(makeLocation(30, 80_000));
      expect(mockSetLocation).toHaveBeenLastCalledWith(
        makeLocation(30, 80_000)
      );
      expect(isNewTrackingLocation(80_000)).toBe(false);
      expect(getMsSinceLastTrackedLocation()).toBeNull();
    });

    it.each([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])(
      '非有限の時刻%sで基準を壊さない',
      (timestamp) => {
        setOneShotLocation(makeLocation(30, 5000));
        mockSetLocation.mockClear();
        setOneShotLocation(makeLocation(30, timestamp));
        handleTrackingLocation(makeLocation(30, timestamp));
        expect(isNewTrackingLocation(timestamp)).toBe(false);
        expect(mockSetLocation).not.toHaveBeenCalled();
        expect(isNewTrackingLocation(5000)).toBe(false);
        setOneShotLocation(makeLocation(30, 6000));
        expect(mockSetLocation).toHaveBeenCalledWith(makeLocation(30, 6000));
      }
    );
  });

  describe('配信時刻の記録', () => {
    beforeEach(() => {
      jest.useFakeTimers();
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    it('処理していない状態ではnullを返す', () => {
      expect(getMsSinceLastTrackedLocation()).toBeNull();
    });

    it('測位を処理してからの経過時間を返す', () => {
      // 測位側のtimestampが古くても、届いたのは「今」なので途絶ではない
      handleTrackingLocation(makeLocation(30, Date.now() - 60_000));

      jest.advanceTimersByTime(5_000);

      expect(getMsSinceLastTrackedLocation()).toBe(5_000);
    });

    it('精度フィルタで棄却した測位も配信としては記録する', () => {
      // 棄却されたのは座標であって配信は届いている。ここで記録しないと、
      // 精度の悪い区間で補完測位が無条件に走り続ける。
      handleTrackingLocation(makeLocation(MAX_PERMIT_ACCURACY + 1, Date.now()));

      jest.advanceTimersByTime(3_000);

      expect(mockSetLocation).not.toHaveBeenCalled();
      expect(getMsSinceLastTrackedLocation()).toBe(3_000);
    });

    it('重複として破棄した測位では記録を更新しない', () => {
      handleTrackingLocation(makeLocation(30, 1000));

      jest.advanceTimersByTime(5_000);
      handleTrackingLocation(makeLocation(30, 1000));

      expect(getMsSinceLastTrackedLocation()).toBe(5_000);
    });
  });
  describe('補完測位用の測位時刻', () => {
    beforeEach(() => {
      jest.useFakeTimers();
      jest.setSystemTime(1_700_000_000_000);
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    it('未配信とリセット後はnullを返す', () => {
      expect(getTrackedLocationAgeMs()).toBeNull();
      handleTrackingLocation(makeLocation(30, Date.now()));
      resetTrackingLocationDedup();
      expect(getTrackedLocationAgeMs()).toBeNull();
    });

    it('34秒古い測位を今受信しても古さをリセットしない', () => {
      handleTrackingLocation(makeLocation(30, Date.now() - 34_000));
      expect(getMsSinceLastTrackedLocation()).toBe(0);
      expect(getTrackedLocationAgeMs()).toBe(34_000);
      jest.advanceTimersByTime(5_000);
      expect(getTrackedLocationAgeMs()).toBe(39_000);
    });

    it('受信後に端末時計が変わっても単調時計で古さを測る', () => {
      handleTrackingLocation(makeLocation(30, Date.now() - 2_000));
      jest.setSystemTime(Date.now() - 60_000);
      jest.advanceTimersByTime(3_000);
      expect(getTrackedLocationAgeMs()).toBe(5_000);
    });

    it('新しい精度外れ値でも古さを更新し、精度だけを理由に補完を続けない', () => {
      handleTrackingLocation(makeLocation(30, Date.now() - 34_000));
      handleTrackingLocation(makeLocation(MAX_PERMIT_ACCURACY + 1, Date.now()));
      expect(getTrackedLocationAgeMs()).toBe(0);
    });

    it('重複配信で古さを巻き戻さない', () => {
      const location = makeLocation(30, Date.now() - 2_000);
      handleTrackingLocation(location);
      jest.advanceTimersByTime(5_000);
      handleTrackingLocation(location);
      expect(getTrackedLocationAgeMs()).toBe(7_000);
    });

    it('未来の時刻を受け取っても待ち時間を延長しない', () => {
      handleTrackingLocation(makeLocation(30, Date.now() + 2_000));
      expect(getTrackedLocationAgeMs()).toBe(0);
      jest.advanceTimersByTime(10_000);
      expect(getTrackedLocationAgeMs()).toBe(10_000);
    });
  });

  // 診断用の集計。判定には使わないが、判定箇所そのもので数えていないと
  // 「どの門で落ちたか」を読み違えるため、実挙動と突き合わせて固定する。
  describe('パイプラインの集計(診断用)', () => {
    beforeEach(() => {
      resetLocationPipelineStats();
    });

    it('最大許容精度で棄却した件数を数える', () => {
      handleTrackingLocation(makeLocation(MAX_PERMIT_ACCURACY + 1, 1000));

      expect(getLocationPipelineCounts()).toMatchObject({
        rejectedByAccuracy: 1,
        rejectedAsDuplicate: 0,
      });
    });

    it('重複排除で破棄した件数を数える', () => {
      // 重複排除はlastProcessedAtMsを更新する前に抜けるため、経過時間では
      // 「OSが呼んでいない」状態と区別が付かない。数えた値でしか読めない
      handleTrackingLocation(makeLocation(30, 1000));
      handleTrackingLocation(makeLocation(30, 1000));
      handleTrackingLocation(makeLocation(30, 900));

      expect(getLocationPipelineCounts().rejectedAsDuplicate).toBe(2);
    });

    it('精度フィルタで棄却した測位も飛び幅に積む', () => {
      // 地下で一番知りたいのは「棄却された生座標がどれだけ飛んでいたか」。
      // 精度フィルタのあとで記録すると、その区間が丸ごと抜ける
      handleTrackingLocation(makeLocationAt(35.0, 139.0, 30, 1000));
      handleTrackingLocation(
        makeLocationAt(35.01, 139.0, MAX_PERMIT_ACCURACY + 1, 2000)
      );

      const history = getLocationInputDisplacementHistory();
      expect(mockSetLocation).toHaveBeenCalledTimes(1);
      expect(history).toHaveLength(1);
      // 緯度0.01度 ≒ 1.1km
      expect(history[0]).toBeGreaterThan(1000);
    });

    it('重複として破棄した測位は飛び幅に積まない', () => {
      // 同じ測位の再配信を積むと、距離0が並んで「動いていない」と誤読させる
      handleTrackingLocation(makeLocationAt(35.0, 139.0, 30, 1000));
      handleTrackingLocation(makeLocationAt(35.0, 139.0, 30, 1000));

      expect(getLocationInputDisplacementHistory()).toEqual([]);
    });

    it('受理した測位はここでは数えない(setLocation側の責務)', () => {
      // acceptedはlocationAtomを書いた回数。ここで数えると二重計上になる
      handleTrackingLocation(makeLocation(30, 1000));

      expect(mockSetLocation).toHaveBeenCalledTimes(1);
      expect(getLocationPipelineCounts().accepted).toBe(0);
    });
  });
});
