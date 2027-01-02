import { fireEvent, render } from '@testing-library/react-native';
import type { LineNested, Station } from '~/@types/graphql';
import { useTransferTargetStation } from '~/hooks/useTransferTargetStation';
import {
  createLine,
  createStation,
  createStationNumber,
} from '~/utils/test/factories';
import TransfersYamanote from './TransfersYamanote';

jest.mock('../hooks', () => ({
  ...jest.requireActual('../hooks/useGetLineMark'),
  ...jest.requireActual('../hooks/useTransferLines'),
  useLandscapeWindowDimensions: () => ({ width: 800 }),
}));
jest.mock('../hooks/useTransferTargetStation', () => ({
  useTransferTargetStation: jest.fn(),
}));

const mockLineMark = jest.fn((_props: unknown) => null);
jest.mock('./TransferLineMark', () => (props: unknown) => mockLineMark(props));
jest.mock('../../assets/marks/jre/jb.webp', () => 11313);
jest.mock('../../assets/marks/keisei/ks.webp', () => 99329);

const chuoSobuLine = (
  stationId: number,
  stationNumbers: Station['stationNumbers']
): LineNested => ({
  ...createLine(11313),
  __typename: 'LineNested',
  nameShort: '中央・総武線',
  lineSymbols: [
    {
      __typename: 'LineSymbol',
      symbol: 'JB',
      shape: 'SQUARE',
      color: '#FFD400',
    },
  ],
  station: {
    ...createStation(stationId),
    __typename: 'StationNested',
    stationNumbers,
  },
});

const kinshicho = (stationNumbers: Station['stationNumbers']) =>
  createStation(1131404, {
    groupId: 1131322,
    line: { id: 11314, nameShort: '総武本線' },
    stationNumbers: [
      createStationNumber('JO', 'JO-22', { lineSymbolShape: 'SQUARE' }),
    ],
    lines: [chuoSobuLine(1131322, stationNumbers)],
  });

describe('TransfersYamanote', () => {
  afterEach(() => {
    jest.clearAllMocks();
  });

  it('津田沼では中央・総武線にJB、京成松戸線にKSを表示し、京成松戸線を押すと新津田沼を渡す', () => {
    const station = createStation(1131408, {
      groupId: 1131333,
      line: { id: 11314, nameShort: '総武快速線' },
      stationNumbers: [
        createStationNumber('JO', 'JO-26', { lineSymbolShape: 'SQUARE' }),
      ],
      lines: [
        chuoSobuLine(1131333, [
          createStationNumber('JB', 'JB-33', { lineSymbolShape: 'SQUARE' }),
        ]),
        {
          ...createLine(99329),
          __typename: 'LineNested',
          nameShort: '京成松戸線',
          lineSymbols: [
            {
              __typename: 'LineSymbol',
              symbol: 'KS',
              shape: 'KEISEI',
              color: '#005AAA',
            },
          ],
          station: {
            ...createStation(9932902, { groupId: 1131333, name: '新津田沼' }),
            __typename: 'StationNested',
            stationNumbers: [
              createStationNumber('KS', 'KS-66', { lineSymbolShape: 'KEISEI' }),
            ],
          },
        },
      ],
    });
    jest.mocked(useTransferTargetStation).mockReturnValue(station);
    const onPress = jest.fn();
    const { getByText } = render(<TransfersYamanote onPress={onPress} />);

    expect(mockLineMark).toHaveBeenCalledWith(
      expect.objectContaining({
        line: expect.objectContaining({ id: 11313 }),
        mark: expect.objectContaining({ sign: 'JB', signPath: 11313 }),
      })
    );
    expect(mockLineMark).toHaveBeenCalledWith(
      expect.objectContaining({
        line: expect.objectContaining({ id: 99329 }),
        mark: expect.objectContaining({ sign: 'KS', signPath: 99329 }),
      })
    );
    fireEvent.press(getByText('京成松戸線'));
    expect(onPress).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 9932902,
        line: expect.objectContaining({ id: 99329 }),
      })
    );
  });

  it('総武本線の錦糸町では中央・総武線のJBを表示し、タップで同線の駅を渡す', () => {
    const station = kinshicho([
      createStationNumber('JB', 'JB-22', { lineSymbolShape: 'SQUARE' }),
    ]);
    jest.mocked(useTransferTargetStation).mockReturnValue(station);
    const onPress = jest.fn();
    const { getByText } = render(<TransfersYamanote onPress={onPress} />);

    expect(mockLineMark).toHaveBeenCalledWith(
      expect.objectContaining({
        mark: expect.objectContaining({ sign: 'JB', signPath: 11313 }),
      })
    );
    fireEvent.press(getByText('中央・総武線'));
    expect(onPress).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 1131322,
        line: expect.objectContaining({ id: 11313 }),
      })
    );
  });

  it('乗換先の駅番号がないときも乗車路線のJOを流用せず、JBの路線画像を使う', () => {
    const station = kinshicho(null);
    jest.mocked(useTransferTargetStation).mockReturnValue(station);
    render(<TransfersYamanote onPress={jest.fn()} />);
    expect(mockLineMark).toHaveBeenCalledWith(
      expect.objectContaining({
        mark: expect.objectContaining({ sign: undefined, signPath: 11313 }),
      })
    );
  });
});
