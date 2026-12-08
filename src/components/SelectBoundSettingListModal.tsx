import { BlurView } from 'expo-blur';
import { useAtomValue } from 'jotai';
import type React from 'react';
import { useEffect, useMemo, useState } from 'react';
import {
  FlatList,
  Platform,
  ScrollView,
  StyleSheet,
  TouchableOpacity,
  useWindowDimensions,
  View,
} from 'react-native';
import type { Station } from '~/@types/graphql';
import { appColorsAtom } from '~/store/atoms/colorScheme';
import isTablet from '~/utils/isTablet';
import { RFValue } from '~/utils/rfValue';
import {
  getTrainTypeTextColor,
  normalizeTrainTypeColor,
} from '~/utils/trainTypeTextColor';
import Button from '../components/Button';
import { Heading } from '../components/Heading';
import { LED_THEME_BG_COLOR } from '../constants';
import { isLEDThemeAtom } from '../store/atoms/theme';
import { isJapanese, translate } from '../translation';
import { CommonCard } from './CommonCard';
import { CustomModal } from './CustomModal';
import { ToggleButton } from './ToggleButton';
import Typography from './Typography';

// CommonCard の最小高さ72pxに、カード間の余白8pxを加える。
const STATION_CARD_HEIGHT = 80;

const styles = StyleSheet.create({
  contentView: {
    width: '100%',
    minHeight: 256,
  },
  buttonsContainer: {
    gap: 8,
    marginTop: 24,
    width: '100%',
  },
  scrollView: {
    width: '100%',
  },
  scrollContent: {
    alignItems: 'center',
    paddingHorizontal: 24,
    paddingTop: 24,
    paddingBottom: 96,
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
  trainTypeButton: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    minHeight: isTablet ? 64 : 56,
    paddingHorizontal: 24,
    boxShadow: '0px 0px 8px rgba(51, 51, 51, 0.25)',
    borderWidth: 1,
  },
  trainTypeLabel: {
    fontSize: isTablet ? RFValue(12) : RFValue(14),
    fontWeight: 'bold',
    flex: 1,
    marginRight: 12,
  },
  trainTypeNamePanel: {
    minWidth: isTablet ? 96 : 64,
    maxWidth: '50%',
    height: isTablet ? 40 : 32,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 10,
  },
  trainTypeNameText: {
    fontSize: RFValue(12),
    fontWeight: 'bold',
  },
  trainTypeNameParens: {
    fontSize: isTablet ? RFValue(7) : RFValue(9),
    fontWeight: 'bold',
  },
  trainTypeDisabledText: {
    fontSize: isTablet ? RFValue(12) : RFValue(14),
    fontWeight: 'bold',
  },
  stationListContent: { paddingHorizontal: 24, paddingVertical: 8, gap: 8 },
  stationButtonText: { textAlign: 'left' },
  heading: { width: '100%' },
});

const renderWithSmallParens = (text: string, color: string) => {
  const parts = text.split(/([（(][^）)]*[）)])/);
  return parts.map((part, index) =>
    /^[（(][^）)]*[）)]$/.test(part) ? (
      <Typography
        key={`${index}-${part}`}
        style={[styles.trainTypeNameParens, { color }]}
      >
        {part}
      </Typography>
    ) : (
      part
    )
  );
};

type Props = {
  visible: boolean;
  onClose: () => void;
  onCloseAnimationEnd?: () => void;
  autoModeEnabled: boolean;
  toggleAutoModeEnabled: () => void;
  trainTypeName?: string;
  trainTypeColor?: string;
  trainTypeLoading?: boolean;
  onTrainTypePress?: () => void;
  trainTypeDisabled?: boolean;
  isBus?: boolean;
  themeLabel?: string;
  themeColor?: string;
  onThemePress?: () => void;
  stations?: Station[];
  onStationSelect?: (station: Station) => void;
  onChooseObservedStation?: (station: Station) => void;
};

export const SelectBoundSettingListModal: React.FC<Props> = ({
  visible,
  onClose,
  onCloseAnimationEnd,
  autoModeEnabled,
  toggleAutoModeEnabled,
  trainTypeName,
  trainTypeColor,
  trainTypeLoading,
  onTrainTypePress,
  trainTypeDisabled,
  isBus,
  themeLabel,
  themeColor,
  onThemePress,
  stations = [],
  onStationSelect,
  onChooseObservedStation,
}) => {
  const { height: windowHeight } = useWindowDimensions();
  const [selectingStation, setSelectingStation] = useState<
    'correction' | 'observation' | null
  >(null);
  useEffect(() => {
    if (
      !visible ||
      (selectingStation === 'observation' && !onChooseObservedStation)
    ) {
      setSelectingStation(null);
    }
  }, [visible, selectingStation, onChooseObservedStation]);
  const isLEDTheme = useAtomValue(isLEDThemeAtom);
  const colors = useAtomValue(appColorsAtom);

  const normalizedTrainTypeColor = useMemo(
    () => normalizeTrainTypeColor(trainTypeColor),
    [trainTypeColor]
  );

  const trainTypeTextColor = useMemo(
    () => getTrainTypeTextColor(trainTypeColor),
    [trainTypeColor]
  );

  const themeTextColor = useMemo(
    () => getTrainTypeTextColor(themeColor),
    [themeColor]
  );

  const normalizedThemeColor = useMemo(
    () => normalizeTrainTypeColor(themeColor),
    [themeColor]
  );

  return (
    <CustomModal
      visible={visible}
      onClose={onClose}
      onCloseAnimationEnd={onCloseAnimationEnd}
      backdropStyle={{ backgroundColor: 'rgba(0,0,0,0.5)' }}
      contentContainerStyle={[
        styles.contentView,
        {
          backgroundColor: isLEDTheme ? LED_THEME_BG_COLOR : colors.card,
          borderRadius: isLEDTheme ? 0 : 8,
        },
        selectingStation && {
          height: Math.min(
            136 + stations.length * STATION_CARD_HEIGHT,
            windowHeight * 0.8
          ),
        },
        isTablet && {
          width: '80%',
          maxHeight: '90%',
          // CustomModal 既定の影のオフセット・ぼかしはそのまま、色だけ変える
          boxShadow: '0px 6px 24px rgba(51, 51, 51, 0.25)',
          borderRadius: 16,
        },
      ]}
    >
      {selectingStation ? (
        <View style={{ flex: 1, paddingTop: 24, paddingBottom: 72 }}>
          <Heading style={{ paddingHorizontal: 24 }}>
            {translate(
              selectingStation === 'observation'
                ? 'chooseObservedStation'
                : 'specifyStation'
            )}
          </Heading>
          <FlatList
            style={{ flex: 1 }}
            contentContainerStyle={styles.stationListContent}
            data={stations}
            keyExtractor={(station) => String(station.id)}
            keyboardShouldPersistTaps="handled"
            renderItem={({ item }) =>
              item.line ? (
                <CommonCard
                  line={item.line}
                  targetStation={item}
                  title={
                    (isJapanese ? item.name : item.nameRoman || item.name) ||
                    undefined
                  }
                  subtitle={
                    (isJapanese
                      ? item.line.nameShort
                      : item.line.nameRoman || item.line.nameShort) || undefined
                  }
                  onPress={() => {
                    if (selectingStation === 'observation') {
                      onChooseObservedStation?.(item);
                      onClose();
                      return;
                    }
                    onStationSelect?.(item);
                    onClose();
                  }}
                />
              ) : null
            }
          />
        </View>
      ) : (
        <ScrollView
          style={styles.scrollView}
          contentContainerStyle={styles.scrollContent}
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
        >
          <Heading style={styles.heading}>{translate('settings')}</Heading>

          <View style={styles.buttonsContainer}>
            <ToggleButton
              outline
              onToggle={toggleAutoModeEnabled}
              state={autoModeEnabled}
            >
              {translate('autoModeSettings')}
            </ToggleButton>
            {onTrainTypePress && (
              <TouchableOpacity
                onPress={trainTypeDisabled ? undefined : onTrainTypePress}
                disabled={trainTypeDisabled}
                style={[
                  styles.trainTypeButton,
                  {
                    backgroundColor: isLEDTheme
                      ? LED_THEME_BG_COLOR
                      : colors.card,
                    borderColor: colors.accent,
                    borderRadius: isLEDTheme ? 0 : 8,
                    opacity: trainTypeDisabled ? 0.5 : 1,
                  },
                ]}
              >
                {trainTypeDisabled ? (
                  <Typography
                    style={[
                      styles.trainTypeDisabledText,
                      { color: colors.accent },
                    ]}
                  >
                    {translate(
                      isBus ? 'busRoutesNotExist' : 'trainTypesNotExist'
                    )}
                  </Typography>
                ) : (
                  <>
                    <Typography
                      style={[styles.trainTypeLabel, { color: colors.accent }]}
                    >
                      {translate(isBus ? 'busRoute' : 'trainType')}
                    </Typography>
                    <View
                      style={[
                        styles.trainTypeNamePanel,
                        {
                          backgroundColor: normalizedTrainTypeColor,
                          borderRadius: isLEDTheme ? 0 : 8,
                          opacity: trainTypeLoading ? 0.5 : 1,
                        },
                      ]}
                    >
                      <Typography
                        style={[
                          styles.trainTypeNameText,
                          { color: trainTypeTextColor },
                        ]}
                        numberOfLines={1}
                      >
                        {renderWithSmallParens(
                          trainTypeName ||
                            translate(
                              isBus ? 'notSpecified' : 'trainTypeDefault'
                            ),
                          trainTypeTextColor
                        )}
                      </Typography>
                    </View>
                  </>
                )}
              </TouchableOpacity>
            )}
            {onStationSelect && (
              <Button
                outline
                disabled={stations.length === 0}
                onPress={() => setSelectingStation('correction')}
                style={styles.trainTypeButton}
                textStyle={[
                  styles.trainTypeLabel,
                  styles.stationButtonText,
                  { color: colors.accent },
                ]}
              >
                {translate('specifyStation')}
              </Button>
            )}
            {onChooseObservedStation && (
              <Button
                outline
                disabled={!stations.length}
                style={styles.trainTypeButton}
                onPress={() => setSelectingStation('observation')}
              >
                {translate('chooseObservedStation')}
              </Button>
            )}
            {onThemePress && (
              <TouchableOpacity
                onPress={onThemePress}
                style={[
                  styles.trainTypeButton,
                  {
                    backgroundColor: isLEDTheme
                      ? LED_THEME_BG_COLOR
                      : colors.card,
                    borderColor: colors.accent,
                    borderRadius: isLEDTheme ? 0 : 8,
                  },
                ]}
              >
                <Typography
                  style={[styles.trainTypeLabel, { color: colors.accent }]}
                >
                  {translate('theme')}
                </Typography>
                <View
                  style={[
                    styles.trainTypeNamePanel,
                    {
                      backgroundColor: normalizedThemeColor,
                      borderRadius: isLEDTheme ? 0 : 8,
                    },
                  ]}
                >
                  <Typography
                    style={[
                      styles.trainTypeNameText,
                      { color: themeTextColor },
                    ]}
                    numberOfLines={1}
                  >
                    {renderWithSmallParens(
                      themeLabel ?? translate('autoTheme'),
                      themeTextColor
                    )}
                  </Typography>
                </View>
              </TouchableOpacity>
            )}
          </View>
        </ScrollView>
      )}
      <View
        style={[
          styles.closeButtonContainer,
          { backgroundColor: isLEDTheme ? '#212121' : undefined },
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
          onPress={onClose}
        >
          {translate('close')}
        </Button>
      </View>
    </CustomModal>
  );
};
