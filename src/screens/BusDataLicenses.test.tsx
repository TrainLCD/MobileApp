import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import { Linking } from 'react-native';
import { gqlRequest } from '~/lib/gql';
import { GET_BUS_DATA_LICENSES } from '~/lib/graphql/queries';
import { showDialog } from '~/utils/dialogPresentation';
import BusDataLicenses from './BusDataLicenses';

jest.mock('~/lib/gql', () => ({
  gqlRequest: jest.fn(),
  graphqlQueryKey: () => ['GetBusDataLicenses', null],
}));
jest.mock('~/components/FooterTabBar', () => ({
  __esModule: true,
  default: () => null,
  useFooterHeight: () => 72,
}));
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('@react-navigation/native', () => ({
  useNavigation: () => ({ goBack: jest.fn() }),
}));
jest.mock('~/translation', () => ({ translate: (key: string) => key }));
jest.mock('~/utils/dialogPresentation', () => ({ showDialog: jest.fn() }));

const feed = {
  id: 'example',
  name: 'あおぞら',
  operatorNames: ['伊勢崎市', '共同運行会社'],
  sourceUrl: 'https://example.org/feed',
  license: 'CC BY 4.0',
  licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
};
const request = jest.mocked(gqlRequest);
const renderScreen = () => {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: Number.POSITIVE_INFINITY },
    },
  });
  return render(
    <QueryClientProvider client={client}>
      <BusDataLicenses />
    </QueryClientProvider>
  );
};

afterEach(() => {
  jest.restoreAllMocks();
  jest.clearAllMocks();
});

it('登録名と利用条件からそれぞれの URL を開く', async () => {
  request.mockResolvedValueOnce({ busDataLicenses: [feed] });
  const open = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
  const screen = renderScreen();
  fireEvent.press(await screen.findByText(feed.name));
  expect(request).toHaveBeenCalledWith(GET_BUS_DATA_LICENSES);
  expect(screen.getByText('busDataUsage')).toBeTruthy();
  expect(screen.getByText('伊勢崎市、共同運行会社')).toBeTruthy();
  expect(open).toHaveBeenCalledWith(feed.sourceUrl);
  fireEvent.press(screen.getByText(feed.license));
  expect(open).toHaveBeenLastCalledWith(feed.licenseUrl);
});

it('名前・事業者・規約で再取得せずに絞り込み、URL がない利用条件も残す', async () => {
  request.mockResolvedValueOnce({
    busDataLicenses: [
      feed,
      {
        ...feed,
        id: 'local',
        name: '循環バス',
        operatorNames: ['市役所'],
        license: '個別規約',
        licenseUrl: null,
      },
    ],
  });
  const screen = renderScreen();
  await screen.findByText('個別規約');
  expect(screen.queryByRole('link', { name: '個別規約' })).toBeNull();
  const search = screen.getByPlaceholderText('busDataSearch');
  for (const text of ['あおぞら', '共同運行', 'ｃｃ　ＢＹ']) {
    fireEvent.changeText(search, text);
    expect(screen.getByText(feed.name)).toBeTruthy();
    expect(screen.queryByText('循環バス')).toBeNull();
  }
  fireEvent.changeText(search, '該当なし');
  expect(screen.getByText('busDataNoMatches')).toBeTruthy();
  fireEvent.changeText(search, '');
  expect(screen.getByText('循環バス')).toBeTruthy();
  expect(request).toHaveBeenCalledTimes(1);
});

it('取得エラーから再試行でき、登録が空の場合と区別する', async () => {
  request
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce({ busDataLicenses: [] });
  const screen = renderScreen();
  await screen.findByText('busDataLoadError');
  fireEvent.press(screen.getByText('retry'));
  expect(await screen.findByText('busDataEmpty')).toBeTruthy();
  expect(request).toHaveBeenCalledTimes(2);
});

it('外部リンクを開けない場合はエラーを表示する', async () => {
  request.mockResolvedValueOnce({ busDataLicenses: [feed] });
  jest.spyOn(Linking, 'openURL').mockRejectedValueOnce(new Error('failure'));
  const screen = renderScreen();
  fireEvent.press(await screen.findByText(feed.name));
  await waitFor(() =>
    expect(showDialog).toHaveBeenCalledWith('errorTitle', 'failedToOpenLink')
  );
});
