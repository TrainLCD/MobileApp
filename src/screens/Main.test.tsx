import { act, render, waitFor } from '@testing-library/react-native';
import { createStore, Provider } from 'jotai';
import { Platform } from 'react-native';
import { TransportType } from '~/@types/graphql';
import DevOverlay from '~/components/DevOverlay';
import { ImuShadowPanel } from '~/components/ImuShadowPanel';
import { useTelemetrySender } from '~/hooks';
import { useNextStation } from '~/hooks/useNextStation';
import { imuShadowEnabledAtom } from '~/store/atoms/imuShadow';
import {
  arrivedAtom,
  selectedBoundAtom,
  selectedDirectionAtom,
  stationAtom,
  stationsAtom,
} from '~/store/atoms/station';
import { createStation } from '~/utils/test/factories';
import Main from './Main';

jest.mock('~/utils/isDevApp', () => ({ isDevApp: false, isCanaryApp: false }));
jest.mock('react-native-app-clip', () => ({ isClip: () => false }));
jest.mock('@react-navigation/native', () => ({
  useNavigation: () => ({ addListener: jest.fn() }),
  useIsFocused: () => true,
}));
jest.mock('expo-location', () => ({
  ...jest.requireActual('expo-location'),
  getForegroundPermissionsAsync: async () => ({ granted: false }),
}));
jest.mock('~/hooks/useNextStation', () => ({ useNextStation: jest.fn() }));
jest.mock('~/hooks/useEstimateArrivalTimesRoute', () => ({
  useEstimateArrivalTimesRoute: () => ({ route: null }),
}));
jest.mock('~/hooks/useIsAppActive', () => ({ useIsAppActive: () => true }));
const mockSubscribe = jest.fn(() => ({ remove: jest.fn() }));
jest.mock('~/lib/imuShadowSensor', () => ({
  ...jest.requireActual('~/lib/imuShadowSensor'),
  loadImuShadowSensor: async () => ({
    isAvailableAsync: async () => true,
    getPermissionsAsync: async () => ({ granted: true }),
    setUpdateInterval: jest.fn(),
    addListener: mockSubscribe,
  }),
}));
jest.mock('~/components/ImuShadowPanel', () => ({
  ImuShadowPanel: jest.fn(() => null),
}));
jest.mock('~/components/DevOverlay', () => jest.fn(() => null));
jest.mock('~/components/FxTTS', () => ({ FxTTS: () => null }));
jest.mock('~/components/Header', () => () => null);
jest.mock('~/components/SelectBoundModal', () => ({
  SelectBoundModal: () => null,
}));
jest.mock('~/components/LineBoard', () => () => null);
jest.mock('~/components/PortraitMain', () => () => null);
jest.mock('~/components/PortraitModePrompt', () => () => null);
jest.mock('~/components/SquareMain', () => () => null);
jest.mock('~/components/Transfers', () => () => null);
jest.mock('~/components/TransfersYamanote', () => () => null);
jest.mock('~/components/TypeChangeNotify', () => () => null);
jest.mock('~/components/AndroidPictureInPictureView', () => () => null);
jest.mock('~/hooks/useServicePatternMismatch', () => ({
  useServicePatternMismatch: jest.fn(),
}));
jest.mock('~/hooks', () => ({
  useUpdateBottomState: () => ({}),
  useLoopLine: () => ({}),
  useLazyGraphQLQuery: () => [jest.fn(), {}],
  useAndroidPictureInPicture: jest.fn(),
  useConsoleTelemetry: jest.fn(),
  useCurrentLine: jest.fn(),
  useCurrentStation: jest.fn(),
  useCurrentTrainType: jest.fn(),
  useEnsureSelectLineInHistory: jest.fn(),
  useEtaAnchor: jest.fn(),
  useEtaFallback: jest.fn(),
  useFirstStop: jest.fn(),
  useKeepAwake: jest.fn(),
  useLocationHeartbeat: jest.fn(),
  useNextStation: jest.fn(),
  usePreventBackInUntouchableMode: jest.fn(),
  useRefreshLeftStations: jest.fn(),
  useRefreshStation: jest.fn(),
  useResetMainState: jest.fn(),
  useRideRecorder: jest.fn(),
  useShouldHideTypeChange: jest.fn(),
  useSimulationMode: jest.fn(),
  useStartBackgroundLocationUpdates: jest.fn(),
  useTelemetrySender: jest.fn(),
  useTransferLines: () => [],
  useTransitionHeaderState: jest.fn(),
  useTypeWillChange: jest.fn(),
  useUpdateLiveActivities: jest.fn(),
  useUpdateWidget: jest.fn(),
}));

afterEach(() => {
  jest.restoreAllMocks();
  jest.clearAllMocks();
});

it.each(['ios', 'android'] as const)(
  'subscribes to ride motion without mounting a recorder in production on %s',
  async (os) => {
    jest.replaceProperty(Platform, 'OS', os);
    const store = createStore();
    const [origin, target] = [101, 102].map((id) =>
      createStation(id, { line: { transportType: TransportType.Rail } })
    );
    jest.mocked(useNextStation).mockReturnValue(target);
    store.set(stationsAtom, [origin, target]);
    store.set(stationAtom, origin);
    store.set(selectedBoundAtom, target);
    store.set(selectedDirectionAtom, 'INBOUND');
    store.set(arrivedAtom, true);
    store.set(imuShadowEnabledAtom, true);
    render(
      <Provider store={store}>
        <Main />
      </Provider>
    );
    await waitFor(() => expect(mockSubscribe).toHaveBeenCalledTimes(1));
    expect(ImuShadowPanel).not.toHaveBeenCalled();
    expect(DevOverlay).not.toHaveBeenCalled();
    expect(useTelemetrySender).toHaveBeenCalledWith(true);
    act(() => store.set(imuShadowEnabledAtom, false));
    expect(mockSubscribe.mock.results[0].value.remove).toHaveBeenCalled();
  }
);
