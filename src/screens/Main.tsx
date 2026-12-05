import { useNavigation } from '@react-navigation/native';
import * as Location from 'expo-location';
import { useAtomValue, useSetAtom } from 'jotai';
import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  Linking,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
  type ViewStyle,
} from 'react-native';
import { isClip } from 'react-native-app-clip';
import {
  LineType,
  type Station,
  StopCondition,
  type TrainType,
} from '~/@types/graphql';
import AndroidPictureInPictureView from '~/components/AndroidPictureInPictureView';
import { EnabledImuArrival } from '~/components/DevImuArrival';
import DevOverlay from '~/components/DevOverlay';
import { FxTTS } from '~/components/FxTTS';
import Header from '~/components/Header';
import { ImuShadowPanel } from '~/components/ImuShadowPanel';
import { SelectBoundModal } from '~/components/SelectBoundModal';
import {
  IS_LIVE_UPDATE_ELIGIBLE_PLATFORM,
  LOW_POWER_THEME_COLORS,
  NEEDS_LOCATION_HEARTBEAT,
  STORAGE_KEYS,
} from '~/constants';
import {
  useAndroidPictureInPicture,
  useConsoleTelemetry,
  useCurrentLine,
  useCurrentStation,
  useCurrentTrainType,
  useEnsureSelectLineInHistory,
  useEtaAnchor,
  useEtaFallback,
  useFirstStop,
  useKeepAwake,
  useLazyGraphQLQuery,
  useLocationHeartbeat,
  useLoopLine,
  useNextStation,
  usePreventBackInUntouchableMode,
  useRefreshLeftStations,
  useRefreshStation,
  useResetMainState,
  useRideRecorder,
  useShouldHideTypeChange,
  useSimulationMode,
  useStartBackgroundLocationUpdates,
  useTelemetrySender,
  useTransferLines,
  useTransitionHeaderState,
  useTypeWillChange,
  useUpdateBottomState,
  useUpdateLiveActivities,
  useUpdateWidget,
} from '~/hooks';
import { useServicePatternMismatch } from '~/hooks/useServicePatternMismatch';
import {
  GET_LINE_GROUP_STATIONS,
  GET_LINE_STATIONS,
  GET_STATION_TRAIN_TYPES_LIGHT,
} from '~/lib/graphql/queries';
import { storage } from '~/lib/storage';
import { getLineSymbolImage } from '~/lineSymbolImage';
import { APP_THEME } from '~/models/Theme';
import { portraitModeEnabledAtom } from '~/store/atoms/display';
import { imuShadowEnabledAtom } from '~/store/atoms/imuShadow';
import lineState from '~/store/atoms/line';
import { rideLogEnabledAtom } from '~/store/atoms/rideLog';
import { servicePatternDetectionEnabledAtom } from '~/store/atoms/servicePatternMismatch';
import { expireBusSearchTargetAtom } from '~/store/atoms/stationSearchPrompt';
import { isLEDThemeAtom, themeAtom } from '~/store/atoms/theme';
import tuningState from '~/store/atoms/tuning';
import { isJapanese, translate } from '~/translation';
import { isDevApp } from '~/utils/isDevApp';
import { getIsHoliday } from '~/utils/isHoliday';
import { requestIgnoreBatteryOptimizationsAndroid } from '~/utils/native/android/ignoreBatteryOptimizationsModule';
import { getIsLocal } from '~/utils/trainTypeString';
import LineBoard from '../components/LineBoard';
import PortraitMain from '../components/PortraitMain';
import PortraitModePrompt from '../components/PortraitModePrompt';
import SquareMain from '../components/SquareMain';
import Transfers from '../components/Transfers';
import TransfersYamanote from '../components/TransfersYamanote';
import TypeChangeNotify from '../components/TypeChangeNotify';
import { useAndroidScreenDimensions } from '../hooks/useAndroidScreenDimensions';
import navigationState, {
  bottomStateAtom,
  leftStationsAtom,
} from '../store/atoms/navigation';
import { pictureInPictureActiveAtom } from '../store/atoms/pictureInPicture';
import stationState, {
  arrivedAtom,
  selectedDirectionAtom,
  stationsAtom,
} from '../store/atoms/station';
import getCurrentStationIndex from '../utils/currentStationIndex';
import {
  showDialog,
  showDialogWhilePresenting,
} from '../utils/dialogPresentation';
import getIsPass from '../utils/isPass';
import { getRunningLayout } from '../utils/runningLayout';

type GetLineGroupStationsData = {
  lineGroupStations: Station[];
};

type GetLineGroupStationsVariables = {
  lineGroupId: number;
};

type GetLineStationsData = {
  lineStations: Station[];
};

type GetLineStationsVariables = {
  lineId: number;
  stationId?: number;
};

type GetStationTrainTypesData = {
  stationTrainTypes: TrainType[];
};

type GetStationTrainTypesVariables = {
  stationId: number;
};

// MainScreen 本体から切り離したレンダーレスの副作用ホスト。
// ここに集約したフックは locationAtom や headerState など高頻度更新の atom を
// 購読するため、MainScreen 本体に置くと位置更新（毎秒）のたびに約40フックの
// 巨大コンポーネント全体が再実行されてしまう。返り値を持たない副作用専用
// フックだけをここへ隔離する。
const FxSimulationMode: React.FC = () => {
  useSimulationMode();
  return null;
};
const FxFirstStop: React.FC = () => {
  useFirstStop(true);
  return null;
};
const FxTelemetrySender: React.FC = () => {
  useTelemetrySender(true);
  return null;
};
const FxConsoleTelemetry: React.FC = () => {
  useConsoleTelemetry();
  return null;
};
const FxTransitionHeaderState: React.FC = () => {
  useTransitionHeaderState();
  return null;
};
const FxRefreshLeftStations: React.FC = () => {
  useRefreshLeftStations();
  return null;
};
const FxRefreshStation: React.FC = () => {
  useRefreshStation();
  return null;
};
const FxEtaAnchor: React.FC = () => {
  useEtaAnchor();
  return null;
};
const FxEtaFallback: React.FC = () => {
  useEtaFallback();
  return null;
};
const FxKeepAwake: React.FC = () => {
  useKeepAwake();
  return null;
};
const FxStartBackgroundLocationUpdates: React.FC = () => {
  useStartBackgroundLocationUpdates();
  return null;
};
// 継続測位の配信が途絶えたときの補完測位。変位ゲートだけが配信を決めるiOSでのみ必要
const FxLocationHeartbeat: React.FC = () => {
  useLocationHeartbeat();
  return null;
};
const FxUpdateLiveActivitiesInner: React.FC = () => {
  useUpdateLiveActivities();
  return null;
};
// LiveActivities は iOS 専用、Android のライブアップデートは Android 16(API 36) 以降専用。
// どちらの通知先も持たない端末では activityState の派生計算自体を止める。
const FxUpdateLiveActivities: React.FC = () => {
  return Platform.OS === 'ios' || IS_LIVE_UPDATE_ELIGIBLE_PLATFORM ? (
    <FxUpdateLiveActivitiesInner />
  ) : null;
};
// Androidのホーム画面ウィジェット。LiveActivitiesがiOS専用でマウントされないため、
// ウィジェットに必要な低頻度の項目だけを見る専用フックを別ホストで動かす
const FxUpdateWidget: React.FC = () => {
  useUpdateWidget();
  return null;
};
const FxAndroidPictureInPicture: React.FC = () => {
  useAndroidPictureInPicture();
  return null;
};
// 振り返り機能の乗車ログ。有効にしたユーザーのときだけマウントする
const FxRideRecorder: React.FC = () => {
  useRideRecorder();
  return null;
};
// iOS の BackHandler は何も発火しないため、購読するのは Android のときだけにする
const FxPreventBackInUntouchableMode: React.FC = () => {
  usePreventBackInUntouchableMode();
  return null;
};

const FxServicePatternMismatch: React.FC = () => {
  useServicePatternMismatch();
  return null;
};

const MainScreenEffects: React.FC = () => {
  const servicePatternDetectionEnabled = useAtomValue(
    servicePatternDetectionEnabledAtom
  );
  const rideLogEnabled = useAtomValue(rideLogEnabledAtom);
  return (
    <>
      <FxSimulationMode />
      <FxFirstStop />
      <FxTelemetrySender />
      <FxConsoleTelemetry />
      <FxTransitionHeaderState />
      <FxRefreshLeftStations />
      <FxRefreshStation />
      {!isClip() && (Platform.OS === 'ios' || Platform.OS === 'android') && (
        <EnabledImuArrival />
      )}
      {servicePatternDetectionEnabled && <FxServicePatternMismatch />}
      <FxEtaAnchor />
      <FxEtaFallback />
      <FxKeepAwake />
      <FxStartBackgroundLocationUpdates />
      {NEEDS_LOCATION_HEARTBEAT && <FxLocationHeartbeat />}
      <FxTTS />
      <FxUpdateLiveActivities />
      {rideLogEnabled && <FxRideRecorder />}
      {Platform.OS === 'android' && <FxUpdateWidget />}
      {Platform.OS === 'android' && <FxAndroidPictureInPicture />}
      {Platform.OS === 'android' && <FxPreventBackInUntouchableMode />}
    </>
  );
};

const MainScreen: React.FC = () => {
  const [isSelectBoundModalOpen, setIsSelectBoundModalOpen] = useState(false);

  const theme = useAtomValue(themeAtom);
  const isLEDTheme = useAtomValue(isLEDThemeAtom);
  const pictureInPictureActive = useAtomValue(pictureInPictureActiveAtom);

  const stations = useAtomValue(stationsAtom);
  const selectedDirection = useAtomValue(selectedDirectionAtom);
  const arrived = useAtomValue(arrivedAtom);
  const setStationState = useSetAtom(stationState);
  const leftStations = useAtomValue(leftStationsAtom);
  const bottomState = useAtomValue(bottomStateAtom);
  const setNavigationState = useSetAtom(navigationState);
  const setLineState = useSetAtom(lineState);
  const shadowEnabled = useAtomValue(imuShadowEnabledAtom);
  const { devOverlayEnabled, untouchableModeEnabled } =
    useAtomValue(tuningState);
  const portraitModeEnabled = useAtomValue(portraitModeEnabledAtom);

  const currentLine = useCurrentLine();
  const currentStation = useCurrentStation();
  const trainType = useCurrentTrainType();
  const nextStation = useNextStation();

  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  const screenDimensions = useAndroidScreenDimensions();

  // OS 側で orientation lock せず、物理的に portrait のときはコンテンツ側を 90deg
  // 回転して横長レイアウトを維持する。端末の回転ロック ON でも横表示を保てる。
  const landscapeKeepStyle = useMemo<ViewStyle>(() => {
    if (windowHeight <= windowWidth) {
      return StyleSheet.absoluteFill;
    }
    return {
      position: 'absolute',
      top: (windowHeight - windowWidth) / 2,
      left: (windowWidth - windowHeight) / 2,
      width: windowHeight,
      height: windowWidth,
      transform: [{ rotate: '90deg' }],
    };
  }, [windowWidth, windowHeight]);

  const { isYamanoteLine, isOsakaLoopLine, isMeijoLine } = useLoopLine();

  const [
    fetchStationsByLineGroupId,
    {
      loading: fetchStationsByLineGroupIdLoading,
      error: fetchStationsByLineGroupIdError,
    },
  ] = useLazyGraphQLQuery<
    GetLineGroupStationsData,
    GetLineGroupStationsVariables
  >(GET_LINE_GROUP_STATIONS);

  const [
    fetchStationsByLineId,
    {
      loading: fetchStationsByLineIdLoading,
      error: fetchStationsByLineIdError,
    },
  ] = useLazyGraphQLQuery<GetLineStationsData, GetLineStationsVariables>(
    GET_LINE_STATIONS
  );

  const [
    fetchTrainTypes,
    { loading: fetchTrainTypesLoading, error: fetchTrainTypesError },
  ] = useLazyGraphQLQuery<
    GetStationTrainTypesData,
    GetStationTrainTypesVariables
  >(GET_STATION_TRAIN_TYPES_LIGHT);

  const currentStationRef = useRef(currentStation);
  const stationsRef = useRef(stations);
  const navigation = useNavigation();

  // Activity再生成からの復帰などでスタックがMain単独になった場合に
  // SelectLineを履歴へ復元し、戻る操作でアプリが落ちないようにする
  useEnsureSelectLineInHistory();

  const handleCloseSelectBoundModal = useCallback(() => {
    setIsSelectBoundModalOpen(false);
  }, []);

  const handleTrainTypeSelect = useCallback(
    async (trainType: TrainType) => {
      if (trainType.groupId == null) return;
      const res = await fetchStationsByLineGroupId({
        variables: {
          lineGroupId: trainType.groupId,
        },
      });
      setStationState((prev) => ({
        ...prev,
        pendingStations: res.data?.lineGroupStations ?? [],
      }));
      setNavigationState((prev) => ({
        ...prev,
        pendingTrainType: trainType,
      }));
    },
    [fetchStationsByLineGroupId, setStationState, setNavigationState]
  );

  const hasTerminus = useMemo((): boolean => {
    if (
      (!currentLine || isYamanoteLine || isOsakaLoopLine || isMeijoLine) &&
      getIsLocal(trainType)
    ) {
      return false;
    }
    // INBOUND は最終駅、OUTBOUND は始発駅が終点。
    // 以前は OUTBOUND 側で stations.slice().reverse()[length-1] と書いていたが、
    // これは単に stations[0] と等価なので reverse 全配列コピーは丸ごと無駄だった。
    const terminusId =
      selectedDirection === 'INBOUND'
        ? stations[stations.length - 1]?.id
        : stations[0]?.id;
    if (terminusId == null) {
      return false;
    }

    const limit = Math.min(8, leftStations.length);
    for (let i = 0; i < limit; i++) {
      if (leftStations[i]?.id === terminusId) {
        return true;
      }
    }
    return false;
  }, [
    currentLine,
    isYamanoteLine,
    isOsakaLoopLine,
    isMeijoLine,
    selectedDirection,
    leftStations,
    stations,
    trainType,
  ]);

  const resetMainState = useResetMainState();
  const expireBusSearchTarget = useSetAtom(expireBusSearchTargetAtom);
  useEffect(() => {
    expireBusSearchTarget();
  }, [expireBusSearchTarget]);

  const { pause: pauseBottomTimer } = useUpdateBottomState();

  const transferStation = useMemo(
    () =>
      arrived && currentStation && !getIsPass(currentStation)
        ? currentStation
        : (nextStation ?? null),
    [arrived, nextStation, currentStation]
  );

  const stationsFromCurrentStation = useMemo(() => {
    if (!selectedDirection) {
      return [];
    }
    const currentStationIndex = getCurrentStationIndex(
      stationsRef.current,
      currentStationRef.current
    );
    return selectedDirection === 'INBOUND'
      ? stationsRef.current.slice(currentStationIndex)
      : stationsRef.current.slice(0, currentStationIndex + 1);
  }, [selectedDirection]);

  useEffect(() => {
    if (
      stationsFromCurrentStation.some(
        (s) => s.line?.lineType === LineType.Subway
      )
    ) {
      const subwayAlertDismissed = storage.getString(
        STORAGE_KEYS.SUBWAY_ALERT_DISMISSED
      );

      if (subwayAlertDismissed !== 'true') {
        showDialogWhilePresenting(
          STORAGE_KEYS.SUBWAY_ALERT_DISMISSED,
          translate('subwayAlertTitle'),
          translate('subwayAlertText'),
          [
            {
              text: translate('doNotShowAgain'),
              style: 'checkbox',
              onPress: (): void => {
                storage.set(STORAGE_KEYS.SUBWAY_ALERT_DISMISSED, 'true');
              },
            },
            { text: 'OK' },
          ]
        );
      }
    }
  }, [stationsFromCurrentStation]);

  const isHoliday = useMemo(() => getIsHoliday(new Date()), []);

  useEffect(() => {
    // 土休日通過
    const holidayNoticeDismissed = storage.getString(
      STORAGE_KEYS.HOLIDAY_ALERT_DISMISSED
    );
    if (
      stationsFromCurrentStation.some(
        (s) => s.stopCondition === StopCondition.Weekday
      ) &&
      isHoliday &&
      holidayNoticeDismissed !== 'true'
    ) {
      showDialogWhilePresenting(
        STORAGE_KEYS.HOLIDAY_ALERT_DISMISSED,
        translate('notice'),
        translate('holidayNotice'),
        [
          {
            text: translate('doNotShowAgain'),
            style: 'checkbox',
            onPress: (): void => {
              storage.set(STORAGE_KEYS.HOLIDAY_ALERT_DISMISSED, 'true');
            },
          },
          { text: 'OK' },
        ]
      );
    }

    // 平日通過
    const weekdayNoticeDismissed = storage.getString(
      STORAGE_KEYS.WEEKDAY_ALERT_DISMISSED
    );

    if (
      stationsFromCurrentStation.some(
        (s) => s.stopCondition === StopCondition.Holiday
      ) &&
      !isHoliday &&
      weekdayNoticeDismissed !== 'true'
    ) {
      showDialogWhilePresenting(
        STORAGE_KEYS.WEEKDAY_ALERT_DISMISSED,
        translate('notice'),
        translate('weekdayNotice'),
        [
          {
            text: translate('doNotShowAgain'),
            style: 'checkbox',
            onPress: (): void => {
              storage.set(STORAGE_KEYS.WEEKDAY_ALERT_DISMISSED, 'true');
            },
          },
          { text: 'OK' },
        ]
      );
    }

    // 一部通過
    const partiallyPassNoticeDismissed = storage.getString(
      STORAGE_KEYS.PARTIALLY_PASS_ALERT_DISMISSED
    );
    if (
      stationsFromCurrentStation.findIndex(
        (s) => s.stopCondition === StopCondition.Partial
      ) !== -1 &&
      partiallyPassNoticeDismissed !== 'true'
    ) {
      showDialogWhilePresenting(
        STORAGE_KEYS.PARTIALLY_PASS_ALERT_DISMISSED,
        translate('notice'),
        translate('partiallyPassNotice'),
        [
          {
            text: translate('doNotShowAgain'),
            style: 'checkbox',
            onPress: (): void => {
              storage.set(STORAGE_KEYS.PARTIALLY_PASS_ALERT_DISMISSED, 'true');
            },
          },
          { text: 'OK' },
        ]
      );
    }
  }, [stationsFromCurrentStation, isHoliday]);

  const transferLines = useTransferLines();

  const isTypeWillChange = useTypeWillChange();
  const shouldHideTypeChange = useShouldHideTypeChange();

  const updateBottomState = useCallback((): void => {
    pauseBottomTimer();
    setNavigationState((prev) => {
      if (prev.bottomState === 'LINE' && transferLines.length) {
        return {
          ...prev,
          bottomState: 'TRANSFER',
        };
      }

      if (
        prev.bottomState === 'LINE' &&
        !transferLines.length &&
        isTypeWillChange &&
        !shouldHideTypeChange
      ) {
        return {
          ...prev,
          bottomState: 'TYPE_CHANGE',
        };
      }

      if (prev.bottomState === 'TRANSFER') {
        if (isTypeWillChange && !shouldHideTypeChange) {
          return {
            ...prev,
            bottomState: 'TYPE_CHANGE',
          };
        }
      }

      return {
        ...prev,
        bottomState: 'LINE',
      };
    });
  }, [
    pauseBottomTimer,
    setNavigationState,
    isTypeWillChange,
    shouldHideTypeChange,
    transferLines.length,
  ]);

  useEffect(() => {
    return navigation.addListener('beforeRemove', resetMainState);
  }, [navigation, resetMainState]);

  useEffect(() => {
    const f = async (): Promise<void> => {
      const warningDismissed = storage.getString(
        STORAGE_KEYS.ALWAYS_PERMISSION_NOT_GRANTED_WARNING_DISMISSED
      );
      // NOTE: フォアグラウンドも許可しない設定の場合はそもそもオートモード前提で使われていると思うので警告は不要
      const fgPermStatus = await Location.getForegroundPermissionsAsync();
      if (!fgPermStatus.granted) {
        return;
      }

      const bgPermStatus = await Location.getBackgroundPermissionsAsync();
      if (warningDismissed !== 'true' && !bgPermStatus?.granted && !isClip()) {
        showDialogWhilePresenting(
          STORAGE_KEYS.ALWAYS_PERMISSION_NOT_GRANTED_WARNING_DISMISSED,
          translate('announcementTitle'),
          translate('alwaysPermissionNotGrantedAlertText'),
          [
            {
              text: translate('doNotShowAgain'),
              style: 'checkbox',
              onPress: (): void => {
                storage.set(
                  STORAGE_KEYS.ALWAYS_PERMISSION_NOT_GRANTED_WARNING_DISMISSED,
                  'true'
                );
              },
            },
            {
              text: 'OK',
              onPress: async () => {
                try {
                  const { status } =
                    await Location.requestBackgroundPermissionsAsync();
                  if (status === 'granted') {
                    await requestIgnoreBatteryOptimizationsAndroid();
                  }
                } catch (_error) {
                  showDialog(
                    translate('errorTitle'),
                    translate('failedToRequestPermission'),
                    [{ text: 'OK' }]
                  );
                }
              },
            },
          ]
        );
      }

      if (Platform.OS === 'android' && bgPermStatus.granted) {
        const { status: bgStatus } =
          await Location.getBackgroundPermissionsAsync();
        const dozeAlertDismissed = storage.getString(
          STORAGE_KEYS.DOZE_CONFIRMED
        );
        if (bgStatus === 'granted' && dozeAlertDismissed !== 'true') {
          showDialogWhilePresenting(
            STORAGE_KEYS.DOZE_CONFIRMED,
            translate('announcementTitle'),
            translate('dozeAlertText'),
            [
              {
                text: translate('doNotShowAgain'),
                style: 'checkbox',
                onPress: (): void => {
                  storage.set(STORAGE_KEYS.DOZE_CONFIRMED, 'true');
                },
              },
              {
                text: 'OK',
                onPress: async () => {
                  try {
                    await Linking.openSettings();
                  } catch (_error) {
                    showDialog(
                      translate('announcementTitle'),
                      translate('failedToOpenSettings'),
                      [{ text: 'OK' }]
                    );
                  }
                },
              },
            ]
          );
        }
      }
    };
    f();
  }, []);

  const changeOperatingLine = useCallback(
    async (selectedStation: Station) => {
      const selectedLine = selectedStation.line;
      if (!selectedStation.id || !selectedLine?.id) {
        return;
      }

      setIsSelectBoundModalOpen(true);

      // 駅一覧と種別一覧は互いに独立したクエリなので並列で取得する
      const [{ data }, fetchedTrainTypesData] = await Promise.all([
        fetchStationsByLineId({
          variables: { lineId: selectedLine.id, stationId: selectedStation.id },
        }),
        fetchTrainTypes({
          variables: {
            stationId: selectedStation.id as number,
          },
        }),
      ]);
      const trainTypes = fetchedTrainTypesData.data?.stationTrainTypes ?? [];

      setNavigationState((prev) => ({
        ...prev,
        pendingTrainType: null,
        fetchedTrainTypes: trainTypes,
      }));
      setLineState((prev) => ({ ...prev, pendingLine: selectedLine }));
      setStationState((prev) => ({
        ...prev,
        pendingStation: selectedStation,
        pendingStations: data?.lineStations ?? [],
      }));
    },
    [
      setStationState,
      setLineState,
      fetchStationsByLineId,
      setNavigationState,
      fetchTrainTypes,
    ]
  );

  const handleTransferPress = useCallback(
    (selectedStation?: Station) => {
      if (untouchableModeEnabled) {
        return;
      }

      if (!selectedStation) {
        updateBottomState();
        return;
      }

      const targetLine = selectedStation.line;

      showDialog(
        translate('confirmChangeLineTitle', {
          lineName:
            (isJapanese ? targetLine?.nameShort : targetLine?.nameRoman) ?? '',
        }),
        translate('confirmChangeLineText', {
          currentLineName:
            (isJapanese ? currentLine?.nameShort : currentLine?.nameRoman) ??
            '',
          lineName:
            (isJapanese ? targetLine?.nameShort : targetLine?.nameRoman) ?? '',
        }),
        [
          {
            text: translate('cancel'),
            style: 'cancel',
          },
          {
            text: 'OK',
            onPress: () => {
              changeOperatingLine(selectedStation);
            },
          },
        ],
        {
          lineSymbol: targetLine
            ? {
                image: getLineSymbolImage(targetLine, false)?.signPath,
                color: targetLine.color ?? undefined,
              }
            : undefined,
        }
      );
    },
    [
      currentLine,
      untouchableModeEnabled,
      changeOperatingLine,
      updateBottomState,
    ]
  );

  const inner = useMemo(() => {
    switch (bottomState) {
      case 'LINE':
        return <LineBoard hasTerminus={hasTerminus} />;
      case 'TRANSFER':
        if (!transferStation) {
          return null;
        }
        if (theme === APP_THEME.YAMANOTE || theme === APP_THEME.JO) {
          return (
            <TransfersYamanote
              onPress={handleTransferPress}
              station={transferStation}
            />
          );
        }

        return <Transfers theme={theme} onPress={handleTransferPress} />;
      case 'TYPE_CHANGE':
        return <TypeChangeNotify />;
      default:
        return <></>;
    }
  }, [bottomState, handleTransferPress, hasTerminus, theme, transferStation]);

  // 運転路線の切り替え確認で OK を押すと pendingLine/pendingStations が積まれ、
  // 方面選択のモーダルで確定させる。どのレイアウトを返しても切り替えが完了する
  // よう、レイアウトごとの return すべてでこの要素を描画する。
  const selectBoundModal = (
    <SelectBoundModal
      visible={isSelectBoundModalOpen}
      onClose={handleCloseSelectBoundModal}
      onBoundSelect={handleCloseSelectBoundModal}
      onTrainTypeSelect={handleTrainTypeSelect}
      loading={
        fetchStationsByLineGroupIdLoading ||
        fetchStationsByLineIdLoading ||
        fetchTrainTypesLoading
      }
      error={
        fetchStationsByLineGroupIdError ||
        fetchStationsByLineIdError ||
        fetchTrainTypesError ||
        null
      }
    />
  );

  // 本番では利用者が有効にした記録パネルだけを表示する。
  const shadowPanel =
    !isDevApp &&
    shadowEnabled &&
    !isClip() &&
    (Platform.OS === 'ios' || Platform.OS === 'android') ? (
      <ScrollView
        key="imu-shadow-recorder"
        style={{
          display: pictureInPictureActive ? 'none' : 'flex',
          position: 'absolute',
          top: '10%',
          right: 8,
          width: '68%',
          maxHeight: '80%',
        }}
      >
        <ImuShadowPanel />
      </ScrollView>
    ) : null;

  if (pictureInPictureActive) {
    return (
      <>
        <MainScreenEffects />
        <AndroidPictureInPictureView />
        {shadowPanel}
      </>
    );
  }

  // 正方形は回転せずC案を表示し、タップでB案へ切り替える。
  // #6204 の縦画面切替は正方形以外で従来どおり設定に従う。
  const runningLayout = getRunningLayout(
    windowWidth,
    windowHeight,
    portraitModeEnabled,
    screenDimensions
  );
  if (runningLayout === 'square') {
    return (
      <>
        <MainScreenEffects />
        <SquareMain onTransferPress={handleTransferPress} />
        {isDevApp && devOverlayEnabled && <DevOverlay unrotated />}
        {shadowPanel}
        {selectBoundModal}
      </>
    );
  }

  // ポートレートモード有効時、端末が縦向きの間は路線テーマに依存しない
  // 縦画面最適化レイアウトへ切り替える(横向きに戻すと通常表示)。
  // 配色は操作系画面と同じライト/ダークの設定に追従する。
  if (runningLayout === 'portrait') {
    return (
      <>
        <MainScreenEffects />
        <PortraitMain
          onPress={updateBottomState}
          onTransferPress={handleTransferPress}
        />
        {/* 回転ラッパーの外＝画面の向きのまま描画されるので unrotated を渡す */}
        {isDevApp && devOverlayEnabled && <DevOverlay unrotated />}
        {shadowPanel}
        {selectBoundModal}
      </>
    );
  }

  if (isLEDTheme) {
    return (
      <>
        <MainScreenEffects />
        <View style={landscapeKeepStyle}>
          <Header />
          <LineBoard hasTerminus={hasTerminus} />
        </View>
        {shadowPanel}
        {/* 回転しているビューの外に置いて正立させる(案A) */}
        <PortraitModePrompt />
      </>
    );
  }

  // ライトウェイト(コードネーム: 低消費電力)テーマは乗換路線と到着予測を
  // ヘッダーと停車駅ストリップ自身が持つため、タップでの下段切り替えを行わない。
  // 画面の再描画を増やさないという狙いのほか、下段に差し込まれる乗換案内・
  // 種別変更通知が白地前提の配色で、純黒の上では読めないという事情もある。
  if (theme === APP_THEME.LOW_POWER) {
    return (
      <>
        <MainScreenEffects />
        <View
          style={[
            landscapeKeepStyle,
            { backgroundColor: LOW_POWER_THEME_COLORS.background },
          ]}
        >
          <Header />
          <LineBoard hasTerminus={hasTerminus} />
        </View>

        {/* 回転ラッパーの外に置いているので unrotated を渡す */}
        {isDevApp && devOverlayEnabled && <DevOverlay unrotated />}
        {shadowPanel}
        {/* 回転しているビューの外に置いて正立させる(案A) */}
        <PortraitModePrompt />
      </>
    );
  }

  return (
    <>
      <MainScreenEffects />
      <View style={landscapeKeepStyle}>
        <Pressable
          style={[
            StyleSheet.absoluteFill,
            theme === APP_THEME.E231 && { backgroundColor: '#E6E6E6' },
            // E131系風の路線図エリアは灰色でなく、わずかに青みのある白地
            theme === APP_THEME.E131 && { backgroundColor: '#F0F4F6' },
            theme === APP_THEME.JR_315 && { backgroundColor: '#fff' },
          ]}
          onPress={updateBottomState}
        >
          <Header />
          {inner}
        </Pressable>

        {isDevApp && devOverlayEnabled && <DevOverlay />}
      </View>
      {shadowPanel}

      {/* 回転しているビューの外に置いて正立させる(案A) */}
      <PortraitModePrompt />

      {selectBoundModal}
    </>
  );
};

export default React.memo(MainScreen);
