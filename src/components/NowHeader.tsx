import { BlurView } from 'expo-blur';
import { useAtom, useAtomValue, useSetAtom } from 'jotai';
import { useCallback, useMemo, useRef } from 'react';
import type { ViewInstance } from 'react-native';
import {
  type LayoutChangeEvent,
  Platform,
  Pressable,
  Animated as RNAnimated,
  StyleSheet,
  View,
  type ViewStyle,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import SkeletonPlaceholder from 'react-native-skeleton-placeholder';
import type { Station } from '~/@types/graphql';
import { LED_THEME_BG_COLOR } from '~/constants';
import { useLocationPermissionsGranted } from '~/hooks/useLocationPermissionsGranted';
import { useAppColors } from '~/providers/AppColorsProvider';
import { locationAtom } from '~/store/atoms/location';
import navigationState from '~/store/atoms/navigation';
import stationState from '~/store/atoms/station';
import {
  busSearchTargetAtom,
  stationResolveFailedAtom,
  stationSearchModalVisibleAtom,
} from '~/store/atoms/stationSearchPrompt';
import { isLEDThemeAtom } from '~/store/atoms/theme';
import { isJapanese, translate } from '~/translation';
import isTablet from '~/utils/isTablet';
import { isBusLine } from '~/utils/line';
import { StationSearchModal } from './StationSearchModal';
import Typography from './Typography';

const styles = StyleSheet.create({
  nowHeaderContainer: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    paddingHorizontal: 0,
    paddingTop: 0,
    paddingBottom: 0,
    zIndex: 10,
  },
  nowHeaderCard: {
    position: 'relative',
    width: '100%',
    borderTopLeftRadius: 0,
    borderTopRightRadius: 0,
    overflow: 'hidden',
  },
  nowHeaderContent: {
    paddingHorizontal: 24,
    paddingBottom: 10,
  },
  nowHeaderInline: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 6,
    position: 'absolute',
    left: 24,
    right: 24,
    bottom: 10,
  },
  nowLabel: {
    fontSize: isTablet ? 32 : 24,
  },
  nowStation: {
    fontSize: isTablet ? 44 : 32,
    fontWeight: 'bold',
  },
  nowStationScaleWrap: {
    alignSelf: 'stretch',
    transformOrigin: 'left bottom',
  },
  nowStationFlexible: {
    flexShrink: 1,
    minWidth: 0,
  },
  busStationRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  busBadge: {
    alignSelf: 'center',
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 6,
    borderWidth: 1,
    flexShrink: 0,
  },
  busBadgeText: {
    fontSize: isTablet ? 16 : 12,
    fontWeight: 'bold',
  },
});

export type HeaderLayout = {
  x: number;
  y: number;
  width: number;
  height: number;
};

type Props = {
  station: Station | null;
  onLayout?: (event: LayoutChangeEvent) => void;
  onHeaderLayout?: (layout: HeaderLayout) => void;
  scrollY: RNAnimated.Value;
};

export const NowHeader = ({
  station,
  onLayout,
  onHeaderLayout,
  scrollY,
}: Props) => {
  // 現在駅が無いときの案内カードなど、ヘッダー以外からも開けるよう atom で共有する
  const [isSearchModalVisible, setIsSearchModalVisible] = useAtom(
    stationSearchModalVisibleAtom
  );
  const stationResolveFailed = useAtomValue(stationResolveFailedAtom);
  const headerCardRef = useRef<ViewInstance>(null);

  const setStationAtom = useSetAtom(stationState);
  const setNavigationAtom = useSetAtom(navigationState);
  const setBusSearchTarget = useSetAtom(busSearchTargetAtom);
  const setLocationAtom = useSetAtom(locationAtom);

  const isLEDTheme = useAtomValue(isLEDThemeAtom);
  const colors = useAppColors();
  const insets = useSafeAreaInsets();
  const locationPermissionsGranted = useLocationPermissionsGranted();

  const nowHeader = useMemo(() => {
    const label = locationPermissionsGranted
      ? translate('nowAtLabel')
      : translate('welcomeLabel');
    if (!station) return { label, name: '', isBus: false };
    const re = /\([^()]*\)/g;
    const name = isJapanese
      ? (station.name ?? '').replaceAll(re, '')
      : (station.nameRoman ?? station.name ?? '').replaceAll(re, '');
    const isBus = isBusLine(station.line);
    return { label, name, isBus };
  }, [station, locationPermissionsGranted]);

  const busBadgeStyle: ViewStyle = useMemo(
    () => ({
      backgroundColor: isLEDTheme ? '#2a2a2a' : colors.badgeBackground,
      borderColor: isLEDTheme ? '#444' : colors.border,
    }),
    [colors.badgeBackground, colors.border, isLEDTheme]
  );

  const COLLAPSE_RANGE = 64;
  const stackedOpacity = scrollY.interpolate({
    inputRange: [0, COLLAPSE_RANGE * 0.5],
    outputRange: [1, 0],
    extrapolate: 'clamp',
  });
  const inlineOpacity = scrollY.interpolate({
    inputRange: [0, COLLAPSE_RANGE * 0.5, COLLAPSE_RANGE],
    outputRange: [0, 0, 1],
    extrapolate: 'clamp',
  });
  const stationScale = scrollY.interpolate({
    inputRange: [0, COLLAPSE_RANGE],
    outputRange: isTablet ? [1, 32 / 44] : [1, 24 / 32],
    extrapolate: 'clamp',
  });

  const handlePress = useCallback(() => {
    setIsSearchModalVisible(true);
  }, [setIsSearchModalVisible]);

  const handleHeaderLayout = useCallback(
    (event: LayoutChangeEvent) => {
      onLayout?.(event);
      if (onHeaderLayout && headerCardRef.current) {
        headerCardRef.current.measureInWindow((x, y, width, height) => {
          onHeaderLayout({ x, y, width, height });
        });
      }
    },
    [onLayout, onHeaderLayout]
  );

  const handleSelectStation = useCallback(
    (station: Station) => {
      setStationAtom((prev) => ({
        ...prev,
        station,
        stationsCache: [],
      }));
      setNavigationAtom((prev) => ({
        ...prev,
        stationForHeader: station,
        trainType: null,
        fetchedTrainTypes: [],
      }));
      const { latitude, longitude } = station;
      setBusSearchTarget({
        stationId: station.id,
        coords:
          latitude != null && longitude != null
            ? { latitude, longitude }
            : null,
      });
      setLocationAtom({
        coords: {
          latitude: station.latitude as number,
          longitude: station.longitude as number,
          altitude: null,
          accuracy: 0,
          heading: null,
          speed: 0,
          mslAltitude: null,
          altitudeAccuracy: null,
        },
        timestamp: Date.now(),
      });
      setIsSearchModalVisible(false);
    },
    [
      setStationAtom,
      setNavigationAtom,
      setLocationAtom,
      setBusSearchTarget,
      setIsSearchModalVisible,
    ]
  );

  const nowHeaderAdditionalStyle: ViewStyle = useMemo(() => {
    const androidBGColor = isLEDTheme
      ? LED_THEME_BG_COLOR
      : colors.headerBackground;
    return {
      backgroundColor: Platform.OS === 'android' ? androidBGColor : undefined,
      paddingTop: 32 + insets.top,
    };
  }, [colors.headerBackground, insets.top, isLEDTheme]);

  return (
    <>
      <Pressable style={styles.nowHeaderContainer} onPress={handlePress}>
        <View
          ref={headerCardRef}
          style={[
            styles.nowHeaderCard,
            {
              borderBottomLeftRadius: isLEDTheme ? 0 : 16,
              borderBottomRightRadius: isLEDTheme ? 0 : 16,
            },
          ]}
          onLayout={handleHeaderLayout}
        >
          {Platform.OS === 'ios' ? (
            <BlurView
              intensity={40}
              tint={isLEDTheme ? 'dark' : colors.blurTint}
              style={StyleSheet.absoluteFill}
            />
          ) : null}
          <View style={[styles.nowHeaderContent, nowHeaderAdditionalStyle]}>
            {/* Stacked layout (fades out) */}
            <RNAnimated.View style={{ opacity: stackedOpacity }}>
              <Typography style={styles.nowLabel}>
                {nowHeader.label ?? ''}
              </Typography>
              {station ? (
                <RNAnimated.View
                  style={[
                    styles.nowStationScaleWrap,
                    { transform: [{ scale: stationScale }] },
                  ]}
                >
                  <View style={styles.busStationRow}>
                    <Typography
                      style={[styles.nowStation, styles.nowStationFlexible]}
                      numberOfLines={1}
                      ellipsizeMode="tail"
                    >
                      {nowHeader.name ?? ''}
                    </Typography>
                    {nowHeader.isBus ? (
                      <View style={[styles.busBadge, busBadgeStyle]}>
                        <Typography style={styles.busBadgeText}>
                          {translate('busBadge')}
                        </Typography>
                      </View>
                    ) : null}
                  </View>
                </RNAnimated.View>
              ) : locationPermissionsGranted && !stationResolveFailed ? (
                <SkeletonPlaceholder
                  borderRadius={4}
                  speed={1500}
                  backgroundColor={colors.skeletonBackground}
                  highlightColor={colors.skeletonHighlight}
                >
                  <SkeletonPlaceholder.Item width={128} height={32} />
                </SkeletonPlaceholder>
              ) : (
                <Typography style={styles.nowStation}>
                  {translate('searchByStationName')}
                </Typography>
              )}
            </RNAnimated.View>
            {/* Inline layout (fades in) */}
            <RNAnimated.View
              style={[styles.nowHeaderInline, { opacity: inlineOpacity }]}
            >
              <Typography style={styles.nowLabel}>
                {nowHeader.label ?? ''}
              </Typography>
              <Typography
                style={[styles.nowStation, styles.nowStationFlexible]}
                numberOfLines={1}
                ellipsizeMode="tail"
              >
                {station
                  ? (nowHeader.name ?? '')
                  : translate('searchByStationName')}
              </Typography>
              {nowHeader.isBus ? (
                <View style={[styles.busBadge, busBadgeStyle]}>
                  <Typography style={styles.busBadgeText}>
                    {translate('busBadge')}
                  </Typography>
                </View>
              ) : null}
            </RNAnimated.View>
          </View>
        </View>
      </Pressable>
      <StationSearchModal
        visible={isSearchModalVisible}
        onClose={() => {
          setIsSearchModalVisible(false);
        }}
        onSelect={handleSelectStation}
      />
    </>
  );
};
