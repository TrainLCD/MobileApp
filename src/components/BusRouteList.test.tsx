import { fireEvent, render, within } from '@testing-library/react-native';
import { StyleSheet, TouchableOpacity } from 'react-native';
import { type Station, TransportType } from '~/@types/graphql';
import { DARK_APP_COLORS, LIGHT_APP_COLORS } from '~/constants/colorScheme';
import { useAppColors } from '~/providers/AppColorsProvider';
import { groupBusLinesByRoute } from '~/utils/groupBusLinesByRoute';
import {
  createCompany,
  createLine,
  createStation,
} from '~/utils/test/factories';
import { useBounds } from '../hooks';
import { BusRouteList } from './BusRouteList';
import TransferLineMark from './TransferLineMark';

jest.mock('~/providers/AppColorsProvider', () => ({
  useAppColors: jest.fn(
    () => require('~/constants/colorScheme').LIGHT_APP_COLORS
  ),
}));

afterEach(() => {
  jest.mocked(useAppColors).mockReturnValue(LIGHT_APP_COLORS);
  jest.clearAllMocks();
  jest.restoreAllMocks();
});

jest.mock('../hooks', () => ({
  useBounds: jest.fn(() => ({ bounds: [[], []] })),
  useGetLineMark: () => () => null,
}));
jest.mock('./TransferLineMark', () => () => null);

jest.mock('./Typography', () => require('react-native').Text);
jest.mock('~/translation', () => ({
  isJapanese: true,
  translate: (key: string, values?: { number?: string; count?: number }) =>
    key === 'busPlatformHeading'
      ? `${values?.number}番のりば`
      : key === 'busRouteCount'
        ? require('~/translation').isJapanese
          ? `${values?.count}系統`
          : `${values?.count} routes`
        : 'その他',
}));

const first = createLine(1, {
  company: createCompany(1),
  nameShort: '47A 新前橋駅西口線',
  station: {
    ...createStation(1, { groupId: 1, platformCode: '4' }),
    __typename: 'StationNested',
  },
});
const second = createLine(2, {
  company: createCompany(1),
  nameShort: '47B 新前橋駅西口線',
  station: {
    ...createStation(2, { groupId: 1, platformCode: '4' }),
    __typename: 'StationNested',
  },
});
const other = createLine(3, { nameShort: '不明系統', station: null });
const groups = groupBusLinesByRoute([first, second, other]) ?? [];

it('初期表示は折りたたみ、開閉して各系統を選択できる', () => {
  const selected = jest.fn();
  const ui = render(<BusRouteList groups={groups} onLineSelected={selected} />);
  expect(ui.queryByText('47A')).toBeNull();
  expect(ui.getByText('2系統')).toBeTruthy();
  fireEvent.press(ui.getByText('新前橋駅西口線'));
  fireEvent.press(ui.getByText('47B'));
  expect(selected).toHaveBeenCalledWith(second);
  expect(selected).toHaveBeenCalledTimes(1);
  fireEvent.press(ui.getAllByText('新前橋駅西口線')[0]);
  expect(ui.queryByText('47A')).toBeNull();
  fireEvent.press(ui.getByText('不明系統'));
  expect(selected).toHaveBeenLastCalledWith(other);
});

it('列数を切り替えても各カードは1列分の幅を保ち、展開中の系統を選択できる', () => {
  const selected = jest.fn();
  const routes = groupBusLinesByRoute([
    first,
    second,
    other,
    createLine(4, { nameShort: '別路線' }),
  ]);
  const list = (numColumns: number) => (
    <BusRouteList
      groups={routes}
      numColumns={numColumns}
      onLineSelected={selected}
    />
  );
  const ui = render(list(1));
  fireEvent.press(ui.getByText('新前橋駅西口線'));
  for (const columns of [1, 2, 3]) {
    ui.rerender(list(columns));
    expect(ui.root).toHaveStyle({ flexDirection: 'row', flexWrap: 'wrap' });
    expect(ui.root.children).toHaveLength(3);
    for (const cell of ui.root.children) {
      expect(
        typeof cell === 'object' && StyleSheet.flatten(cell.props.style).width
      ).toBe(`${100 / columns}%`);
    }
  }
  fireEvent.press(ui.getByTestId('line_2'));
  expect(selected).toHaveBeenCalledWith(second);
});

it('ロード中は系統を選択できず、開閉はできる', () => {
  const selected = jest.fn();
  const ui = render(
    <BusRouteList groups={groups} onLineSelected={selected} disabled />
  );
  fireEvent.press(ui.getByText('新前橋駅西口線'));
  fireEvent.press(ui.getByText('47A'));
  expect(selected).not.toHaveBeenCalled();
});

it.each([
  ['ライト', LIGHT_APP_COLORS],
  ['ダーク', DARK_APP_COLORS],
])('%sでもグループ見出しは先頭系統のラインカラーを使う', (_name, colors) => {
  jest.mocked(useAppColors).mockReturnValue(colors);
  const ui = render(
    <BusRouteList groups={groups} onLineSelected={jest.fn()} />
  );
  expect(
    StyleSheet.flatten(ui.getByText('新前橋駅西口線').props.style).color
  ).toBe('#fff');
  const header = ui.UNSAFE_getAllByType(TouchableOpacity)[0];
  expect(StyleSheet.flatten(header.props.style).backgroundColor).toBe(
    first.color ?? '#333'
  );
});

it('白い路線色では見出しと副題、展開した系統番号を濃色で表示する', () => {
  const lines = [first, second].map((line) => ({ ...line, color: '#FFFFFF' }));
  const ui = render(
    <BusRouteList
      groups={groupBusLinesByRoute(lines)}
      onLineSelected={jest.fn()}
    />
  );
  const title = ui.getByText('新前橋駅西口線');
  expect(title).toHaveStyle({ color: '#333' });
  expect(ui.getByText('2系統')).toHaveStyle({ color: '#333' });
  fireEvent.press(title);
  expect(ui.getByText('47A')).toHaveStyle({ color: '#333' });
});

it('降車などの文字列に番のりばを付けず、単独系統を直接選択する', () => {
  const bus = {
    ...first,
    station: {
      ...createStation(1, { platformCode: '降車' }),
      __typename: 'StationNested' as const,
    },
  };
  const selected = jest.fn();
  const ui = render(
    <BusRouteList
      groups={groupBusLinesByRoute([bus])}
      onLineSelected={selected}
    />
  );
  expect(ui.queryByText(/降車/)).toBeNull();
  fireEvent.press(ui.getByText('新前橋駅西口線'));
  expect(selected).toHaveBeenCalledWith(bus);
});

it('単独系統もロード中には選択できない', () => {
  const selected = jest.fn();
  const ui = render(
    <BusRouteList
      groups={groupBusLinesByRoute([first])}
      onLineSelected={selected}
      disabled
    />
  );
  fireEvent.press(ui.getByText('新前橋駅西口線'));
  expect(selected).not.toHaveBeenCalled();
});

it.each([null, '4'])(
  '同じ系統番号でも詳細名で選択先を区別できる（のりば: %s）',
  (platformCode) => {
    const lines = [
      {
        ...first,
        nameRoman: '中央公園経由',
        station: {
          ...createStation(1, { platformCode }),
          __typename: 'StationNested' as const,
        },
      },
      {
        ...second,
        nameShort: first.nameShort,
        nameRoman: '市役所経由',
        station: {
          ...createStation(2, { platformCode }),
          __typename: 'StationNested' as const,
        },
      },
    ];
    const selected = jest.fn();
    const ui = render(
      <BusRouteList
        groups={groupBusLinesByRoute(lines)}
        onLineSelected={selected}
      />
    );
    fireEvent.press(ui.getByText('新前橋駅西口線'));
    expect(ui.queryByText(/番のりば/)).toBeNull();
    fireEvent.press(ui.getByText('中央公園経由'));
    expect(selected).toHaveBeenLastCalledWith(lines[0]);
    fireEvent.press(ui.getByText('市役所経由'));
    expect(selected).toHaveBeenLastCalledWith(lines[1]);
  }
);

it.each([null, '', '  ', '47A', '新前橋駅西口線', '47A 新前橋駅西口線'])(
  '追加の詳細がなければ既存の表示と選択先を維持する（%s）',
  (nameRoman) => {
    const lines = [
      { ...first, nameRoman },
      { ...second, nameShort: first.nameShort, nameRoman },
    ];
    const selected = jest.fn();
    const ui = render(
      <BusRouteList
        groups={groupBusLinesByRoute(lines)}
        onLineSelected={selected}
      />
    );
    fireEvent.press(ui.getByText('新前橋駅西口線'));
    expect(ui.queryByText(/番のりば/)).toBeNull();
    fireEvent.press(ui.getByTestId('line_2'));
    expect(selected).toHaveBeenCalledWith(lines[1]);
  }
);

it('系統番号が異なるときは詳細名を追加しない', () => {
  const lines = [
    { ...first, nameRoman: '中央公園経由' },
    { ...second, nameRoman: '市役所経由' },
  ];
  const ui = render(
    <BusRouteList
      groups={groupBusLinesByRoute(lines)}
      onLineSelected={jest.fn()}
    />
  );
  fireEvent.press(ui.getByText('新前橋駅西口線'));
  expect(ui.queryByText(/中央公園経由|市役所経由/)).toBeNull();
});

it.each([null, undefined, '', '  ', '降車'])(
  'のりばを表示できなくても展開行の本文に路線名を表示する（%s）',
  (platformCode) => {
    const lines = [first, second].map((line) => ({
      ...line,
      nameRoman: null,
      station: {
        ...createStation(line.id ?? 1, { platformCode }),
        __typename: 'StationNested' as const,
      },
    }));
    const selected = jest.fn();
    const ui = render(
      <BusRouteList
        groups={groupBusLinesByRoute(lines)}
        onLineSelected={selected}
      />
    );
    fireEvent.press(ui.getByText('新前橋駅西口線'));
    for (const line of lines) {
      const row = ui.getByTestId(`line_${line.id}`);
      expect(within(row).getByText('新前橋駅西口線')).toBeTruthy();
      fireEvent.press(row);
      expect(selected).toHaveBeenLastCalledWith(line);
    }
  }
);

it('同じ系統番号で詳細名ものりばもない場合に本文が空にならない', () => {
  const lines = [first, second].map((line) => ({
    ...line,
    nameShort: first.nameShort,
    nameRoman: null,
    station: null,
  }));
  const ui = render(
    <BusRouteList
      groups={groupBusLinesByRoute(lines)}
      onLineSelected={jest.fn()}
    />
  );
  fireEvent.press(ui.getByText('新前橋駅西口線'));
  expect(
    within(ui.getByTestId('line_1')).getByText('新前橋駅西口線')
  ).toBeTruthy();
  expect(
    within(ui.getByTestId('line_2')).getByText('新前橋駅西口線')
  ).toBeTruthy();
});

it.each([
  ['ライト', LIGHT_APP_COLORS],
  ['ダーク', DARK_APP_COLORS],
])('%sでも単独系統のカードは路線カラーを使う', (_name, colors) => {
  jest.mocked(useAppColors).mockReturnValue(colors);
  const line = { ...first, color: '#a35400' };
  const ui = render(
    <BusRouteList
      groups={groupBusLinesByRoute([line])}
      onLineSelected={jest.fn()}
    />
  );
  const card = ui.UNSAFE_getByType(TouchableOpacity);
  expect(StyleSheet.flatten(card.props.style).backgroundColor).toBe('#a35400');
  expect(
    StyleSheet.flatten(ui.getByText('新前橋駅西口線').props.style).color
  ).toBe('#fff');
});

it.each([null, '4'])(
  'のりば情報があっても路線名を維持してのりば番号を表示しない（%s）',
  (platformCode) => {
    const lines = [first, second].map((line) => ({
      ...line,
      station: {
        ...createStation(line.id ?? 1, { platformCode }),
        __typename: 'StationNested' as const,
      },
    }));
    const ui = render(
      <BusRouteList
        groups={groupBusLinesByRoute(lines)}
        onLineSelected={jest.fn()}
      />
    );
    fireEvent.press(ui.getByText('新前橋駅西口線'));
    for (const line of lines) {
      const row = within(ui.getByTestId(`line_${line.id}`));
      expect(row.getByText('新前橋駅西口線')).toBeTruthy();
      expect(row.queryByText(/番のりば/)).toBeNull();
    }
  }
);

it('英語表示では路線名を主行に表示し、詳細名を補足に重複表示しない', () => {
  jest.replaceProperty(require('~/translation'), 'isJapanese', false);
  const lines = [first, second].map((line) => ({
    ...line,
    nameShort: first.nameShort,
    nameRoman: 'Via Central Park',
  }));
  const ui = render(
    <BusRouteList
      groups={groupBusLinesByRoute(lines)}
      onLineSelected={jest.fn()}
    />
  );
  fireEvent.press(ui.getByText('Via Central Park'));
  const row = within(ui.getByTestId('line_1'));
  expect(row.getAllByText('Via Central Park')).toHaveLength(1);
  expect(row.queryByText(/番のりば/)).toBeNull();
});

it.each([LIGHT_APP_COLORS, DARK_APP_COLORS])(
  '配色やのりばの有無にかかわらず単独とグループの見出しにアイコンを表示する',
  (colors) => {
    jest.mocked(useAppColors).mockReturnValue(colors);
    const lines = [first, second, other].map((line) => ({
      ...line,
      transportType: TransportType.Bus,
    }));
    const routeGroups = groupBusLinesByRoute(lines);
    const ui = render(
      <BusRouteList groups={routeGroups} onLineSelected={jest.fn()} />
    );
    const marks = ui.UNSAFE_getAllByType(TransferLineMark);
    expect(marks).toHaveLength(routeGroups.length);
    routeGroups.forEach((group, index) => {
      expect(marks[index].props.line).toBe(group.lines[0]);
      expect(marks[index].props.stationNumber).toBe(group.lines[0].nameShort);
      expect(marks[index].props.withOutline).toBe(true);
    });
  }
);

describe('方面表示の復元', () => {
  const stops = (id: number, name: string, nameRoman: string) => [
    createStation(id * 10, { name: '始点', nameRoman: 'Origin', line: { id } }),
    createStation(id * 10 + 1, { name, nameRoman, line: { id } }),
  ];
  const cache = new Map([
    [1, stops(1, '終点A', 'Terminal A')],
    [2, stops(2, '終点B', 'Terminal B')],
  ]);

  beforeEach(() => {
    jest
      .mocked(useBounds)
      .mockImplementation(jest.requireActual('../hooks/useBounds').useBounds);
  });

  afterEach(() => {
    jest.mocked(useBounds).mockReturnValue({
      bounds: [[], []],
      directionalStops: [],
      boundCandidates: [],
    });
  });

  it.each([true, false])(
    '単独系統は既存の方面文言だけを表示する（日本語: %s）',
    (ja) => {
      jest.replaceProperty(require('~/translation'), 'isJapanese', ja);
      const selected = jest.fn();
      const ui = render(
        <BusRouteList
          groups={groupBusLinesByRoute([first])}
          stationsByLineId={cache}
          onLineSelected={selected}
        />
      );
      expect(ui.getByText(ja ? '終点A方面' : 'for Terminal A')).toBeTruthy();
      expect(ui.getByText(ja ? '始点方面' : 'for Origin')).toBeTruthy();
      expect(ui.queryByText('47A')).toBeNull();
      expect(ui.queryByText(/番のりば/)).toBeNull();
      fireEvent.press(ui.getByTestId('line_1'));
      expect(selected).toHaveBeenCalledWith(first);
    }
  );

  it.each([true, false])(
    '複数系統の各行に対応する方面を表示する（日本語: %s）',
    (ja) => {
      jest.replaceProperty(require('~/translation'), 'isJapanese', ja);
      const selected = jest.fn();
      const lines = [second, first].map((line) => ({
        ...line,
        nameRoman: null,
      }));
      const ui = render(
        <BusRouteList
          groups={groupBusLinesByRoute(lines)}
          stationsByLineId={cache}
          onLineSelected={selected}
        />
      );
      expect(ui.getByText(ja ? '2系統' : '2 routes')).toBeTruthy();
      expect(ui.queryByText(ja ? '終点B方面' : 'for Terminal B')).toBeNull();
      expect(ui.queryByText(ja ? '始点方面' : 'for Origin')).toBeNull();
      fireEvent.press(ui.getByText('新前橋駅西口線'));
      for (const line of lines) {
        const row = ui.getByTestId(`line_${line.id}`);
        const name = line.id === 1 ? 'A' : 'B';
        expect(
          within(row).getByText(ja ? `終点${name}方面` : `for Terminal ${name}`)
        ).toBeTruthy();
        expect(within(row).queryByText(/番のりば/)).toBeNull();
        fireEvent.press(row);
        expect(selected).toHaveBeenLastCalledWith(line);
      }
    }
  );

  it.each([undefined, new Map<number, Station[]>(), new Map([[1, []]])])(
    '未取得・空でも路線情報と選択操作を維持する',
    (stationsByLineId) => {
      const selected = jest.fn();
      const ui = render(
        <BusRouteList
          groups={groupBusLinesByRoute([first])}
          stationsByLineId={stationsByLineId}
          onLineSelected={selected}
        />
      );
      expect(ui.queryByText(/方面/)).toBeNull();
      expect(ui.queryByText('47A')).toBeNull();
      expect(ui.queryByText(/番のりば/)).toBeNull();
      fireEvent.press(ui.getByTestId('line_1'));
      expect(selected).toHaveBeenCalledWith(first);
      ui.rerender(
        <BusRouteList
          groups={groupBusLinesByRoute([first])}
          stationsByLineId={cache}
          onLineSelected={selected}
        />
      );
      expect(ui.getByText('終点A方面')).toBeTruthy();
    }
  );
});

it.each([LIGHT_APP_COLORS, DARK_APP_COLORS])(
  '展開行はテーマごとの背景と太字の路線名を使う',
  (colors) => {
    jest.mocked(useAppColors).mockReturnValue(colors);
    const ui = render(
      <BusRouteList groups={groups} onLineSelected={jest.fn()} />
    );
    fireEvent.press(ui.getByText('新前橋駅西口線'));
    for (const id of [1, 2]) {
      const row = ui.getByTestId(`line_${id}`);
      expect(StyleSheet.flatten(row.props.style).backgroundColor).toBe(
        colors.isDark ? '#111214' : '#FFFFFF'
      );
      expect(
        StyleSheet.flatten(within(row).getByText('新前橋駅西口線').props.style)
          .fontWeight
      ).toBe('bold');
    }
  }
);
