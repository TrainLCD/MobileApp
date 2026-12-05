import { render } from '@testing-library/react-native';
import { useAtomValue } from 'jotai';
import type React from 'react';
import { Text } from 'react-native';
import { setI18nConfig } from '~/translation';
import { createStation } from '~/utils/test/factories';
import { TOEI_OEDO_LINE_ID } from '../constants/line';
import {
  TOEI_OEDO_LINE_RYOGOKU_STATION_ID,
  TOEI_OEDO_LINE_TOCHOMAE_STATION_ID_OUTER,
  TOEI_OEDO_LINE_TSUKIJISHIJO_STATION_ID,
} from '../constants/station';
import {
  selectedBoundAtom,
  selectedDirectionAtom,
  stationsAtom,
} from '../store/atoms/station';
import { useBounds } from './useBounds';
import { useBoundText } from './useBoundText';
import { useCurrentLine } from './useCurrentLine';
import { useCurrentStation } from './useCurrentStation';
import { useLoopLine } from './useLoopLine';

beforeAll(setI18nConfig);

jest.mock('jotai', () => ({
  __esModule: true,
  ...jest.requireActual('jotai'),
  useAtomValue: jest.fn(),
}));

jest.mock('./useBounds', () => ({
  __esModule: true,
  useBounds: jest.fn(),
}));

jest.mock('./useCurrentLine', () => ({
  __esModule: true,
  useCurrentLine: jest.fn(),
}));

jest.mock('./useCurrentStation', () => ({
  __esModule: true,
  useCurrentStation: jest.fn(),
}));

jest.mock('./useLoopLine', () => ({
  __esModule: true,
  useLoopLine: jest.fn(),
}));

const TestComponent: React.FC<{
  excludePrefixAndSuffix?: boolean;
  jr315?: boolean;
}> = ({ excludePrefixAndSuffix, jr315 }) => {
  const boundText = useBoundText(excludePrefixAndSuffix, jr315);
  return <Text testID="boundText">{JSON.stringify(boundText)}</Text>;
};

describe('useBoundText', () => {
  const mockUseAtomValue = useAtomValue as jest.MockedFunction<
    typeof useAtomValue
  >;
  const mockUseBounds = useBounds as jest.MockedFunction<typeof useBounds>;
  const mockUseCurrentLine = useCurrentLine as jest.MockedFunction<
    typeof useCurrentLine
  >;
  const mockUseCurrentStation = useCurrentStation as jest.MockedFunction<
    typeof useCurrentStation
  >;
  const mockUseLoopLine = useLoopLine as jest.MockedFunction<
    typeof useLoopLine
  >;

  // useBoundText が useAtomValue で読むフィールドatomを、atomの同一性で出し分ける
  const setAtomValues = ({
    selectedBound,
    selectedDirection,
    stations,
  }: {
    selectedBound: ReturnType<typeof createStation> | null;
    selectedDirection: 'INBOUND' | 'OUTBOUND';
    stations: ReturnType<typeof createStation>[];
  }) => {
    mockUseAtomValue.mockImplementation((atom: unknown) => {
      if (atom === selectedBoundAtom) return selectedBound;
      if (atom === selectedDirectionAtom) return selectedDirection;
      if (atom === stationsAtom) return stations;
      return undefined;
    });
  };

  const shibuya = createStation(1, {
    groupId: 1,
    name: '渋谷',
    nameRoman: 'Shibuya',
    nameChinese: '涩谷',
    nameKorean: '시부야',
    nameKatakana: '渋谷',
  });
  const shinjuku = createStation(2, {
    groupId: 2,
    name: '新宿',
    nameRoman: 'Shinjuku',
    nameChinese: '新宿',
    nameKorean: '신주쿠',
    nameKatakana: '新宿',
  });

  beforeEach(() => {
    mockUseLoopLine.mockReturnValue({
      isLoopLine: false,
      isYamanoteLine: false,
      isOsakaLoopLine: false,
      isMeijoLine: false,
      isOedoLine: false,
      isDisneyResortLine: false,
      isPartiallyLoopLine: false,
      inboundStationsForLoopLine: [],
      outboundStationsForLoopLine: [],
    });
    mockUseCurrentLine.mockReturnValue(null);
    mockUseCurrentStation.mockReturnValue(undefined);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  it('selectedBoundがnullの場合、TrainLCDを返す', () => {
    setAtomValues({
      selectedBound: null,
      selectedDirection: 'INBOUND',
      stations: [],
    });
    mockUseBounds.mockReturnValue({
      boundCandidates: [],
      directionalStops: [],
      bounds: [[], []],
    });

    const { getByTestId } = render(<TestComponent />);
    const result = JSON.parse(getByTestId('boundText').props.children);

    expect(result.JA).toBe('TrainLCD');
    expect(result.EN).toBe('TrainLCD');
    expect(result.ZH).toBe('TrainLCD');
    expect(result.KO).toBe('TrainLCD');
    expect(result.KANA).toBe('TrainLCD');
  });

  it.each([false, true])(
    '315系=%sの漢字・かなの行先名と接尾辞を返す',
    (jr315) => {
      const tajimi = createStation(100, {
        name: '多治見',
        nameKatakana: 'タジミ',
        nameRoman: 'Tajimi',
      });
      setAtomValues({
        selectedBound: tajimi,
        selectedDirection: 'INBOUND',
        stations: [tajimi],
      });
      mockUseBounds.mockReturnValue({
        boundCandidates: [],
        directionalStops: [tajimi],
        bounds: [[tajimi], []],
      });
      const { getByTestId } = render(<TestComponent jr315={jr315} />);
      const result = JSON.parse(getByTestId('boundText').props.children);
      expect(result.JA).toBe(jr315 ? '多治見 行' : '多治見 ゆき');
      expect(result.KANA).toBe(jr315 ? 'たじみ ゆき' : '多治見 ゆき');
      expect(result.EN).toBe('for Tajimi');
    }
  );

  it('通常路線で行先テキストを返す（接尾辞あり）', () => {
    setAtomValues({
      selectedBound: shibuya,
      selectedDirection: 'INBOUND',
      stations: [shinjuku, shibuya],
    });
    mockUseBounds.mockReturnValue({
      boundCandidates: [],
      directionalStops: [shibuya],
      bounds: [[shibuya], []],
    });

    const { getByTestId } = render(<TestComponent />);
    const result = JSON.parse(getByTestId('boundText').props.children);

    expect(result.JA).toBe('渋谷 ゆき');
    expect(result.EN).toBe('for Shibuya');
    expect(result.ZH).toBe('开往 涩谷');
    expect(result.KO).toBe('시부야 행');
  });

  it('excludePrefixAndSuffix=trueの場合、接尾辞なしで返す', () => {
    setAtomValues({
      selectedBound: shibuya,
      selectedDirection: 'INBOUND',
      stations: [shinjuku, shibuya],
    });
    mockUseBounds.mockReturnValue({
      boundCandidates: [],
      directionalStops: [shibuya],
      bounds: [[shibuya], []],
    });

    const { getByTestId } = render(
      <TestComponent excludePrefixAndSuffix={true} />
    );
    const result = JSON.parse(getByTestId('boundText').props.children);

    expect(result.JA).toBe('渋谷');
    expect(result.EN).toBe('Shibuya');
    expect(result.ZH).toBe('涩谷');
    expect(result.KO).toBe('시부야');
  });

  it('環状線の場合、「方面」を使用する', () => {
    mockUseLoopLine.mockReturnValue({
      isLoopLine: true,
      isYamanoteLine: true,
      isOsakaLoopLine: false,
      isMeijoLine: false,
      isOedoLine: false,
      isDisneyResortLine: false,
      isPartiallyLoopLine: false,
      inboundStationsForLoopLine: [],
      outboundStationsForLoopLine: [],
    });
    setAtomValues({
      selectedBound: shibuya,
      selectedDirection: 'INBOUND',
      stations: [shinjuku, shibuya],
    });
    mockUseBounds.mockReturnValue({
      boundCandidates: [],
      directionalStops: [shibuya],
      bounds: [[shibuya], []],
    });

    const { getByTestId } = render(<TestComponent />);
    const result = JSON.parse(getByTestId('boundText').props.children);

    expect(result.JA).toBe('渋谷 方面');
  });

  it('複数の行先駅がある場合、・で連結する', () => {
    setAtomValues({
      selectedBound: shibuya,
      selectedDirection: 'INBOUND',
      stations: [shinjuku, shibuya],
    });
    mockUseBounds.mockReturnValue({
      boundCandidates: [],
      directionalStops: [shinjuku, shibuya],
      bounds: [[shinjuku, shibuya], []],
    });

    const { getByTestId } = render(<TestComponent />);
    const result = JSON.parse(getByTestId('boundText').props.children);

    expect(result.JA).toBe('新宿・渋谷 ゆき');
    expect(result.EN).toBe('for Shinjuku & Shibuya');
    expect(result.ZH).toBe('开往 新宿・涩谷');
    expect(result.KO).toBe('신주쿠・시부야 행');
  });

  describe('大江戸線特殊処理', () => {
    const tochomae = createStation(TOEI_OEDO_LINE_TOCHOMAE_STATION_ID_OUTER, {
      groupId: 100,
      name: '都庁前',
      nameRoman: 'Tochomae',
      nameChinese: '都厅前',
      nameKorean: '도청앞',
      nameKatakana: '都庁前',
    });
    const ryogoku = createStation(TOEI_OEDO_LINE_RYOGOKU_STATION_ID, {
      groupId: 101,
      name: '両国',
      nameRoman: 'Ryogoku',
      nameChinese: '两国',
      nameKorean: '료고쿠',
      nameKatakana: '両国',
    });
    const hikarigaoka = createStation(103, {
      groupId: 103,
      name: '光が丘',
      nameRoman: 'Hikarigaoka',
      nameChinese: '光丘',
      nameKorean: '히카리가오카',
      nameKatakana: '光が丘',
    });

    beforeEach(() => {
      mockUseCurrentLine.mockReturnValue({
        id: TOEI_OEDO_LINE_ID,
        nameFull: '都営大江戸線',
      } as ReturnType<typeof useCurrentLine>);
    });

    it('大江戸線INBOUND、両国以降の駅で経由表示', () => {
      setAtomValues({
        selectedBound: hikarigaoka,
        selectedDirection: 'INBOUND',
        stations: [],
      });
      mockUseBounds.mockReturnValue({
        boundCandidates: [],
        directionalStops: [tochomae, hikarigaoka],
        bounds: [[tochomae, hikarigaoka], []],
      });
      mockUseCurrentStation.mockReturnValue(ryogoku);

      const { getByTestId } = render(<TestComponent />);
      const result = JSON.parse(getByTestId('boundText').props.children);

      expect(result.JA).toBe('都庁前経由 光が丘ゆき');
      expect(result.EN).toBe('for Hikarigaoka via Tochomae');
    });

    it('大江戸線OUTBOUND、築地市場以前の駅で経由表示', () => {
      setAtomValues({
        selectedBound: hikarigaoka,
        selectedDirection: 'OUTBOUND',
        stations: [],
      });
      mockUseBounds.mockReturnValue({
        boundCandidates: [],
        directionalStops: [tochomae, hikarigaoka],
        bounds: [[tochomae, hikarigaoka], []],
      });
      // 築地市場より小さいIDの駅
      const beforeTsukijishijo = createStation(
        TOEI_OEDO_LINE_TSUKIJISHIJO_STATION_ID - 1,
        {
          groupId: 104,
          name: '汐留',
          nameRoman: 'Shiodome',
          nameChinese: '汐留',
          nameKorean: '시오도메',
          nameKatakana: '汐留',
        }
      );
      mockUseCurrentStation.mockReturnValue(beforeTsukijishijo);

      const { getByTestId } = render(<TestComponent />);
      const result = JSON.parse(getByTestId('boundText').props.children);

      expect(result.JA).toBe('都庁前経由 光が丘ゆき');
    });

    it('大江戸線、都庁前以外の行先で経由表示', () => {
      setAtomValues({
        selectedBound: hikarigaoka,
        selectedDirection: 'INBOUND',
        stations: [],
      });
      mockUseBounds.mockReturnValue({
        boundCandidates: [],
        directionalStops: [tochomae, hikarigaoka],
        bounds: [[tochomae, hikarigaoka], []],
      });
      // 両国より前の駅（経由表示されないケース）
      const beforeRyogoku = createStation(
        TOEI_OEDO_LINE_RYOGOKU_STATION_ID - 1,
        {
          groupId: 105,
          name: '蔵前',
          nameRoman: 'Kuramae',
          nameChinese: '藏前',
          nameKorean: '구라마에',
          nameKatakana: '蔵前',
        }
      );
      mockUseCurrentStation.mockReturnValue(beforeRyogoku);

      const { getByTestId } = render(<TestComponent />);
      const result = JSON.parse(getByTestId('boundText').props.children);

      // 都庁前行きではないので経由表示
      expect(result.JA).toBe('都庁前経由 光が丘ゆき');
    });

    it('大江戸線、excludePrefixAndSuffix=trueの場合、経由表示なし', () => {
      setAtomValues({
        selectedBound: hikarigaoka,
        selectedDirection: 'INBOUND',
        stations: [],
      });
      mockUseBounds.mockReturnValue({
        boundCandidates: [],
        directionalStops: [tochomae, hikarigaoka],
        bounds: [[tochomae, hikarigaoka], []],
      });
      mockUseCurrentStation.mockReturnValue(ryogoku);

      const { getByTestId } = render(
        <TestComponent excludePrefixAndSuffix={true} />
      );
      const result = JSON.parse(getByTestId('boundText').props.children);

      expect(result.JA).toBe('都庁前・光が丘');
    });
  });
});
