import { renderHook } from '@testing-library/react-native';
import { useAtomValue } from 'jotai';
import type { Station } from '~/@types/graphql';
import {
  TOEI_OEDO_LINE_TOCHOMAE_STATION_ID_INNER,
  TOEI_OEDO_LINE_TOCHOMAE_STATION_ID_OUTER,
} from '../constants/station';
import { useIsNextLastStop } from './useIsNextLastStop';
import { useLoopLine } from './useLoopLine';
import { useNextStation } from './useNextStation';

jest.mock('jotai', () => ({
  ...jest.requireActual('jotai'),
  useAtomValue: jest.fn(),
}));
jest.mock('./useLoopLine');
jest.mock('./useNextStation');

const station = (id: number, groupId: number | null) =>
  ({ id, groupId }) as Station;
const middle = station(TOEI_OEDO_LINE_TOCHOMAE_STATION_ID_INNER, 100);
const bound = station(TOEI_OEDO_LINE_TOCHOMAE_STATION_ID_OUTER, 100);

describe('useIsNextLastStop', () => {
  beforeEach(() => {
    jest.mocked(useAtomValue).mockReturnValue(bound);
    jest.mocked(useNextStation).mockReturnValue(bound);
    (useLoopLine as jest.Mock).mockReturnValue({ isOedoLine: true });
  });

  afterEach(() => jest.clearAllMocks());

  it('記録上の次駅が終点でも表示する都庁前が途中駅なら終点としない', () => {
    expect(renderHook(() => useIsNextLastStop(middle)).result.current).toBe(
      false
    );
  });

  it('選択した終点の都庁前なら終点とする', () => {
    expect(renderHook(() => useIsNextLastStop()).result.current).toBe(true);
  });

  it('通常路線では駅IDが違っても駅グループで照合する', () => {
    (useLoopLine as jest.Mock).mockReturnValue({});
    expect(
      renderHook(() => useIsNextLastStop(station(2, 100))).result.current
    ).toBe(true);
  });

  it('環状線では終点としない', () => {
    (useLoopLine as jest.Mock).mockReturnValue({ isLoopLine: true });
    expect(renderHook(() => useIsNextLastStop()).result.current).toBe(false);
  });

  it('次駅と行き先が両方未設定でも終点としない', () => {
    jest.mocked(useNextStation).mockReturnValue(undefined);
    jest.mocked(useAtomValue).mockReturnValue(undefined);
    expect(renderHook(() => useIsNextLastStop()).result.current).toBe(false);
  });
});
