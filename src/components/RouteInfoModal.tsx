import { FlashList, type FlashListRef } from '@shopify/flash-list';
import { BlurView } from 'expo-blur';
import { useAtomValue } from 'jotai';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Platform, StyleSheet, useWindowDimensions, View } from 'react-native';
import SkeletonPlaceholder from 'react-native-skeleton-placeholder';
import type { Station, TrainType } from '~/@types/graphql';
import { LED_THEME_BG_COLOR } from '~/constants/color';
import { appColorsAtom } from '~/store/atoms/colorScheme';
import { pendingLineAtom } from '~/store/atoms/line';
import { isLEDThemeAtom } from '~/store/atoms/theme';
import { isJapanese, translate } from '~/translation';
import dropEitherJunctionStation from '~/utils/dropJunctionStation';
import isTablet from '~/utils/isTablet';
import {
  filterBusLinesForNonBusStation,
  getLocalizedLineName,
} from '~/utils/line';
import { RFValue } from '~/utils/rfValue';
import Button from './Button';
import { CommonCard } from './CommonCard';
import { CustomModal } from './CustomModal';
import { EmptyLineSeparator } from './EmptyLineSeparator';
import { Heading } from './Heading';
import { ToggleButton } from './ToggleButton';
import Typography from './Typography';

const HEADER_HEIGHT = Math.ceil(
  24 + RFValue(12) * 1.5 + RFValue(18) * 1.5 + 16
);

const styles = StyleSheet.create({
  root: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 24,
  },
  contentView: {
    width: '100%',
    borderRadius: 8,
    overflow: 'hidden',
  },
  boldTypography: {
    fontSize: RFValue(12),
    fontWeight: 'bold',
  },
  closeButtonContainer: {
    position: 'absolute',
    left: 0,
    bottom: 0,
    width: '100%',
    height: 72,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 24,
  },
  closeButton: { width: '100%' },
  closeButtonText: { fontWeight: 'bold' },
  headerContainer: {
    position: 'absolute',
    left: 0,
    top: 0,
    width: '100%',
    zIndex: 1,
    justifyContent: 'center',
    paddingHorizontal: 24,
    paddingTop: 24,
    paddingBottom: 16,
  },
  flatListContentContainer: {
    paddingHorizontal: 24,
    paddingTop: 0,
    paddingBottom: 72,
  },
  expandableToggle: {
    backgroundColor: 'transparent',
    borderWidth: 0,
    // Button 既定の boxShadow を打ち消す
    boxShadow: [],
    paddingHorizontal: 12,
  },
  expandableToggleTextLED: {
    color: '#fff',
  },
});

type Props = {
  visible: boolean;
  trainType: TrainType | null;
  stations: Station[];
  loading: boolean;
  onSelect?: (station: Station) => void;
  onClose: () => void;
  /** 通知対象の駅IDリスト */
  targetStationIds?: number[];
  /** 通知モードのトグル */
  onToggleNotification?: (station: Station) => void;
  /** 終着駅として設定されている駅のgroupId */
  wantedDestinationGroupId?: number | null;
  /** 終着駅の設定トグル */
  onToggleDestination?: (station: Station) => void;
  /** 開いたときにスクロールして見せる駅(現在の最寄り駅) */
  currentStation?: Station | null;
};

export const RouteInfoModal = ({
  visible,
  trainType,
  stations,
  loading,
  onSelect,
  onClose,
  targetStationIds,
  onToggleNotification,
  wantedDestinationGroupId,
  onToggleDestination,
  currentStation,
}: Props) => {
  const isLEDTheme = useAtomValue(isLEDThemeAtom);
  const colors = useAtomValue(appColorsAtom);
  const { height: windowHeight } = useWindowDimensions();
  const [headerHeight, setHeaderHeight] = useState(HEADER_HEIGHT);

  const pendingLine = useAtomValue(pendingLineAtom);
  const lineName = getLocalizedLineName(pendingLine, isJapanese);
  // 系統全体の代表名ではなく、見出しの路線上で停車する駅の種別を表示する。
  // 同じ系統でも路線をまたぐと「普通」から「急行」などへ種別が変わる。
  const sectionTrainType = useMemo(() => {
    if (!trainType || pendingLine?.id == null) return trainType;
    const onSection = stations.filter(
      (s) =>
        s.line?.id === pendingLine.id &&
        s.trainType &&
        (trainType.groupId == null || s.trainType.groupId === trainType.groupId)
    );
    const boarding =
      currentStation?.groupId != null
        ? onSection.find((s) => s.groupId === currentStation.groupId)
        : undefined;
    return (
      boarding?.trainType ??
      onSection[0]?.trainType ??
      trainType.lines?.find((l) => l.id === pendingLine.id)?.trainType ??
      trainType
    );
  }, [trainType, pendingLine?.id, stations, currentStation?.groupId]);
  const trainTypeName =
    (isJapanese
      ? (sectionTrainType?.name ?? trainType?.name)
      : (sectionTrainType?.nameRoman ?? trainType?.nameRoman)) ??
    translate('trainTypeDefault');

  const stationSubtitles = useMemo(
    () =>
      new Map(
        stations.map((item) => {
          const lines = filterBusLinesForNonBusStation(item.line, item.lines);
          const subtitle = Array.from(
            new Set(
              (lines ?? [])
                .map((l) => getLocalizedLineName(l, isJapanese))
                .filter(Boolean)
            )
          ).join(translate('viaLineSeparator'));
          return [item.id, subtitle];
        })
      ),
    [stations]
  );

  const hasStationSettings =
    onToggleNotification != null || onToggleDestination != null;
  const [expandedStationId, setExpandedStationId] = useState<number | null>(
    null
  );

  const renderItem = useCallback(
    ({ item }: { item: Station }) => {
      const { line } = item;
      if (!line) return null;

      const title = (isJapanese ? item.name : item.nameRoman) || undefined;
      const subtitle = stationSubtitles.get(item.id) ?? '';
      const isExpanded = expandedStationId === item.id;

      if (hasStationSettings) {
        const isNotifyEnabled =
          targetStationIds?.includes(item.id ?? -1) ?? false;
        const isSetAsTerminus = wantedDestinationGroupId === item.groupId;

        return (
          <CommonCard
            targetStation={item}
            line={line}
            title={title}
            subtitle={subtitle}
            subtitleNumberOfLines={1}
            expanded={isExpanded}
            onExpandedChange={(exp) =>
              setExpandedStationId(exp ? (item.id ?? null) : null)
            }
            expandableContent={
              <>
                {onToggleNotification && (
                  <ToggleButton
                    outline
                    onToggle={() => onToggleNotification(item)}
                    state={isNotifyEnabled}
                    style={styles.expandableToggle}
                    textStyle={
                      isLEDTheme
                        ? styles.expandableToggleTextLED
                        : { color: colors.text }
                    }
                    activeOpacity={1}
                  >
                    {translate('enableNotificationMode')}
                  </ToggleButton>
                )}
                {onToggleDestination && (
                  <ToggleButton
                    outline
                    style={styles.expandableToggle}
                    textStyle={
                      isLEDTheme
                        ? styles.expandableToggleTextLED
                        : { color: colors.text }
                    }
                    activeOpacity={1}
                    onToggle={() => onToggleDestination(item)}
                    state={isSetAsTerminus}
                  >
                    {translate('setAsTerminus')}
                  </ToggleButton>
                )}
              </>
            }
          />
        );
      }

      return (
        <CommonCard
          targetStation={item}
          line={line}
          title={title}
          subtitle={subtitle}
          onPress={() => onSelect?.(item)}
          subtitleNumberOfLines={1}
        />
      );
    },
    [
      onSelect,
      stationSubtitles,
      hasStationSettings,
      expandedStationId,
      targetStationIds,
      wantedDestinationGroupId,
      onToggleNotification,
      onToggleDestination,
      isLEDTheme,
      colors.text,
    ]
  );

  const keyExtractor = useCallback(
    (s: Station, index: number) => `${s.groupId ?? 0}-${s.id ?? index}`,
    []
  );

  const handleClose = useCallback(() => {
    onClose();
  }, [onClose]);

  const deduppedStations = useMemo(
    () => dropEitherJunctionStation(stations ?? []),
    [stations]
  );

  const currentStationIndex = useMemo(() => {
    if (!currentStation) return -1;
    // 乗換駅は前後どちらかの区間の行が間引かれているので、ID で見つからなければ groupId で探す
    // id・groupId は null になりうる。null どうしを同じ駅とみなさない
    const byId =
      currentStation.id != null
        ? deduppedStations.findIndex((s) => s.id === currentStation.id)
        : -1;
    if (byId !== -1 || currentStation.groupId == null) return byId;
    return deduppedStations.findIndex(
      (s) => s.groupId === currentStation.groupId
    );
  }, [currentStation, deduppedStations]);

  const listRef = useRef<FlashListRef<Station>>(null);
  // CustomModal は閉じると中身をアンマウントするので、開くたびに一覧の初回レイアウトを待ってからスクロールする
  const [isListLoaded, setIsListLoaded] = useState(false);
  const hasScrolledToCurrentRef = useRef(false);
  const headerHeightRef = useRef(headerHeight);
  headerHeightRef.current = headerHeight;

  useEffect(() => {
    if (!visible) {
      setIsListLoaded(false);
      hasScrolledToCurrentRef.current = false;
    }
  }, [visible]);

  useEffect(() => {
    if (!visible || !isListLoaded || hasScrolledToCurrentRef.current) return;
    if (currentStationIndex <= 0) return;
    hasScrolledToCurrentRef.current = true;
    // 一覧の上端はヘッダーの裏に潜るので、ヘッダーの高さだけずらしてヘッダーの直下に出す。
    // 末尾付近の駅は FlashList が最大スクロール量で止める。
    // どこまで進んだかが目で追えるようアニメーションさせる。遠い駅では FlashList が
    // 手前(画面2枚分)まで一気に飛んでから残りをアニメーションする
    listRef.current?.scrollToIndex({
      index: currentStationIndex,
      animated: true,
      viewOffset: -headerHeightRef.current,
    });
  }, [visible, isListLoaded, currentStationIndex]);

  const handleListLoad = useCallback(() => setIsListLoaded(true), []);

  const dynamicMinHeight = useMemo(() => {
    const count = deduppedStations.length;
    const content = headerHeight + count * 80 + Math.max(0, count - 1) * 8 + 72;
    return Math.min(content, windowHeight * 0.75);
  }, [deduppedStations.length, windowHeight, headerHeight]);

  return (
    <CustomModal
      visible={visible}
      onClose={handleClose}
      backdropStyle={{ backgroundColor: 'rgba(0,0,0,0.5)' }}
      containerStyle={styles.root}
      contentContainerStyle={[
        styles.contentView,
        {
          height: dynamicMinHeight,
          backgroundColor: isLEDTheme ? LED_THEME_BG_COLOR : colors.card,
        },
        isTablet && {
          width: '80%',
          maxHeight: '75%',
          borderRadius: 16,
        },
      ]}
    >
      <View
        style={[
          styles.headerContainer,
          { backgroundColor: isLEDTheme ? LED_THEME_BG_COLOR : undefined },
        ]}
        onLayout={(e) => setHeaderHeight(e.nativeEvent.layout.height)}
      >
        {Platform.OS === 'ios' && !isLEDTheme ? (
          <BlurView
            intensity={80}
            tint={colors.blurTint}
            style={StyleSheet.absoluteFill}
          />
        ) : Platform.OS === 'android' && !isLEDTheme ? (
          <View
            style={[
              StyleSheet.absoluteFill,
              { backgroundColor: colors.modalHeaderBackground },
            ]}
          />
        ) : null}
        <Typography
          style={[
            styles.boldTypography,
            !isLEDTheme && { color: colors.modalHeadingText },
          ]}
        >
          {lineName}
        </Typography>
        <Heading
          style={!isLEDTheme ? { color: colors.modalHeadingText } : undefined}
        >
          {trainTypeName}
        </Heading>
      </View>

      <FlashList<Station>
        ref={listRef}
        data={deduppedStations}
        onLoad={handleListLoad}
        renderItem={renderItem}
        keyExtractor={keyExtractor}
        ItemSeparatorComponent={EmptyLineSeparator}
        scrollEventThrottle={16}
        style={StyleSheet.absoluteFill}
        contentContainerStyle={[
          styles.flatListContentContainer,
          { paddingTop: headerHeight },
        ]}
        scrollIndicatorInsets={{ top: headerHeight, bottom: 72 }}
        ListEmptyComponent={
          loading ? (
            <SkeletonPlaceholder borderRadius={4} speed={1500}>
              <SkeletonPlaceholder.Item width="100%" height={72} />
            </SkeletonPlaceholder>
          ) : null
        }
      />
      <View
        style={[
          styles.closeButtonContainer,
          { backgroundColor: isLEDTheme ? LED_THEME_BG_COLOR : undefined },
        ]}
      >
        {Platform.OS === 'ios' && !isLEDTheme ? (
          <BlurView
            intensity={80}
            tint={colors.blurTint}
            style={StyleSheet.absoluteFill}
          />
        ) : Platform.OS === 'android' && !isLEDTheme ? (
          <View
            style={[
              StyleSheet.absoluteFill,
              { backgroundColor: colors.modalHeaderBackground },
            ]}
          />
        ) : null}
        <Button
          style={styles.closeButton}
          textStyle={styles.closeButtonText}
          onPress={handleClose}
        >
          {translate('close')}
        </Button>
      </View>
    </CustomModal>
  );
};
