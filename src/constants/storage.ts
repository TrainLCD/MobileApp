// NOTE: AsyncStorage 時代からのキーを MMKV でもそのまま使う。
// 値の互換性を保つため、既存キーの文字列は変更しないこと。
export const STORAGE_KEYS = {
  FIRST_LAUNCH_PASSED: '@TrainLCD:firstLaunchPassed',
  PREVIOUS_THEME: '@TrainLCD:previousTheme',
  THEME_PREFERENCE: '@TrainLCD:themePreference',
  COLOR_SCHEME_PREFERENCE: '@TrainLCD:colorSchemePreference',
  ENABLED_LANGUAGES: '@TrainLCD:enabledLanguages',
  SPEECH_ENABLED: '@TrainLCD:speechEnabled',
  TTS_ENABLED_LANGUAGES: '@TrainLCD:ttsEnabledLanguages',
  TTS_SPEED_PREFERENCE: '@TrainLCD:ttsSpeedPreference',
  DOZE_CONFIRMED: '@TrainLCD:dozeConfirmed',
  TTS_NOTICE: '@TrainLCD:ttsNotice',
  LONG_PRESS_NOTICE_DISMISSED: '@TrainLCD:longPressNoticeDismissed',
  ALWAYS_PERMISSION_NOT_GRANTED_WARNING_DISMISSED:
    '@TrainLCD:alwaysPermissionNotGrantedWarningDismissed',
  BG_TTS_ENABLED: '@TrainLCD:qaBgTtsEnabled',
  BG_TTS_NOTICE: '@TrainLCD:bgTtsNotice',
  AUTO_MODE_V2_CONFIRMED: '@TrainLCD:autoModeV2Confirmed',
  SUBWAY_ALERT_DISMISSED: '@TrainLCD:subwayAlertDismissed',
  HOLIDAY_ALERT_DISMISSED: '@TrainLCD:holidayAlertDismissed',
  WEEKDAY_ALERT_DISMISSED: '@TrainLCD:weekdayAlertDismissed',
  PARTIALLY_PASS_ALERT_DISMISSED: '@TrainLCD:partiallyPassAlertDismissed',
  TELEMETRY_ENABLED: '@TrainLCD:telemetryEnabled',
  RIDE_WAVEFORM_ENABLED: '@TrainLCD:rideWaveformEnabled',
  CONSOLE_LOGS_ENABLED: '@TrainLCD:consoleLogsEnabled',
  IMU_BAROMETER_OBSERVATION: '@TrainLCD:imuBarometerObservation',
  IMU_MAGNETIC_GUIDANCE: '@TrainLCD:imuMagneticGuidance',
  IMU_SHADOW_ENABLED: '@TrainLCD:imuShadowEnabled',
  DEV_OVERLAY_ENABLED: '@TrainLCD:devOverlayEnabled',
  HEADER_TRANSITION_INTERVAL: '@TrainLCD:headerTransitionInterval',
  HEADER_TRANSITION_DELAY: '@TrainLCD:headerTransitionDelay',
  BOTTOM_TRANSITION_INTERVAL: '@TrainLCD:bottomTransitionInterval',
  UNTOUCHABLE_MODE_ENABLED: '@TrainLCD:untouchableModeEnabled',
  WALKTHROUGH_COMPLETED: '@TrainLCD:walkthroughCompleted',
  ROUTE_SEARCH_WALKTHROUGH_COMPLETED:
    '@TrainLCD:routeSearchWalkthroughCompleted',
  SETTINGS_WALKTHROUGH_COMPLETED: '@TrainLCD:settingsWalkthroughCompleted',
  RIDE_REVIEW_WALKTHROUGH_COMPLETED: '@TrainLCD:rideReviewWalkthroughCompleted',
  // 設定の「振り返り」を開いたか。設定リストとフッターの設定タブの印を消すために使う
  RIDE_LOG_SETTINGS_SEEN: '@TrainLCD:rideLogSettingsSeen',
  // 振り返りタブの案内を見終えたか。路線選択画面のウォークスルーを完了済みのユーザーに、
  // 後から足した振り返りタブのステップだけを1回出すために使う(#7118)
  RIDE_REVIEW_TAB_INTRO_COMPLETED: '@TrainLCD:rideReviewTabIntroCompleted',
  SERVICE_PATTERN_DETECTION_ENABLED: '@TrainLCD:servicePatternDetectionEnabled',
  WRONG_DIRECTION_NOTIFY_ENABLED: '@TrainLCD:wrongDirectionNotifyEnabled',
  PICTURE_IN_PICTURE_ENABLED: '@TrainLCD:pictureInPictureEnabled',
  PORTRAIT_MODE_ENABLED: '@TrainLCD:portraitModeEnabled',
  POWER_SAVING_LOCATION_ENABLED: '@TrainLCD:powerSavingLocationEnabled',
  // ポートレートモードの訴求導線。オンにした時点で PROMO_FINISHED を立て、
  // 以降はオフに戻されても再訴求しない(一度判断した機能を売り込み直さない)
  PORTRAIT_PROMO_FINISHED: '@TrainLCD:portraitPromoFinished',
  PORTRAIT_PROMO_PROMPT_COUNT: '@TrainLCD:portraitPromoPromptCount',
  PORTRAIT_PROMO_PROMPT_LAST_SHOWN_AT:
    '@TrainLCD:portraitPromoPromptLastShownAt',
  PORTRAIT_PROMO_BANNER_COUNT: '@TrainLCD:portraitPromoBannerCount',
  PORTRAIT_PROMO_APPEARANCE_SEEN: '@TrainLCD:portraitPromoAppearanceSeen',
  // 取得済みの VOICEVOX 辞書・音声モデル(iOS)。src/lib/voicevox/assets.ts が管理する
  VOICEVOX_ASSETS: '@TrainLCD:voicevoxAssets',
  // ユーザーが VOICEVOX 資産 (約 160MB) のダウンロードに同意したか。同意後は
  // 中断した取得や更新版の取得を自動で再開する
  VOICEVOX_DOWNLOAD_CONSENTED: '@TrainLCD:voicevoxDownloadConsented',
  // 取得済みの VITS 英語音声モデル・発音辞書(iOS)。src/lib/vits/assets.ts が管理する
  VITS_ASSETS: '@TrainLCD:vitsAssets',
  // ユーザーが VITS 資産 (約 118MB) のダウンロードに同意したか。日本語 (VOICEVOX) とは
  // 別枠で同意を取り、片方だけ入れられるようにしている
  VITS_DOWNLOAD_CONSENTED: '@TrainLCD:vitsDownloadConsented',
  // 試験的機能: リモートTTSの有効判定を Remote Config より優先して固定する
  // ('auto' | 'on' | 'off')。src/lib/remoteTTSOverride.ts が管理する
  REMOTE_TTS_OVERRIDE: '@TrainLCD:remoteTTSOverride',
  // 振り返り: 乗車ログを端末内に記録するか。既定はオフ(オプトイン)。
  // src/store/atoms/rideLog.ts が初期値を読む
  RIDE_LOG_ENABLED: '@TrainLCD:rideLogEnabled',
} as const;

export type StorageKeys = (typeof STORAGE_KEYS)[keyof typeof STORAGE_KEYS];
