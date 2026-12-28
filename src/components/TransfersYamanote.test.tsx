import { fireEvent, render } from '@testing-library/react-native';
import type { Station } from '~/@types/graphql';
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

const kinshicho = (stationNumbers: Station['stationNumbers']) =>
  createStation(1131404, {
    groupId: 1131322,
    line: { id: 11314, nameShort: '総武本線' },
    stationNumbers: [
      createStationNumber('JO', 'JO-22', { lineSymbolShape: 'SQUARE' }),
    ],
    lines: [
      {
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
          ...createStation(1131322),
          __typename: 'StationNested',
          stationNumbers,
        },
      },
    ],
  });

describe('TransfersYamanote', () => {
  afterEach(() => {
    jest.clearAllMocks();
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
