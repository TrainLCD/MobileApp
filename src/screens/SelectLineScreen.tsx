import { useIsFocused } from '@react-navigation/native';
import { Orientation } from 'expo-screen-orientation';
import { useAtomValue, useSetAtom } from 'jotai';
import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  RefreshControl,
  Animated as RNAnimated,
  StyleSheet,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import SkeletonPlaceholder from 'react-native-skeleton-placeholder';
import type { Line, LineNested, Station } from '~/@types/graphql';
import { BusRouteList } from '~/components/BusRouteList';
import { CommonCard } from '~/components/CommonCard';
import { CurrentStationUnavailableCard } from '~/components/CurrentStationUnavailableCard';
import { EmptyLineSeparator } from '~/components/EmptyLineSeparator';
import { NowHeader } from '~/components/NowHeader';
import { PortraitModePromoBanner } from '~/components/PortraitModePromoBanner';
import { RideMonthCard } from '~/components/RideMonthCard';
import { RideReviewTabIntro } from '~/components/RideReviewTabIntro';
import { SelectBoundModal } from '~/components/SelectBoundModal';
import WalkthroughOverlay from '~/components/WalkthroughOverlay';
import { useDeviceOrientation } from '~/hooks/useDeviceOrientation';
import { useInitialNearbyStation } from '~/hooks/useInitialNearbyStation';
import { useLineSelection } from '~/hooks/useLineSelection';
import {
  refreshNearbyBusLines,
  useNearbyBusLines,
} from '~/hooks/useNearbyBusLines';
import { usePresetCarouselData } from '~/hooks/usePresetCarouselData';
import { usePresetsWidgetSync } from '~/hooks/usePresetsWidgetSync';
import { useSelectLineWalkthrough } from '~/hooks/useSelectLineWalkthrough';
import { useStationsCache } from '~/hooks/useStationsCache';
import { prefetchLineSelection } from '~/lib/prefetchLineSelection';
import { useAppColors } from '~/providers/AppColorsProvider';
import { groupBusLinesByRoute } from '~/utils/groupBusLinesByRoute';
import isTablet from '~/utils/isTablet';
import { isBusLine } from '~/utils/line';
import FooterTabBar, { useFooterHeight } from '../components/FooterTabBar';
import { Heading } from '../components/Heading';
import navigationState, {
  pendingQuickActionRouteIdAtom,
} from '../store/atoms/navigation';
import { rideLogEnabledAtom } from '../store/atoms/rideLog';
import { stationsCacheAtom } from '../store/atoms/station';
import { stationResolveFailedAtom } from '../store/atoms/stationSearchPrompt';
import { isLEDThemeAtom } from '../store/atoms/theme';
import { isJapanese, translate } from '../translation';
import { generateLineTestId } from '../utils/generateTestID';
import { SelectLineScreenPresets } from './SelectLineScreenPresets';

const styles = StyleSheet.create({
  root: { paddingHorizontal: 24, flex: 1 },
  listContainerStyle: {
    paddingBottom: 24,
    paddingHorizontal: 24,
  },
  heading: {
    fontSize: 24,
    fontWeight: 'bold',
    marginBottom: 16,
  },
  busHeading: {
    fontSize: 24,
    fontWeight: 'bold',
    marginTop: 32,
    marginBottom: 16,
  },
  portraitPromoBanner: {
    marginBottom: 24,
  },
  unavailableCard: {
    marginBottom: 24,
  },
  // 下の路線の見出しとの間隔を、プリセットの下の余白(32)にそろえる
  rideMonthCard: {
    marginBottom: 32,
  },
});

// RN 0.81 + New Architecture で tintColor がマウント時に無視されるバグの回避用遅延(ms)
// https://github.com/facebook/react-native/issues/53987
const REFRESH_TINT_DELAY_MS = 500;

const NearbyStationLoader = () => {
  const colors = useAppColors();

  return (
    <SkeletonPlaceholder
      borderRadius={4}
      speed={1500}
      backgroundColor={colors.skeletonBackground}
      highlightColor={colors.skeletonHighlight}
    >
      <SkeletonPlaceholder.Item width="100%" height={72} />
    </SkeletonPlaceholder>
  );
};

// 副作用のみのフックは画面本体ではなくレンダレスコンポーネントに寄せる(docs/state-management.md)
const FxPresetsWidgetSync: React.FC<
  Parameters<typeof usePresetsWidgetSync>[0]
> = (params) => {
  usePresetsWidgetSync(params);
  return null;
};

const SelectLineScreen = () => {
  const [nowHeaderHeight, setNowHeaderHeight] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const stationResolveFailed = useAtomValue(stationResolveFailedAtom);

  // --- カスタムフック ---
  const { station, nearbyStationLoading, refetch } = useInitialNearbyStation();
  const isFocused = useIsFocused();
  const { stationWithNearbyBuses } = useNearbyBusLines(station, isFocused);
  useStationsCache(isFocused ? stationWithNearbyBuses : null);
  const { carouselData, routes, isRoutesDBInitialized } =
    usePresetCarouselData();
  const {
    handleLineSelected,
    handleTrainTypeSelect,
    handlePresetPress,
    handleCloseSelectBoundModal,
    isSelectBoundModalOpen,
    fetchTrainTypesLoading,
    fetchStationsByLineIdLoading,
    fetchStationsByLineGroupIdLoading,
    fetchTrainTypesError,
    fetchStationsByLineIdError,
    fetchStationsByLineGroupIdError,
  } = useLineSelection();
  const {
    isWalkthroughActive,
    currentStepIndex,
    currentStep,
    totalSteps,
    nextStep,
    goToStep,
    skipWalkthrough,
    setSearchButtonLayout,
    reviewButtonLayout,
    setReviewButtonLayout,
    setSettingsButtonLayout,
    setNowHeaderLayout,
    lineListRef,
    presetsRef,
    handlePresetsLayout,
    handleLineListLayout,
  } = useSelectLineWalkthrough();

  // --- atom 読み取り ---
  const stationsCache = useAtomValue(stationsCacheAtom);
  const pendingQuickActionRouteId = useAtomValue(pendingQuickActionRouteIdAtom);
  const setNavigationState = useSetAtom(navigationState);
  const isLEDTheme = useAtomValue(isLEDThemeAtom);
  const rideLogEnabled = useAtomValue(rideLogEnabledAtom);
  const colors = useAppColors();
  const scrollY = useRef(new RNAnimated.Value(0)).current;

  // --- クイックアクションからのプリセット選択 ---
  useEffect(() => {
    if (!pendingQuickActionRouteId || !routes.length) return;
    const route = routes.find((r) => r.id === pendingQuickActionRouteId);
    if (route) {
      handlePresetPress(route);
    }
    setNavigationState((prev) => ({
      ...prev,
      pendingQuickActionRouteId: null,
    }));
  }, [
    pendingQuickActionRouteId,
    routes,
    handlePresetPress,
    setNavigationState,
  ]);

  // --- RefreshControl tintColor ワークアラウンド ---
  const [refreshTintColor, setRefreshTintColor] = useState<
    string | undefined
  >();
  useEffect(() => {
    const timer = setTimeout(() => {
      setRefreshTintColor(isLEDTheme || colors.isDark ? '#fff' : undefined);
    }, REFRESH_TINT_DELAY_MS);
    return () => clearTimeout(timer);
  }, [colors.isDark, isLEDTheme]);

  // --- 派生値 ---
  const footerHeight = useFooterHeight();
  const listPaddingBottom = useMemo(() => {
    const flattened = StyleSheet.flatten(styles.listContainerStyle) as {
      paddingBottom?: number;
    };
    return (flattened?.paddingBottom ?? 24) + footerHeight;
  }, [footerHeight]);

  const orientation = useDeviceOrientation();
  const isPortraitOrientation = useMemo(
    () =>
      orientation === Orientation.PORTRAIT_UP ||
      orientation === Orientation.PORTRAIT_DOWN,
    [orientation]
  );
  const numColumns = useMemo(
    () => (isTablet ? (isPortraitOrientation ? 2 : 3) : 1),
    [isPortraitOrientation]
  );

  const stationLines = useMemo<Line[]>(() => {
    return (station?.lines ?? []).filter(
      (line): line is LineNested => line?.id != null && !isBusLine(line)
    );
  }, [station?.lines]);
  const busesLines = useMemo<Line[]>(() => {
    return (stationWithNearbyBuses?.lines ?? []).filter(
      (line): line is LineNested => line?.id != null && isBusLine(line)
    );
  }, [stationWithNearbyBuses?.lines]);

  // キャッシュは鉄道・バス共通です。表示順や集約後の添字では参照しません。
  const stationsByLineId = useMemo(() => {
    const result = new Map<number, Station[]>();
    for (const stations of stationsCache) {
      const lineId = stations[0]?.line?.id;
      if (lineId != null) result.set(lineId, stations);
    }
    return result;
  }, [stationsCache]);

  const busRouteGroups = useMemo(
    () => groupBusLinesByRoute(busesLines),
    [busesLines]
  );

  const firstLine = stationLines[0] ?? busRouteGroups[0]?.lines[0];
  useEffect(() => {
    if (isFocused && firstLine) void prefetchLineSelection(firstLine);
  }, [firstLine, isFocused]);

  const headingTitleForRailway = useMemo(() => {
    if (!station) return translate('selectLineTitle');
    const re = /\([^()]*\)/g;
    const baseNameJa = (station.name ?? '').replace(re, '');
    const baseNameEn = (station.nameRoman ?? station.name ?? '').replace(
      re,
      ''
    );
    return translate('linesNearbyAtStation', {
      stationName: isJapanese ? baseNameJa : baseNameEn,
    });
  }, [station]);

  const isPresetsLoading = useMemo(
    () =>
      !isRoutesDBInitialized ||
      fetchStationsByLineIdLoading ||
      fetchStationsByLineGroupIdLoading,
    [
      isRoutesDBInitialized,
      fetchStationsByLineIdLoading,
      fetchStationsByLineGroupIdLoading,
    ]
  );

  // --- スクロールハンドラ ---
  const handleScroll = useRef(
    RNAnimated.event([{ nativeEvent: { contentOffset: { y: scrollY } } }], {
      useNativeDriver: true,
    })
  ).current;

  const handleRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      const coords = await refetch();
      if (coords) await refreshNearbyBusLines(coords);
    } finally {
      setRefreshing(false);
    }
  }, [refetch]);

  // --- レンダーコールバック ---
  const renderLineCard = useCallback(
    (line: Line) => {
      if (fetchStationsByLineIdLoading) {
        return <NearbyStationLoader />;
      }

      return (
        <CommonCard
          targetStation={line.station ?? undefined}
          line={line}
          onPressIn={() => void prefetchLineSelection(line)}
          onPress={() => handleLineSelected(line)}
          stations={stationsByLineId.get(line.id ?? -1)}
          loading={!stationsByLineId.has(line.id ?? -1)}
          testID={generateLineTestId(line)}
        />
      );
    },
    [fetchStationsByLineIdLoading, handleLineSelected, stationsByLineId]
  );

  const renderPlaceholders = useCallback((rowIndex: number, count: number) => {
    if (!isTablet || count <= 0) {
      return null;
    }

    return Array.from({ length: count }).map((_, i) => (
      <View
        // biome-ignore lint/suspicious/noArrayIndexKey: プレースホルダーは静的で順序が変わらないため問題なし
        key={`placeholder-${rowIndex}-${i}`}
        style={{ flex: 1 }}
      />
    ));
  }, []);

  const renderLineRow = useCallback(
    (rowLines: Line[], rowIndex: number) => {
      return (
        <>
          {rowIndex > 0 && <EmptyLineSeparator />}
          <View
            style={
              isTablet
                ? {
                    flexDirection: 'row',
                    gap: 16,
                  }
                : undefined
            }
          >
            {rowLines.map((line) => {
              return (
                <View
                  key={line.id as number}
                  style={isTablet ? { flex: 1 } : undefined}
                >
                  {renderLineCard(line)}
                </View>
              );
            })}
            {renderPlaceholders(rowIndex, numColumns - rowLines.length)}
          </View>
        </>
      );
    },
    [numColumns, renderLineCard, renderPlaceholders]
  );

  // --- JSX ---
  return (
    <>
      {/* 取得済みのプリセットをホーム画面ウィジェットへ同期する */}
      <FxPresetsWidgetSync
        carouselData={carouselData}
        routes={routes}
        isRoutesDBInitialized={isRoutesDBInitialized}
      />
      <SafeAreaView
        style={[
          styles.root,
          !isLEDTheme && { backgroundColor: colors.background },
        ]}
      >
        <RNAnimated.ScrollView
          style={StyleSheet.absoluteFill}
          onScroll={handleScroll}
          scrollEventThrottle={16}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={handleRefresh}
              progressViewOffset={nowHeaderHeight}
              tintColor={refreshTintColor}
            />
          }
          contentContainerStyle={[
            styles.listContainerStyle,
            nowHeaderHeight ? { paddingTop: nowHeaderHeight } : null,
            { paddingBottom: listPaddingBottom },
          ]}
        >
          {nearbyStationLoading && !refreshing ? (
            <NearbyStationLoader />
          ) : (
            <>
              {/* 案B: ポートレートモードの追加を知らせるバナー。
                  条件を満たさないときは自身で null を返す */}
              <PortraitModePromoBanner style={styles.portraitPromoBanner} />
              {/* 現在駅を解決できなかったときは、駅名検索での手動選択を促す */}
              {!station && stationResolveFailed ? (
                <CurrentStationUnavailableCard
                  onRetry={handleRefresh}
                  style={styles.unavailableCard}
                />
              ) : null}
              <View ref={presetsRef} onLayout={handlePresetsLayout}>
                <SelectLineScreenPresets
                  carouselData={carouselData}
                  isPresetsLoading={isPresetsLoading}
                  onPress={handlePresetPress}
                />
              </View>
              {/* 振り返りを有効にしたユーザーにだけ今月の記録を出す(#7100)。
                  置き場所はプリセットの下(#7124) */}
              {rideLogEnabled ? (
                <RideMonthCard style={styles.rideMonthCard} />
              ) : null}
              <View ref={lineListRef} onLayout={handleLineListLayout}>
                {stationLines.length > 0 && (
                  <Heading style={styles.heading} singleLine>
                    {headingTitleForRailway}
                  </Heading>
                )}
                {Array.from({
                  length: Math.ceil(stationLines.length / numColumns),
                }).map((_, rowIndex) => {
                  const rowLines = stationLines.slice(
                    rowIndex * numColumns,
                    (rowIndex + 1) * numColumns
                  );
                  const rowKey = rowLines.map((l) => l.id).join('-');
                  return (
                    <React.Fragment key={rowKey}>
                      {renderLineRow(rowLines, rowIndex)}
                    </React.Fragment>
                  );
                })}
              </View>

              {busesLines.length > 0 && (
                <>
                  <Heading style={styles.busHeading} singleLine>
                    {translate('busStopsNearby')}
                  </Heading>
                  <BusRouteList
                    key={station?.id}
                    groups={busRouteGroups}
                    numColumns={numColumns}
                    stationsByLineId={stationsByLineId}
                    onLinePressIn={prefetchLineSelection}
                    onLineSelected={handleLineSelected}
                    disabled={fetchStationsByLineIdLoading}
                  />
                </>
              )}
            </>
          )}
          <EmptyLineSeparator />
        </RNAnimated.ScrollView>
      </SafeAreaView>

      {/* 固定ヘッダー */}
      <NowHeader
        station={station}
        onLayout={(e) => setNowHeaderHeight(e.nativeEvent.layout.height + 32)}
        onHeaderLayout={setNowHeaderLayout}
        scrollY={scrollY}
      />

      {/* フッター */}
      <FooterTabBar
        active="home"
        onSearchButtonLayout={setSearchButtonLayout}
        onReviewButtonLayout={setReviewButtonLayout}
        onSettingsButtonLayout={setSettingsButtonLayout}
      />
      {/* モーダル */}
      <SelectBoundModal
        visible={isSelectBoundModalOpen}
        onClose={handleCloseSelectBoundModal}
        onBoundSelect={handleCloseSelectBoundModal}
        loading={
          fetchTrainTypesLoading ||
          fetchStationsByLineIdLoading ||
          fetchStationsByLineGroupIdLoading
        }
        error={
          fetchTrainTypesError ??
          fetchStationsByLineIdError ??
          fetchStationsByLineGroupIdError ??
          null
        }
        onTrainTypeSelect={handleTrainTypeSelect}
      />
      {/* ウォークスルー */}
      {currentStep && (
        <WalkthroughOverlay
          visible={isWalkthroughActive}
          step={currentStep}
          currentStepIndex={currentStepIndex}
          totalSteps={totalSteps}
          onNext={nextStep}
          onGoToStep={goToStep}
          onSkip={skipWalkthrough}
        />
      )}
      {/* ウォークスルーを終えたユーザーへの、振り返りタブの案内(#7118) */}
      <RideReviewTabIntro
        reviewButtonLayout={reviewButtonLayout}
        disabled={isWalkthroughActive}
      />
    </>
  );
};

export default React.memo(SelectLineScreen);
