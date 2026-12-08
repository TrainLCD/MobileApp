import { useActionSheet } from '@expo/react-native-action-sheet';
import { StackActions, useNavigation } from '@react-navigation/native';
import { File } from 'expo-file-system';
import * as Haptics from 'expo-haptics';
import { addScreenshotListener } from 'expo-screen-capture';
import { useAtom, useAtomValue, useSetAtom } from 'jotai';
import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Linking, Platform, StyleSheet, View } from 'react-native';
import { LongPressGestureHandler, State } from 'react-native-gesture-handler';
import Share from 'react-native-share';
import ViewShot, { type ViewShotRef } from 'react-native-view-shot';
import {
  RunningSettingsContext,
  RunningSettingsVisibleContext,
} from '~/providers/RunningSettingsContext';
import { resolvedAppColorsAtom } from '~/store/atoms/colorScheme';
import reportModalVisibleAtom from '~/store/atoms/reportModal';
import { telemetryEnabledAtom } from '~/store/atoms/telemetry';
import tuningState from '~/store/atoms/tuning';
import { getActionSheetColorOptions } from '~/utils/actionSheetColors';
import { showDialog } from '~/utils/dialogPresentation';
import { isDevApp } from '~/utils/isDevApp';
import { isBusLine } from '~/utils/line';
import { getSettingsThemes } from '~/utils/theme';
import {
  ALL_AVAILABLE_LANGUAGES,
  APP_STORE_URL,
  AUTO_THEME_GRADIENT_COLORS,
  GOOGLE_PLAY_URL,
  IN_USE_COLOR_MAP,
  LONG_PRESS_DURATION,
  parenthesisRegexp,
  STORAGE_KEYS,
} from '../constants';
import {
  useAndroidWearable,
  useAppleWatch,
  useCachedInitAnonymousUser,
  useCheckStoreVersion,
  useCurrentLine,
  useFeedback,
  useIsAppActive,
  useWarningInfo,
  useWrongDirectionDetectorEffect,
} from '../hooks';
import { useManualCurrentStation } from '../hooks/useManualCurrentStation';
import { useTrainTypeModal } from '../hooks/useTrainTypeModal';
import { storage } from '../lib/storage';
import { THEME_PREFERENCE, type ThemePreference } from '../models/Theme';
import { portraitModeEnabledAtom } from '../store/atoms/display';
import navigationState, {
  autoModeEnabledAtom,
  isAppLatestAtom,
} from '../store/atoms/navigation';
import notifyState from '../store/atoms/notify';
import {
  pictureInPictureActiveAtom,
  pictureInPictureAtom,
  pictureInPictureEnabledAtom,
} from '../store/atoms/pictureInPicture';
import speechState from '../store/atoms/speech';
import { selectedBoundAtom } from '../store/atoms/station';
import { themePreferenceAtom } from '../store/atoms/theme';
import { isJapanese, translate } from '../translation';
import NewReportModal from './NewReportModal';
import { SelectBoundSettingListModal } from './SelectBoundSettingListModal';
import { ThemeListModal } from './ThemeListModal';
import { TrainTypeListModal } from './TrainTypeListModal';
import WarningPanel from './WarningPanel';

type Props = {
  children: React.ReactNode;
};

// PermittedLayout 本体から切り離したレンダーレスの副作用ホスト。
// useWrongDirectionDetectorEffect は locationAtom を、useAppleWatch /
// useAndroidWearable は駅状態を購読するため、本体に置くと位置更新のたびに
// レイアウト全体が再レンダーされてしまう。
const FxAppleWatchInner: React.FC = () => {
  useAppleWatch();
  return null;
};
const FxAndroidWearableInner: React.FC = () => {
  useAndroidWearable();
  return null;
};
const FxCheckStoreVersion: React.FC = () => {
  useCheckStoreVersion();
  return null;
};
const FxWrongDirectionDetector: React.FC = () => {
  // 逆方向検知ロジックの計算を 1 箇所だけで実行し、結果は atom 経由で他のフックに配る。
  // useRefreshStation / useWarningInfo から個別に呼ぶと位置更新ごとに getDistance と
  // state 更新が二重に走ってバッテリーを余計に消費するため、ここに集約している。
  useWrongDirectionDetectorEffect();
  return null;
};

const PermittedLayoutEffects: React.FC = () => {
  // 高頻度購読のフックをホスト自身で呼ぶと、その再レンダーが sibling の
  // ウェアラブル子コンポーネントへも伝播するため、1 フック = 1 コンポーネントで分離する。
  // ウェアラブル連携は各プラットフォーム専用。対象外の OS では
  // メッセージ組み立て（毎tickの派生計算）ごとマウントしない。
  return (
    <>
      <FxCheckStoreVersion />
      <FxWrongDirectionDetector />
      {Platform.OS === 'ios' && <FxAppleWatchInner />}
      {Platform.OS === 'android' && <FxAndroidWearableInner />}
    </>
  );
};

const PermittedLayout: React.FC<Props> = ({ children }: Props) => {
  const selectedBound = useAtomValue(selectedBoundAtom);
  const { untouchableModeEnabled, devOverlayEnabled } =
    useAtomValue(tuningState);
  const autoModeEnabled = useAtomValue(autoModeEnabledAtom);
  const isAppLatest = useAtomValue(isAppLatestAtom);
  const setNavigation = useSetAtom(navigationState);
  const setSpeech = useSetAtom(speechState);
  const setNotify = useSetAtom(notifyState);
  const setPictureInPicture = useSetAtom(pictureInPictureAtom);
  const setPortraitModeEnabled = useSetAtom(portraitModeEnabledAtom);
  const pictureInPictureEnabled = useAtomValue(pictureInPictureEnabledAtom);
  const pictureInPictureActive = useAtomValue(pictureInPictureActiveAtom);
  const isAppActive = useIsAppActive();
  const setTuning = useSetAtom(tuningState);
  const [themePreference, setThemePreference] = useAtom(themePreferenceAtom);
  const [reportModalShow, setReportModalShow] = useAtom(reportModalVisibleAtom);
  const [sendingReport, setSendingReport] = useState(false);
  const [screenShotBase64, setScreenShotBase64] = useState('');
  const [isThemeListModalVisible, setIsThemeListModalVisible] = useState(false);
  const pendingThemeListModalRef = useRef(false);

  const user = useCachedInitAnonymousUser();
  const currentLine = useCurrentLine();
  const navigation = useNavigation();
  const { showActionSheetWithOptions } = useActionSheet();
  // アクションシートは車内再現(走行画面)とは別レイヤーの一時的なUIなので、
  // 走行画面から開いた場合も配色設定に追従させる。走行画面はProviderの
  // 外側にあるため、モーダル本体と同じくatomを直接購読する。
  const actionSheetColors = useAtomValue(resolvedAppColorsAtom);
  const { sendReport } = useFeedback(user);
  const { warningInfo, clearWarningInfo } = useWarningInfo();
  const {
    isSettingListModalOpen,
    isTrainTypeModalVisible,
    trainTypeName,
    trainTypeColor,
    trainTypeSelectLoading,
    fetchTrainTypesLoading,
    trainTypeDisabled,
    trainTypeModalLine,
    openSettingListModal,
    closeSettingListModal,
    handleTrainTypePress,
    handleSettingListCloseAnimationEnd,
    closeTrainTypeModal,
    handleTrainTypeModalSelect,
  } = useTrainTypeModal();

  const shareObservations = useAtomValue(telemetryEnabledAtom);
  const { selectableStations, selectStation, chooseObservedStation } =
    useManualCurrentStation();

  const viewShotRef = useRef<ViewShotRef>(null);

  const styles = StyleSheet.create({
    container: { width: '100%', height: '100%' },
  });

  const themeOptions = useMemo(() => getSettingsThemes(), []);

  const themeLabel = useMemo(() => {
    const found = themeOptions.find((t) => t.value === themePreference);
    return found?.label ?? translate('autoTheme');
  }, [themeOptions, themePreference]);

  const themeRowColor = useMemo(() => {
    if (themePreference === THEME_PREFERENCE.AUTO) {
      return AUTO_THEME_GRADIENT_COLORS[0];
    }
    return IN_USE_COLOR_MAP[themePreference as keyof typeof IN_USE_COLOR_MAP];
  }, [themePreference]);

  const handleThemePress = useCallback(() => {
    pendingThemeListModalRef.current = true;
    closeSettingListModal();
  }, [closeSettingListModal]);

  const handleSettingListClose = useCallback(() => {
    handleSettingListCloseAnimationEnd();
    if (pendingThemeListModalRef.current) {
      pendingThemeListModalRef.current = false;
      setIsThemeListModalVisible(true);
    }
  }, [handleSettingListCloseAnimationEnd]);

  const handleThemeListClose = useCallback(() => {
    setIsThemeListModalVisible(false);
  }, []);

  const handleThemeSelect = useCallback(
    async (preference: ThemePreference) => {
      setIsThemeListModalVisible(false);
      if (preference === themePreference) {
        return;
      }
      try {
        storage.set(STORAGE_KEYS.THEME_PREFERENCE, preference);
        setThemePreference(preference);
      } catch (err) {
        console.error(err);
        showDialog(
          translate('errorTitle'),
          translate('failedToSavePreference')
        );
      }
    },
    [setThemePreference, themePreference]
  );

  const handleReport = useCallback(async () => {
    const captureError = (err: unknown) => {
      console.error(err);
      showDialog(translate('errorTitle'), String(err));
    };

    if (!isAppLatest) {
      const appStoreUrl = Platform.select({
        ios: APP_STORE_URL,
        android: GOOGLE_PLAY_URL,
      });

      if (!appStoreUrl) {
        return;
      }

      showDialog(
        translate('announcementTitle'),
        translate('updateRequiredForReport'),
        [
          {
            text: translate('updateApp'),
            style: 'destructive',
            onPress: async () => {
              try {
                await Linking.openURL(appStoreUrl);
              } catch (err) {
                captureError(err);
              }
            },
          },
          {
            text: translate('cancel'),
            style: 'cancel',
          },
        ]
      );
      return;
    }

    const viewShotCapture = viewShotRef.current?.capture;
    if (!viewShotCapture) {
      return;
    }

    try {
      const capturedURI = await viewShotCapture();
      const file = new File(capturedURI);
      // ViewShot が書き出した一時ファイルは base64 へ読み出した時点で用済み。
      // 消さないとフルスクリーン画像がキャッシュ領域に溜まり続ける。
      // 読み出しに失敗した場合も残さないよう finally で消す
      let base64: string;
      try {
        base64 = await file.base64();
      } finally {
        try {
          file.delete();
        } catch {}
      }
      setScreenShotBase64(base64);
      setReportModalShow(true);
    } catch (err) {
      captureError(err);
    }
  }, [isAppLatest, setReportModalShow]);

  const handleShare = useCallback(async () => {
    const captureError = (err: unknown) => {
      console.error(err);
      if (err instanceof Error && err.message === 'User did not share') {
        return;
      }
      showDialog(`${translate('couldntShare')} ${err}`);
    };

    const viewShotCapture = viewShotRef.current?.capture;
    if (!viewShotCapture || !currentLine) {
      return;
    }

    try {
      const capturedURI = await viewShotCapture();
      const file = new File(capturedURI);
      // 読み出し済みの一時ファイルを残さない(フィードバック送信側と同様)。
      // 読み出しに失敗した場合も残さないよう finally で消す
      let base64: string;
      try {
        base64 = await file.base64();
      } finally {
        try {
          file.delete();
        } catch {}
      }
      // ViewShot の出力は PNG (options.format)。下の type と合わせて image/png で統一する。
      // 以前は jpeg を名乗っており、実データと MIME が食い違っていた
      const urlString = `data:image/png;base64,${base64}`;

      const line = (
        isJapanese ? currentLine.nameShort : currentLine.nameRoman
      )?.replace(parenthesisRegexp, '');
      const message = translate('rideShareMessage', { line: String(line) });
      const options = {
        title: 'TrainLCD',
        message,
        url: urlString,
        type: 'image/png',
      };
      await Share.open(options).catch(console.warn);
    } catch (err) {
      captureError(err);
    }
  }, [currentLine]);

  const onLongPress = useCallback(
    async ({
      nativeEvent,
    }: {
      nativeEvent: {
        state: State;
      };
    }) => {
      if (
        !selectedBound ||
        nativeEvent.state !== State.ACTIVE ||
        untouchableModeEnabled
      ) {
        return;
      }

      try {
        await Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
      } catch (err) {
        console.error(err);
        showDialog(translate('errorTitle'), String(err));
        return;
      }

      const actions =
        Platform.select({
          ios: [
            {
              label: translate('back'),
              handler: () => {
                navigation.dispatch(
                  StackActions.replace('MainStack', {
                    screen: 'SelectLine',
                  })
                );
              },
            },
            {
              label: translate('share'),
              handler: handleShare,
            },
            {
              label: translate('report'),
              handler: handleReport,
            },
          ],
          android: [
            {
              label: translate('share'),
              handler: handleShare,
            },
            {
              label: translate('report'),
              handler: handleReport,
            },
          ],
        }) ?? [];

      actions.push({
        label: translate('settings'),
        handler: openSettingListModal,
      });

      if (isDevApp) {
        actions.push({
          label: translate(
            devOverlayEnabled ? 'hideDevOverlay' : 'showDevOverlay'
          ),
          handler: async () => {
            const prevValue = devOverlayEnabled;
            const nextValue = !devOverlayEnabled;
            setTuning((prev) => ({
              ...prev,
              devOverlayEnabled: nextValue,
            }));
            try {
              storage.set(STORAGE_KEYS.DEV_OVERLAY_ENABLED, String(nextValue));
            } catch (error) {
              console.error(error);
              setTuning((prev) => ({
                ...prev,
                devOverlayEnabled: prevValue,
              }));
              showDialog(
                translate('errorTitle'),
                translate('failedToSavePreference')
              );
            }
          },
        });
      }

      const options = [
        ...actions.map((action) => action.label),
        translate('cancel'),
      ];

      showActionSheetWithOptions(
        {
          options,
          destructiveButtonIndex: Platform.OS === 'ios' ? 0 : undefined,
          cancelButtonIndex: options.length - 1,
          ...getActionSheetColorOptions(actionSheetColors),
        },
        (buttonIndex) => {
          if (buttonIndex == null || buttonIndex >= actions.length) {
            return;
          }
          void actions[buttonIndex]?.handler();
        }
      );
    },
    [
      actionSheetColors,
      devOverlayEnabled,
      handleReport,
      handleShare,
      navigation,
      openSettingListModal,
      selectedBound,
      setTuning,
      showActionSheetWithOptions,
      untouchableModeEnabled,
    ]
  );

  useEffect(() => {
    const loadSettings = () => {
      const themePreferenceKey = storage.getString(
        STORAGE_KEYS.THEME_PREFERENCE
      );
      const prevThemeKey = storage.getString(STORAGE_KEYS.PREVIOUS_THEME);
      const enabledLanguagesStr = storage.getString(
        STORAGE_KEYS.ENABLED_LANGUAGES
      );
      const speechEnabledStr = storage.getString(STORAGE_KEYS.SPEECH_ENABLED);
      const bgTTSEnabledStr = storage.getString(STORAGE_KEYS.BG_TTS_ENABLED);
      const ttsEnabledLanguagesStr = storage.getString(
        STORAGE_KEYS.TTS_ENABLED_LANGUAGES
      );
      const telemetryEnabledStr = storage.getString(
        STORAGE_KEYS.TELEMETRY_ENABLED
      );
      const devOverlayEnabledStr = storage.getString(
        STORAGE_KEYS.DEV_OVERLAY_ENABLED
      );
      const headerTransitionIntervalStr = storage.getString(
        STORAGE_KEYS.HEADER_TRANSITION_INTERVAL
      );
      const headerTransitionDelayStr = storage.getString(
        STORAGE_KEYS.HEADER_TRANSITION_DELAY
      );
      const bottomTransitionIntervalStr = storage.getString(
        STORAGE_KEYS.BOTTOM_TRANSITION_INTERVAL
      );
      const untouchableModeEnabledStr = storage.getString(
        STORAGE_KEYS.UNTOUCHABLE_MODE_ENABLED
      );
      const wrongDirectionNotifyEnabledStr = storage.getString(
        STORAGE_KEYS.WRONG_DIRECTION_NOTIFY_ENABLED
      );
      const pictureInPictureEnabledStr = storage.getString(
        STORAGE_KEYS.PICTURE_IN_PICTURE_ENABLED
      );
      const portraitModeEnabledStr = storage.getString(
        STORAGE_KEYS.PORTRAIT_MODE_ENABLED
      );
      // NOTE: powerSavingLocationEnabledAtom はここでは復元しない。effect復元だと
      // 継続測位がデフォルト精度で一度起動してから再起動されるため、
      // atom定義側(store/atoms/battery.ts)でMMKVから同期的に初期値を確定している。

      if (themePreferenceKey) {
        setThemePreference(themePreferenceKey as ThemePreference);
      } else if (prevThemeKey) {
        // 既存ユーザーの移行: 明示的に選択していたテーマを維持
        setThemePreference(prevThemeKey as ThemePreference);
        storage.set(STORAGE_KEYS.THEME_PREFERENCE, prevThemeKey);
      }
      if (enabledLanguagesStr) {
        setNavigation((prev) => ({
          ...prev,
          enabledLanguages:
            JSON.parse(enabledLanguagesStr) || ALL_AVAILABLE_LANGUAGES,
        }));
      }
      if (speechEnabledStr) {
        setSpeech((prev) => ({
          ...prev,
          enabled: speechEnabledStr === 'true',
        }));
      }
      if (bgTTSEnabledStr) {
        setSpeech((prev) => ({
          ...prev,
          backgroundEnabled: bgTTSEnabledStr === 'true',
        }));
      }
      if (ttsEnabledLanguagesStr) {
        try {
          const parsedLanguages = JSON.parse(ttsEnabledLanguagesStr) as Array<
            'JA' | 'EN'
          >;
          const hasJapanese = parsedLanguages.includes('JA');
          const hasEnglish = parsedLanguages.includes('EN');
          if (hasJapanese || hasEnglish) {
            const normalizedLanguages = [
              ...(hasJapanese ? (['JA'] as const) : []),
              ...(hasEnglish ? (['EN'] as const) : []),
            ];
            setSpeech((prev) => ({
              ...prev,
              ttsEnabledLanguages: normalizedLanguages,
            }));
          }
        } catch (error) {
          console.error('Failed to parse TTS enabled languages:', error);
        }
      }
      if (telemetryEnabledStr) {
        setTuning((prev) => ({
          ...prev,
          telemetryEnabled: telemetryEnabledStr === 'true',
        }));
      }
      if (devOverlayEnabledStr) {
        setTuning((prev) => ({
          ...prev,
          devOverlayEnabled: devOverlayEnabledStr === 'true',
        }));
      }
      if (headerTransitionIntervalStr) {
        const parsed = Number(headerTransitionIntervalStr);
        if (!Number.isNaN(parsed)) {
          setTuning((prev) => ({
            ...prev,
            headerTransitionInterval: parsed,
          }));
        }
      }
      if (headerTransitionDelayStr) {
        const parsed = Number(headerTransitionDelayStr);
        if (!Number.isNaN(parsed)) {
          setTuning((prev) => ({
            ...prev,
            headerTransitionDelay: parsed,
          }));
        }
      }
      if (bottomTransitionIntervalStr) {
        const parsed = Number(bottomTransitionIntervalStr);
        if (!Number.isNaN(parsed)) {
          setTuning((prev) => ({
            ...prev,
            bottomTransitionInterval: parsed,
          }));
        }
      }
      if (untouchableModeEnabledStr) {
        setTuning((prev) => ({
          ...prev,
          untouchableModeEnabled: untouchableModeEnabledStr === 'true',
        }));
      }
      if (wrongDirectionNotifyEnabledStr) {
        setNotify((prev) => ({
          ...prev,
          wrongDirectionNotifyEnabled:
            wrongDirectionNotifyEnabledStr === 'true',
        }));
      }
      if (pictureInPictureEnabledStr) {
        setPictureInPicture((prev) => ({
          ...prev,
          enabled: pictureInPictureEnabledStr === 'true',
        }));
      }
      if (portraitModeEnabledStr) {
        setPortraitModeEnabled(portraitModeEnabledStr === 'true');
      }
    };

    loadSettings();
  }, [
    setNavigation,
    setSpeech,
    setTuning,
    setThemePreference,
    setNotify,
    setPictureInPicture,
    setPortraitModeEnabled,
  ]);

  useEffect(() => {
    const { remove } = addScreenshotListener(() => {
      if (selectedBound) {
        clearWarningInfo();
      }
    });

    return remove;
  }, [clearWarningInfo, selectedBound]);

  const toggleAutoModeEnabled = useCallback(() => {
    setNavigation((prev) => ({
      ...prev,
      autoModeEnabled: !prev.autoModeEnabled,
    }));
  }, [setNavigation]);

  const handleNewReportModalClose = useCallback(() => {
    setScreenShotBase64('');
    setReportModalShow(false);
  }, [setReportModalShow]);

  const handleReportSend = useCallback(
    (description: string) => {
      if (!description.trim().length) {
        showDialog(translate('errorTitle'), translate('feedbackEmpty'));
        return;
      }

      showDialog(
        translate('announcementTitle'),
        translate('reportConfirmText'),
        [
          {
            text: translate('agree'),
            style: 'destructive',
            onPress: async () => {
              setSendingReport(true);
              try {
                await sendReport({
                  reportType: 'feedback',
                  description: description.trim(),
                  screenShotBase64,
                });
                setSendingReport(false);
                showDialog(
                  translate('announcementTitle'),
                  translate('reportSuccessText')
                );
                handleNewReportModalClose();
              } catch (err) {
                console.error(err);
                setSendingReport(false);
                showDialog(translate('errorTitle'), translate('reportError'));
              }
            },
          },
          {
            text: translate('disagree'),
            style: 'cancel',
          },
        ]
      );
    },
    [handleNewReportModalClose, screenShotBase64, sendReport]
  );

  // PiP を有効にしている場合、バックグラウンド(PiP 表示含む)へ移行した際は
  // トーストが PiP ウィンドウへ写り込んでしまうため非表示にする。
  // PiP 無効時はそもそも写り込まないので、通常どおり表示し続ける。
  const hideWarningForPictureInPicture =
    pictureInPictureEnabled && (pictureInPictureActive || !isAppActive);

  const warningPanel =
    !hideWarningForPictureInPicture &&
    warningInfo?.text &&
    warningInfo?.level ? (
      <WarningPanel
        onPress={clearWarningInfo}
        text={warningInfo.text}
        warningLevel={warningInfo.level}
      />
    ) : null;

  return (
    <ViewShot ref={viewShotRef} options={{ format: 'png' }}>
      <PermittedLayoutEffects />
      <LongPressGestureHandler
        onHandlerStateChange={onLongPress}
        minDurationMs={LONG_PRESS_DURATION}
      >
        <View style={styles.container}>
          <RunningSettingsContext.Provider value={openSettingListModal}>
            <RunningSettingsVisibleContext.Provider
              value={isSettingListModalOpen || isTrainTypeModalVisible}
            >
              {children}
            </RunningSettingsVisibleContext.Provider>
          </RunningSettingsContext.Provider>
          {warningPanel}
        </View>
      </LongPressGestureHandler>
      <SelectBoundSettingListModal
        visible={isSettingListModalOpen}
        onClose={closeSettingListModal}
        autoModeEnabled={autoModeEnabled}
        toggleAutoModeEnabled={toggleAutoModeEnabled}
        trainTypeName={trainTypeName}
        trainTypeColor={trainTypeColor}
        trainTypeLoading={trainTypeSelectLoading}
        onTrainTypePress={handleTrainTypePress}
        onCloseAnimationEnd={handleSettingListClose}
        trainTypeDisabled={trainTypeDisabled}
        themeLabel={themeLabel}
        themeColor={themeRowColor}
        onThemePress={handleThemePress}
        onChooseObservedStation={
          shareObservations &&
          selectedBound &&
          !autoModeEnabled &&
          !isBusLine(currentLine)
            ? chooseObservedStation
            : undefined
        }
        stations={selectableStations}
        onStationSelect={selectedBound ? selectStation : undefined}
      />
      <TrainTypeListModal
        visible={isTrainTypeModalVisible}
        line={trainTypeModalLine}
        loading={fetchTrainTypesLoading}
        onClose={closeTrainTypeModal}
        onSelect={handleTrainTypeModalSelect}
      />
      <ThemeListModal
        visible={isThemeListModalVisible}
        currentPreference={themePreference}
        onClose={handleThemeListClose}
        onSelect={handleThemeSelect}
      />
      {/* NOTE: このViewを外すとフィードバックモーダルのレイアウトが崩御する */}
      <View>
        <NewReportModal
          visible={reportModalShow}
          sending={sendingReport}
          onClose={handleNewReportModalClose}
          onSubmit={handleReportSend}
        />
      </View>
    </ViewShot>
  );
};

export default React.memo(PermittedLayout);
