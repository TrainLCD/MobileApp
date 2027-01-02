import { requireOptionalNativeModule } from 'expo';
import type * as Location from 'expo-location';
import { Platform } from 'react-native';
import { store } from '~/store';
import { locationAtom, resetLocationState } from '~/store/atoms/location';
import stationState from '~/store/atoms/station';
import { handleLocationTaskBatch } from './handleLocationTaskBatch';
import {
  handleTrackingLocation,
  resetTrackingLocationDedup,
} from './handleTrackingLocation';
import {
  getLocationDeliveryDiagnostics,
  resetLocationDeliveryDiagnostics,
} from './locationDeliveryDiagnostics';
import { getLocationPipelineCounts } from './locationPipelineStats';

jest.mock('expo', () => ({
  ...jest.requireActual('expo'),
  requireOptionalNativeModule: jest.fn(),
}));
jest.mock('~/lib/remoteConfig', () => ({
  getMaxPermitAccuracy: () => 3000,
  isEtaAssistEnabled: () => false,
}));
const fix = (
  timestamp: number,
  accuracy = 20,
  latitude = 35
): Location.LocationObject => ({
  timestamp,
  coords: {
    latitude,
    longitude: 139,
    accuracy,
    speed: -1,
    altitude: null,
    mslAltitude: null,
    altitudeAccuracy: null,
    heading: null,
  },
});
const originalOS = Platform.OS;
beforeEach(() => {
  Platform.OS = 'ios';
  resetLocationState();
  resetTrackingLocationDedup();
  resetLocationDeliveryDiagnostics();
  store.set(stationState, (prev) => ({ ...prev, station: null, stations: [] }));
});
afterEach(() => {
  Platform.OS = originalOS;
});

it('preserves the batch tail policy and records excluded samples separately from filter rejections', () => {
  handleLocationTaskBatch([fix(1000), fix(2000)]);
  expect(store.get(locationAtom)?.timestamp).toBe(2000);
  expect(store.get(locationAtom)?.locationTimestampMs).toBe(2000);
  expect(getLocationDeliveryDiagnostics().recent.map((r) => r.outcome)).toEqual(
    ['not-selected', 'accepted']
  );
  expect(getLocationPipelineCounts()).toMatchObject({
    accepted: 1,
    rejectedAsDuplicate: 0,
  });
});

it('records actual duplicate, accuracy and speed outcomes without changing the accepted position', () => {
  handleLocationTaskBatch([fix(1000)]);
  handleLocationTaskBatch([fix(1000)]);
  handleLocationTaskBatch([fix(2000, 4000)]);
  handleLocationTaskBatch([fix(3000, 20, 36)]);
  expect(getLocationDeliveryDiagnostics().recent.map((r) => r.outcome)).toEqual(
    ['accepted', 'rejectedAsDuplicate', 'rejectedByAccuracy', 'rejectedBySpeed']
  );
  expect(store.get(locationAtom)?.timestamp).toBe(1000);
  expect(getLocationPipelineCounts()).toMatchObject({
    accepted: 1,
    rejectedAsDuplicate: 1,
    rejectedByAccuracy: 1,
    rejectedBySpeed: 1,
  });
});

it('records the foreground heartbeat separately and accepts old binaries without metadata', () => {
  handleTrackingLocation(fix(1000, 3000), 'foreground-heartbeat');
  expect(getLocationDeliveryDiagnostics().recent[0]).toMatchObject({
    source: 'foreground-heartbeat',
    accuracy: 3000,
    maxPermitAccuracy: 3000,
    native: null,
    outcome: 'accepted',
  });
});

it('an empty task batch neither changes position nor invents a receipt', () => {
  handleLocationTaskBatch([]);
  expect(getLocationDeliveryDiagnostics().received).toBe(0);
  expect(store.get(locationAtom)).toBeNull();
});

it('does not carry native diagnostic transport metadata into application state', () => {
  const location = { ...fix(1000), trainLCDDiagnostic: { sampleId: '1' } };
  handleLocationTaskBatch([location]);
  expect(store.get(locationAtom)).not.toHaveProperty('trainLCDDiagnostic');
  expect(location.trainLCDDiagnostic).toEqual({ sampleId: '1' });
});

it('走行位置を速度外れ値として棄却した後、次に採用した位置で先行配信を終了する', async () => {
  const acceptTrainLCDMovingFix = jest.fn().mockResolvedValue(undefined);
  jest
    .mocked(requireOptionalNativeModule)
    .mockReturnValue({ acceptTrainLCDMovingFix });
  const candidate = (timestamp: number, latitude: number) => ({
    ...fix(timestamp, 36, latitude),
    trainLCDDiagnostic: { movingFixToken: 'recovery-1' },
  });
  handleLocationTaskBatch([fix(1000, 234)]);
  await handleLocationTaskBatch([candidate(9000, 36)]);
  expect(store.get(locationAtom)?.timestamp).toBe(1000);
  expect(acceptTrainLCDMovingFix).not.toHaveBeenCalled();
  await handleLocationTaskBatch([candidate(9500, 35.0002)]);
  expect(store.get(locationAtom)?.timestamp).toBe(9500);
  expect(acceptTrainLCDMovingFix.mock.calls).toEqual([['recovery-1']]);
  expect(getLocationDeliveryDiagnostics().recent.map((r) => r.outcome)).toEqual(
    ['accepted', 'rejectedBySpeed', 'accepted']
  );
});

it('走行位置を先に受け取っても通常バッチ末尾の停車位置を採用する', async () => {
  const acceptTrainLCDMovingFix = jest.fn().mockResolvedValue(undefined);
  jest
    .mocked(requireOptionalNativeModule)
    .mockReturnValue({ acceptTrainLCDMovingFix });
  const moving = fix(9000, 36, 35.0003);
  moving.coords.speed = 15;
  const preview = {
    ...moving,
    trainLCDDiagnostic: { movingFixToken: 'recovery-2' },
  };
  const stopped = fix(11000, 20, 35.0004);
  stopped.coords.speed = 0;
  handleLocationTaskBatch([fix(1000, 234)]);
  await handleLocationTaskBatch([preview]);
  await handleLocationTaskBatch([preview, stopped]);
  expect(store.get(locationAtom)?.timestamp).toBe(stopped.timestamp);
  expect(acceptTrainLCDMovingFix.mock.calls).toEqual([['recovery-2']]);
});

describe('Android の複数件配信', () => {
  beforeEach(() => {
    Platform.OS = 'android';
    jest.spyOn(Date, 'now').mockReturnValue(20000);
  });
  afterEach(() => jest.restoreAllMocks());

  it.each([3000, null])(
    '最新点の測位時刻が端末時計より1ms先でも、精度上限を超えなければ優先する（精度 %p）',
    (accuracy) => {
      const latest = fix(20001);
      latest.coords.accuracy = accuracy;
      handleLocationTaskBatch([latest, fix(19000)]);
      expect(store.get(locationAtom)?.timestamp).toBe(20001);
      expect(
        getLocationDeliveryDiagnostics().recent.map((r) => r.outcome)
      ).toEqual(['accepted', 'not-selected']);
    }
  );

  it('同時刻の精度上限ちょうどの点を選び、処理済みの watch を欠測扱いしない', () => {
    handleTrackingLocation(fix(10000), 'watch');
    handleLocationTaskBatch([fix(10000), fix(20000, 3000), fix(20000, 3001)]);
    expect(store.get(locationAtom)?.timestamp).toBe(20000);
    expect(store.get(locationAtom)?.skippedFix).toBeUndefined();
    expect(
      getLocationDeliveryDiagnostics().recent.map((r) => r.outcome)
    ).toEqual(['accepted', 'not-selected', 'accepted', 'not-selected']);
  });

  it.each([fix(9999), fix(10001, 3001)])(
    '古い点や上限超過の点で代替せず最新点の棄却を記録する（%j）',
    (other) => {
      handleLocationTaskBatch([other, fix(20000, 3001)]);
      expect(store.get(locationAtom)).toBeNull();
      expect(
        getLocationDeliveryDiagnostics().recent.map((r) => r.outcome)
      ).toEqual(['not-selected', 'rejectedByAccuracy']);
    }
  );

  it('時刻が欠けた末尾を除外し、精度不明の点は共通入口で判定する', () => {
    const sample = fix(20000);
    sample.coords.accuracy = null;
    handleLocationTaskBatch([sample, fix(Number.NaN)]);
    expect(store.get(locationAtom)?.timestamp).toBe(20000);
  });
});
